import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  id,
  type PendingApproval,
  type SessionApprovalRequested,
  type SessionApprovalResolved,
  type SessionApprovalSummary,
} from '@deckhand/contracts';
import { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { problem } from '../../common/problem.js';
import { RealtimeGateway } from '../realtime/realtime.gateway.js';
import { AgentConnectionRegistry } from '../agents/agent-connection.registry.js';
import { SessionsService } from '../sessions/sessions.service.js';

/**
 * How long a pending hook-gate waits for the operator before the Control Plane
 * fail-closes it (deny/expired) (Story 2.5). The CP owns the human-wait TTL;
 * this is ≪ Claude Code's 3600s hook backstop, so the bridge always gets an
 * explicit decision well before Claude's fail-open timeout could fire.
 */
export const COPILOT_APPROVAL_TTL_MS = 300_000;

interface ApprovalRow {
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

function toApprovalSummary(row: ApprovalRow): SessionApprovalSummary {
  return {
    id: row.id,
    sessionId: row.sessionId,
    toolName: row.toolName,
    toolSummary: row.toolSummary,
    status: row.status as SessionApprovalSummary['status'],
    scope: (row.scope as 'once' | 'always' | null) ?? null,
    reason: row.reason,
    requestedAt: row.requestedAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
  };
}

/**
 * Co-pilot hook-gate lifecycle (FR-13 / AR-17; Story 2.5). Owns the pending
 * approval working state, always-allow rule evaluation + recording (rule logic
 * lives platform-side — AR-24), the human-wait TTL, and the browser fan-out. The
 * Agent forwards every gated call via the `awaitApproval` long-poll (driven by
 * {@link ApprovalAwaitCoordinator}); this service decides whether to auto-approve
 * (rule hit), prompt the operator (miss), or fail-closed (unknown session / TTL).
 */
@Injectable()
export class ApprovalsService {
  private readonly logger = new Logger(ApprovalsService.name);
  /** approvalId → its fail-closed TTL timer, cancelled on resolve. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly registry: AgentConnectionRegistry,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
  ) {}

  /**
   * Handle a hook-gate the Agent surfaced via `awaitApproval`. Resolves the
   * session context (fail-closed deny on an unknown id); auto-approves on an
   * always-allow rule hit (no prompt — FR-13 "cut nagging"); else persists a
   * pending row, blocks the session, prompts the browser, and arms the TTL.
   */
  async onApprovalRequested(hostId: string, pending: PendingApproval): Promise<void> {
    const ctx = await this.sessions.findApprovalContext(pending.sessionId);
    if (!ctx) {
      await this.deliver(hostId, pending.approvalId, 'deny', 'unknown session — failed closed');
      return;
    }

    // Always-allow fast path (AC3): a matching rule auto-approves, no prompt.
    if (await this.isAllowed(ctx.operatorId, ctx.projectId, pending.toolName, pending.ruleSignature)) {
      await this.persist(pending, ctx.operatorId, 'approved', 'always', null);
      await this.deliver(hostId, pending.approvalId, 'approve');
      await this.audit.record({
        actor: 'system',
        action: 'session.approval.auto-approved',
        target: pending.sessionId,
        metadata: { approvalId: pending.approvalId, toolName: pending.toolName },
      });
      this.broadcastResolved(pending.approvalId, pending.sessionId, 'approved', 'always');
      return;
    }

    // Miss → persist pending, block the session, prompt the operator, arm the TTL.
    await this.persist(pending, ctx.operatorId, 'pending', null, null);
    // `setBlocked` is guarded on `status:'running'` and returns false if the session
    // left `running` (terminate/exit) between the gate firing and now. In that case
    // there is no live process to prompt for — fail closed rather than surfacing a
    // prompt for a dead session that only the TTL would eventually reap.
    const blocked = await this.sessions.setBlocked(
      pending.sessionId,
      `Awaiting approval: ${pending.toolSummary}`,
    );
    if (!blocked) {
      await this.prisma.client.sessionApproval.updateMany({
        where: { id: pending.approvalId, status: 'pending' },
        data: { status: 'denied', reason: 'session not running — failed closed', resolvedAt: new Date() },
      });
      await this.deliver(hostId, pending.approvalId, 'deny', 'session not running — failed closed');
      this.broadcastResolved(pending.approvalId, pending.sessionId, 'denied', null);
      return;
    }
    const requested: SessionApprovalRequested = {
      approvalId: pending.approvalId,
      sessionId: pending.sessionId,
      hostId,
      projectId: ctx.projectId,
      toolName: pending.toolName,
      toolSummary: pending.toolSummary,
      requestedAt: pending.requestedAt,
    };
    this.realtime.broadcast('session.approval.requested', requested);

    const timer = setTimeout(() => {
      void this.expire(hostId, pending.approvalId, pending.sessionId);
    }, COPILOT_APPROVAL_TTL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.set(pending.approvalId, timer);
  }

  /**
   * Resolve a pending hook-gate from the operator (AC2/AC3/AC4). Owner-checks the
   * session (404), rejects a non-pending approval (409), delivers the decision to
   * the Agent, records an always-allow rule on approve+always, clears the block,
   * audits, and broadcasts the resolution. Returns the resolved approval.
   */
  async resolve(
    operatorId: string,
    sessionId: string,
    approvalId: string,
    decision: 'approve' | 'deny',
    scope: 'once' | 'always',
  ): Promise<SessionApprovalSummary> {
    // Ownership (404 on foreign/absent — never a cross-operator leak).
    const session = await this.sessions.get(operatorId, sessionId);

    const row = (await this.prisma.client.sessionApproval.findFirst({
      where: { id: approvalId, sessionId },
    })) as ApprovalRow | null;
    if (!row) {
      throw new NotFoundException(problem(404, 'No such approval', `${approvalId} not found.`));
    }
    if (row.status !== 'pending') {
      throw new ConflictException(
        problem(409, 'Approval already resolved', `${approvalId} is already ${row.status}.`),
      );
    }

    this.clearTimer(approvalId);
    const reason = decision === 'deny' ? 'Denied by operator' : undefined;
    const recordedScope = decision === 'approve' ? scope : null;
    const newStatus = decision === 'approve' ? 'approved' : 'denied';
    const resolvedAt = new Date();

    // Claim the pending→resolved transition ATOMICALLY (guarded on `status:'pending'`)
    // so a concurrent TTL `expire` or double-resolve loses the race instead of both
    // delivering contradictory decisions to the agent and clobbering the DB row.
    const { count } = await this.prisma.client.sessionApproval.updateMany({
      where: { id: approvalId, status: 'pending' },
      data: { status: newStatus, scope: recordedScope, reason: reason ?? null, resolvedAt },
    });
    if (count === 0) {
      throw new ConflictException(
        problem(409, 'Approval already resolved', `${approvalId} was resolved concurrently.`),
      );
    }

    // We now own the transition. Deliver to the agent; a delivery miss (transport
    // loss OR `applied:false`) means the agent will fail-closed on its own backstop.
    const delivered = await this.deliver(session.hostId, approvalId, decision, reason);

    if (decision === 'approve' && scope === 'always') {
      await this.recordAllowRule(operatorId, session.projectId, row.toolName, row.ruleSignature);
    }

    await this.reconcileBlock(sessionId);
    await this.audit.record({
      actor: operatorId,
      action: decision === 'approve' ? 'session.approval.approved' : 'session.approval.denied',
      target: sessionId,
      metadata: { approvalId, toolName: row.toolName, scope: recordedScope },
    });
    this.broadcastResolved(approvalId, sessionId, newStatus as 'approved' | 'denied', recordedScope);
    if (!delivered) {
      this.logger.error(
        `approval ${approvalId} resolved '${decision}' but not delivered to host ${session.hostId} — the agent will fail-closed on its backstop`,
      );
    }
    return toApprovalSummary({ ...row, status: newStatus, scope: recordedScope, reason: reason ?? null, resolvedAt });
  }

  /** Owned approvals for a session, optionally filtered by status (browser reload). */
  async listApprovals(
    operatorId: string,
    sessionId: string,
    status?: 'pending' | 'approved' | 'denied' | 'expired',
  ): Promise<SessionApprovalSummary[]> {
    // Ownership check (404 on foreign/absent).
    await this.sessions.get(operatorId, sessionId);
    const rows = (await this.prisma.client.sessionApproval.findMany({
      where: { sessionId, ...(status ? { status } : {}) },
      orderBy: { requestedAt: 'desc' },
    })) as ApprovalRow[];
    return rows.map(toApprovalSummary);
  }

  /** Fail-close a pending gate the operator never answered (TTL expiry). */
  private async expire(hostId: string, approvalId: string, sessionId: string): Promise<void> {
    this.timers.delete(approvalId);
    const { count } = await this.prisma.client.sessionApproval.updateMany({
      where: { id: approvalId, status: 'pending' },
      data: { status: 'expired', reason: 'Expired — failed closed', resolvedAt: new Date() },
    });
    if (count === 0) return; // already resolved
    await this.deliver(hostId, approvalId, 'deny', 'expired — failed closed');
    await this.reconcileBlock(sessionId);
    await this.audit.record({
      actor: 'system',
      action: 'session.approval.expired',
      target: sessionId,
      metadata: { approvalId },
    });
    this.broadcastResolved(approvalId, sessionId, 'expired', null);
  }

  private async isAllowed(
    operatorId: string,
    projectId: string,
    toolName: string,
    ruleSignature: string,
  ): Promise<boolean> {
    const rule = await this.prisma.client.allowRule.findFirst({
      where: { operatorId, projectId, toolName, ruleSignature },
    });
    return rule != null;
  }

  private async recordAllowRule(
    operatorId: string,
    projectId: string,
    toolName: string,
    ruleSignature: string,
  ): Promise<void> {
    try {
      await this.prisma.client.allowRule.create({
        data: { id: id.allowRule.generate(), operatorId, projectId, toolName, ruleSignature },
      });
    } catch (err) {
      // A duplicate (the operator already always-allowed this) is the expected
      // no-op — Prisma raises P2002 on the unique constraint. ANY OTHER error is a
      // genuine persistence failure: the rule silently won't take effect (the
      // operator gets re-prompted next time), so surface it at error level.
      if (err && typeof err === 'object' && (err as { code?: string }).code === 'P2002') {
        this.logger.debug(`allow rule already present for ${toolName} — no-op`);
        return;
      }
      this.logger.error(`failed to persist always-allow rule for ${toolName}: ${(err as Error).message}`);
    }
  }

  /**
   * Return a session to `running` ONLY when no other pending gate remains for it
   * (Story 2.5 review). A session has a single block bit but can have N concurrent
   * gates (Claude issues parallel tool calls); clearing on the first resolve would
   * wrongly un-block the session while another gate is still awaiting the operator.
   */
  private async reconcileBlock(sessionId: string): Promise<void> {
    const remaining = await this.prisma.client.sessionApproval.count({
      where: { sessionId, status: 'pending' },
    });
    if (remaining === 0) await this.sessions.clearBlocked(sessionId);
  }

  private async persist(
    pending: PendingApproval,
    operatorId: string,
    status: 'pending' | 'approved' | 'denied' | 'expired',
    scope: 'once' | 'always' | null,
    reason: string | null,
  ): Promise<void> {
    await this.prisma.client.sessionApproval.create({
      data: {
        id: pending.approvalId,
        sessionId: pending.sessionId,
        operatorId,
        toolName: pending.toolName,
        toolSummary: pending.toolSummary,
        ruleSignature: pending.ruleSignature,
        status,
        scope,
        reason,
        requestedAt: new Date(pending.requestedAt),
        resolvedAt: status === 'pending' ? null : new Date(),
      },
    });
  }

  /**
   * Deliver a decision to the Agent. Returns whether it actually landed: a
   * transport failure OR the agent reporting `{ applied: false }` (unknown /
   * already-resolved id — e.g. the agent restarted and minted fresh ids) both mean
   * the decision did NOT reach the blocked bridge, which then fail-closes on its
   * own backstop. The caller logs the divergence; the bridge keeps the system safe.
   */
  private async deliver(
    hostId: string,
    approvalId: string,
    decision: 'approve' | 'deny',
    reason?: string,
  ): Promise<boolean> {
    try {
      const result = await this.registry.resolveApproval(hostId, approvalId, decision, reason);
      if (result && result.applied === false) {
        this.logger.error(
          `approval ${approvalId} not applied at host ${hostId} (unknown/already-resolved) — agent fail-closes on its backstop`,
        );
        return false;
      }
      return true;
    } catch (err) {
      this.logger.error(
        `failed to deliver approval ${approvalId} to host ${hostId}: ${(err as Error).message}`,
      );
      return false;
    }
  }

  private broadcastResolved(
    approvalId: string,
    sessionId: string,
    status: 'approved' | 'denied' | 'expired',
    scope: 'once' | 'always' | null,
  ): void {
    const data: SessionApprovalResolved = {
      approvalId,
      sessionId,
      status,
      scope,
      resolvedAt: new Date().toISOString(),
    };
    this.realtime.broadcast('session.approval.resolved', data);
  }

  private clearTimer(approvalId: string): void {
    const timer = this.timers.get(approvalId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(approvalId);
    }
  }
}
