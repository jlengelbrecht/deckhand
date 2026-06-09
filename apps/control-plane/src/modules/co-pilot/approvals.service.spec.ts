import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { id, type PendingApproval } from '@deckhand/contracts';
import { ApprovalsService, COPILOT_APPROVAL_TTL_MS } from './approvals.service.js';

interface Row {
  id: string;
  sessionId: string;
  operatorId: string;
  toolName: string;
  toolSummary: string;
  ruleSignature: string;
  status: string;
  scope: string | null;
  reason: string | null;
  requestedAt: Date;
  resolvedAt: Date | null;
}

function fakePrisma() {
  const approvals: Row[] = [];
  const rules: Array<{ operatorId: string; projectId: string; toolName: string; ruleSignature: string }> = [];
  const client = {
    sessionApproval: {
      create: ({ data }: { data: Row }) => {
        approvals.push({ ...data });
        return Promise.resolve(data);
      },
      findFirst: ({ where }: { where: { id?: string; sessionId?: string } }) =>
        Promise.resolve(
          approvals.find(
            (a) => (where.id ? a.id === where.id : true) && (where.sessionId ? a.sessionId === where.sessionId : true),
          ) ?? null,
        ),
      findMany: ({ where }: { where: { sessionId: string; status?: string } }) =>
        Promise.resolve(approvals.filter((a) => a.sessionId === where.sessionId && (!where.status || a.status === where.status))),
      update: ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = approvals.find((a) => a.id === where.id)!;
        Object.assign(row, data);
        return Promise.resolve(row);
      },
      updateMany: ({ where, data }: { where: { id: string; status?: string }; data: Partial<Row> }) => {
        const row = approvals.find((a) => a.id === where.id && (!where.status || a.status === where.status));
        if (!row) return Promise.resolve({ count: 0 });
        Object.assign(row, data);
        return Promise.resolve({ count: 1 });
      },
      count: ({ where }: { where: { sessionId: string; status?: string } }) =>
        Promise.resolve(
          approvals.filter((a) => a.sessionId === where.sessionId && (!where.status || a.status === where.status)).length,
        ),
    },
    allowRule: {
      findFirst: ({ where }: { where: Record<string, string> }) =>
        Promise.resolve(
          rules.find(
            (r) =>
              r.operatorId === where.operatorId &&
              r.projectId === where.projectId &&
              r.toolName === where.toolName &&
              r.ruleSignature === where.ruleSignature,
          ) ?? null,
        ),
      create: ({ data }: { data: { operatorId: string; projectId: string; toolName: string; ruleSignature: string } }) => {
        // Mirror Prisma's unique-constraint behaviour so the P2002 dedupe path is exercised.
        if (
          rules.some(
            (r) =>
              r.operatorId === data.operatorId &&
              r.projectId === data.projectId &&
              r.toolName === data.toolName &&
              r.ruleSignature === data.ruleSignature,
          )
        ) {
          const err = new Error('Unique constraint failed') as Error & { code?: string };
          err.code = 'P2002';
          return Promise.reject(err);
        }
        rules.push(data);
        return Promise.resolve(data);
      },
    },
  };
  return { prisma: { client } as never, approvals, rules };
}

function makeHarness(over: { context?: unknown; allowed?: boolean } = {}) {
  const { prisma, approvals, rules } = fakePrisma();
  const operatorId = id.operator.generate();
  const sessionId = id.session.generate();
  const hostId = id.host.generate();
  const projectId = id.project.generate();
  const sessions = {
    findApprovalContext: vi.fn(() =>
      Promise.resolve(over.context === undefined ? { operatorId, hostId, projectId, status: 'running' } : over.context),
    ),
    get: vi.fn(() => Promise.resolve({ hostId, projectId } as never)),
    setBlocked: vi.fn(() => Promise.resolve(true)),
    clearBlocked: vi.fn(() => Promise.resolve()),
  };
  const registry = { resolveApproval: vi.fn(() => Promise.resolve({ applied: true })) };
  const broadcasts: Array<{ type: string; data: unknown }> = [];
  const realtime = { broadcast: (type: string, data: unknown) => void broadcasts.push({ type, data }) };
  const audit = { record: vi.fn(() => Promise.resolve()) };
  const svc = new ApprovalsService(
    prisma,
    sessions as never,
    registry as never,
    realtime as never,
    audit as never,
  );
  return { svc, sessions, registry, broadcasts, audit, approvals, rules, operatorId, sessionId, hostId, projectId };
}

const pending = (sessionId: string): PendingApproval => ({
  approvalId: id.approval.generate(),
  sessionId,
  toolName: 'Bash',
  toolSummary: 'Bash: `npm test`',
  ruleSignature: 'npm test',
  requestedAt: '2026-06-08T12:00:00.000Z',
});

afterEach(() => vi.useRealTimers());

describe('ApprovalsService.onApprovalRequested (Story 2.5)', () => {
  it('fail-closes (deny) and does not persist for an unknown session', async () => {
    const h = makeHarness({ context: null });
    const p = pending(h.sessionId);
    await h.svc.onApprovalRequested(h.hostId, p);

    expect(h.registry.resolveApproval).toHaveBeenCalledWith(h.hostId, p.approvalId, 'deny', expect.stringMatching(/failed closed/));
    expect(h.approvals).toHaveLength(0);
    expect(h.sessions.setBlocked).not.toHaveBeenCalled();
  });

  it('auto-approves on an always-allow rule hit — no prompt, no block (AC3)', async () => {
    const h = makeHarness();
    const p = pending(h.sessionId);
    h.rules.push({ operatorId: h.operatorId, projectId: h.projectId, toolName: 'Bash', ruleSignature: 'npm test' });

    await h.svc.onApprovalRequested(h.hostId, p);

    expect(h.registry.resolveApproval).toHaveBeenCalledWith(h.hostId, p.approvalId, 'approve', undefined);
    expect(h.sessions.setBlocked).not.toHaveBeenCalled();
    expect(h.approvals[0]).toMatchObject({ status: 'approved', scope: 'always' });
    expect(h.broadcasts.map((b) => b.type)).toEqual(['session.approval.resolved']);
    expect(h.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'session.approval.auto-approved' }));
  });

  it('on a miss: persists pending, blocks the session, prompts the browser (AC2)', async () => {
    const h = makeHarness();
    const p = pending(h.sessionId);

    await h.svc.onApprovalRequested(h.hostId, p);

    expect(h.approvals[0]).toMatchObject({ status: 'pending', id: p.approvalId, ruleSignature: 'npm test' });
    expect(h.sessions.setBlocked).toHaveBeenCalledWith(h.sessionId, 'Awaiting approval: Bash: `npm test`');
    expect(h.broadcasts.map((b) => b.type)).toEqual(['session.approval.requested']);
    expect(h.registry.resolveApproval).not.toHaveBeenCalled();
  });

  it('fail-closes (deny) when the session is no longer running (setBlocked loses the race)', async () => {
    const h = makeHarness();
    h.sessions.setBlocked.mockResolvedValueOnce(false); // terminate/exit won the race
    const p = pending(h.sessionId);

    await h.svc.onApprovalRequested(h.hostId, p);

    // No prompt for a dead session — deny, mark denied, broadcast resolved (not requested).
    expect(h.registry.resolveApproval).toHaveBeenCalledWith(
      h.hostId,
      p.approvalId,
      'deny',
      expect.stringMatching(/not running/),
    );
    expect(h.approvals[0]).toMatchObject({ status: 'denied' });
    expect(h.broadcasts.map((b) => b.type)).toEqual(['session.approval.resolved']);
  });

  it('fail-closes the gate (deny/expired) after the TTL with no operator answer (AC4)', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    const p = pending(h.sessionId);
    await h.svc.onApprovalRequested(h.hostId, p);
    expect(h.approvals[0]!.status).toBe('pending');

    await vi.advanceTimersByTimeAsync(COPILOT_APPROVAL_TTL_MS + 10);

    expect(h.approvals[0]!.status).toBe('expired');
    expect(h.registry.resolveApproval).toHaveBeenCalledWith(h.hostId, p.approvalId, 'deny', expect.stringMatching(/expired/));
    expect(h.sessions.clearBlocked).toHaveBeenCalledWith(h.sessionId);
    expect(h.broadcasts.some((b) => b.type === 'session.approval.resolved')).toBe(true);
  });
});

describe('ApprovalsService.resolve (Story 2.5)', () => {
  async function seedPending(h: ReturnType<typeof makeHarness>) {
    vi.useFakeTimers();
    await h.svc.onApprovalRequested(h.hostId, { ...pending(h.sessionId), approvalId: id.approval.generate() });
    vi.useRealTimers();
    return h.approvals[0]!.id;
  }

  it('approve (once) delivers approve, clears the block, records NO rule, returns summary (AC2)', async () => {
    const h = makeHarness();
    const approvalId = await seedPending(h);

    const summary = await h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'once');

    expect(h.registry.resolveApproval).toHaveBeenLastCalledWith(h.hostId, approvalId, 'approve', undefined);
    expect(summary.status).toBe('approved');
    expect(summary.scope).toBe('once');
    expect(h.rules).toHaveLength(0);
    expect(h.sessions.clearBlocked).toHaveBeenCalledWith(h.sessionId);
    expect(h.audit.record).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'session.approval.approved' }));
  });

  it('approve (always) records an always-allow rule (AC3)', async () => {
    const h = makeHarness();
    const approvalId = await seedPending(h);

    await h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'always');

    expect(h.rules).toEqual([
      { id: expect.any(String), operatorId: h.operatorId, projectId: h.projectId, toolName: 'Bash', ruleSignature: 'npm test' },
    ]);
  });

  it('deny blocks the action and surfaces the denial (AC4)', async () => {
    const h = makeHarness();
    const approvalId = await seedPending(h);

    const summary = await h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'deny', 'once');

    expect(h.registry.resolveApproval).toHaveBeenLastCalledWith(h.hostId, approvalId, 'deny', 'Denied by operator');
    expect(summary.status).toBe('denied');
    expect(summary.reason).toBe('Denied by operator');
    expect(h.rules).toHaveLength(0);
  });

  it('404s an unknown approval and 409s a non-pending one', async () => {
    const h = makeHarness();
    const approvalId = await seedPending(h);

    await expect(h.svc.resolve(h.operatorId, h.sessionId, id.approval.generate(), 'approve', 'once')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'once');
    await expect(h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'once')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('propagates the ownership 404 from SessionsService.get', async () => {
    const h = makeHarness();
    const approvalId = await seedPending(h);
    h.sessions.get.mockRejectedValueOnce(new NotFoundException('nope'));
    await expect(h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'once')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('409s a resolve that races a TTL expiry — no double-deliver to the agent (atomic guard)', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    await h.svc.onApprovalRequested(h.hostId, { ...pending(h.sessionId), approvalId: id.approval.generate() });
    const approvalId = h.approvals[0]!.id;
    // The TTL fires first (expired/deny delivered once)...
    await vi.advanceTimersByTimeAsync(COPILOT_APPROVAL_TTL_MS + 10);
    vi.useRealTimers();
    expect(h.approvals[0]!.status).toBe('expired');
    const deliveriesAfterExpiry = h.registry.resolveApproval.mock.calls.length;

    // ...then the operator's resolve loses the atomic race → 409, no second delivery.
    await expect(h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'once')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(h.registry.resolveApproval.mock.calls.length).toBe(deliveriesAfterExpiry);
  });

  it('keeps the session blocked until the LAST of several concurrent gates resolves', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    await h.svc.onApprovalRequested(h.hostId, { ...pending(h.sessionId), approvalId: id.approval.generate() });
    await h.svc.onApprovalRequested(h.hostId, { ...pending(h.sessionId), approvalId: id.approval.generate() });
    vi.useRealTimers();
    const [first, second] = h.approvals.map((a) => a.id);

    await h.svc.resolve(h.operatorId, h.sessionId, first!, 'approve', 'once');
    expect(h.sessions.clearBlocked).not.toHaveBeenCalled(); // a second gate is still pending

    await h.svc.resolve(h.operatorId, h.sessionId, second!, 'approve', 'once');
    expect(h.sessions.clearBlocked).toHaveBeenCalledWith(h.sessionId); // last one → unblock
  });

  it('still resolves when the agent reports the decision was not applied (delivery miss)', async () => {
    const h = makeHarness();
    const approvalId = await seedPending(h);
    h.registry.resolveApproval.mockResolvedValueOnce({ applied: false }); // agent restarted / unknown id

    const summary = await h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'once');

    expect(summary.status).toBe('approved'); // CP records it; the agent fail-closes on its backstop
  });

  it('swallows a duplicate always-allow rule (P2002) without failing the resolve', async () => {
    const h = makeHarness();
    const approvalId = await seedPending(h);
    // A rule for this exact tuple already exists → recordAllowRule hits P2002.
    h.rules.push({ operatorId: h.operatorId, projectId: h.projectId, toolName: 'Bash', ruleSignature: 'npm test' });

    const summary = await h.svc.resolve(h.operatorId, h.sessionId, approvalId, 'approve', 'always');

    expect(summary.status).toBe('approved'); // no throw; the dedupe is a no-op
  });
});

describe('ApprovalsService.listApprovals (Story 2.5)', () => {
  it('returns owned approvals filtered by status', async () => {
    const h = makeHarness();
    vi.useFakeTimers();
    await h.svc.onApprovalRequested(h.hostId, { ...pending(h.sessionId), approvalId: id.approval.generate() });
    vi.useRealTimers();

    const pendingList = await h.svc.listApprovals(h.operatorId, h.sessionId, 'pending');
    expect(pendingList).toHaveLength(1);
    expect(pendingList[0]!.status).toBe('pending');
    const deniedList = await h.svc.listApprovals(h.operatorId, h.sessionId, 'denied');
    expect(deniedList).toHaveLength(0);
  });
});
