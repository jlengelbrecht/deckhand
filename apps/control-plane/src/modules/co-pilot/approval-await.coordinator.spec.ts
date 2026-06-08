import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { id } from '@deckhand/contracts';
import { NoLiveAgentError } from '../agents/agent-connection.registry.js';
import { ApprovalAwaitCoordinator } from './approval-await.coordinator.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

function makeRegistry(hostIds: string[]) {
  return {
    connectedHostIds: vi.fn(() => hostIds),
    get: vi.fn((h: string) => (hostIds.includes(h) ? {} : undefined)),
    awaitApproval: vi.fn(),
  };
}

describe('ApprovalAwaitCoordinator (Story 2.5)', () => {
  it('starts one loop per connected host, hands a pending to the service, and re-issues', async () => {
    const hostId = id.host.generate();
    const registry = makeRegistry([hostId]);
    const approval = { approvalId: id.approval.generate(), sessionId: id.session.generate(), toolName: 'Bash', toolSummary: 'x', ruleSignature: 'x', requestedAt: '2026-06-08T12:00:00.000Z' };
    // First poll returns a pending; second ends the loop (host gone).
    registry.awaitApproval
      .mockResolvedValueOnce({ approval })
      .mockImplementation(() => Promise.reject(new NoLiveAgentError(hostId)));
    const approvals = { onApprovalRequested: vi.fn(() => Promise.resolve()) };

    const coord = new ApprovalAwaitCoordinator(registry as never, approvals as never);
    coord.ensureLoops();
    await tick();
    await tick();

    expect(approvals.onApprovalRequested).toHaveBeenCalledWith(hostId, approval);
    expect(registry.awaitApproval.mock.calls.length).toBeGreaterThanOrEqual(2); // re-issued
    expect(coord.isActive(hostId)).toBe(false); // stopped after disconnect
  });

  it('stops a host loop on NoLiveAgentError (disconnect)', async () => {
    const hostId = id.host.generate();
    const registry = makeRegistry([hostId]);
    registry.awaitApproval.mockRejectedValue(new NoLiveAgentError(hostId));
    const approvals = { onApprovalRequested: vi.fn() };

    const coord = new ApprovalAwaitCoordinator(registry as never, approvals as never);
    coord.ensureLoops();
    await tick();

    expect(coord.isActive(hostId)).toBe(false);
  });

  it('does not start a second loop for a host already looping', async () => {
    const hostId = id.host.generate();
    const registry = makeRegistry([hostId]);
    // Never resolves → the loop stays parked on its single outstanding poll.
    registry.awaitApproval.mockReturnValue(new Promise(() => {}));
    const approvals = { onApprovalRequested: vi.fn() };

    const coord = new ApprovalAwaitCoordinator(registry as never, approvals as never);
    coord.ensureLoops();
    coord.ensureLoops();
    await tick();

    expect(registry.awaitApproval).toHaveBeenCalledTimes(1);
    expect(coord.isActive(hostId)).toBe(true);
  });

  it('survives a throwing pending — the loop keeps re-issuing instead of dying', async () => {
    const hostId = id.host.generate();
    const registry = makeRegistry([hostId]);
    const approval = { approvalId: id.approval.generate(), sessionId: id.session.generate(), toolName: 'Bash', toolSummary: 'x', ruleSignature: 'x', requestedAt: '2026-06-08T12:00:00.000Z' };
    registry.awaitApproval
      .mockResolvedValueOnce({ approval })
      .mockResolvedValueOnce({ approval })
      .mockImplementation(() => Promise.reject(new NoLiveAgentError(hostId)));
    // First pending blows up; the loop must NOT die — it processes the second.
    const onApprovalRequested = vi
      .fn()
      .mockRejectedValueOnce(new Error('db exploded'))
      .mockResolvedValue(undefined);

    const coord = new ApprovalAwaitCoordinator(registry as never, { onApprovalRequested } as never);
    coord.ensureLoops();
    await tick();
    await tick();
    await tick();

    expect(onApprovalRequested).toHaveBeenCalledTimes(2); // survived the first rejection
    expect(coord.isActive(hostId)).toBe(false);
  });

  it('floors the re-issue when an empty long-poll returns immediately (no hot-spin)', async () => {
    const hostId = id.host.generate();
    const registry = makeRegistry([hostId]);
    // Misbehaving agent: returns empty instantly, then disconnects.
    registry.awaitApproval
      .mockResolvedValueOnce({ approval: null })
      .mockImplementation(() => Promise.reject(new NoLiveAgentError(hostId)));
    const sleep = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());

    const coord = new ApprovalAwaitCoordinator(registry as never, { onApprovalRequested: vi.fn() } as never, sleep);
    coord.ensureLoops();
    await tick();
    await tick();

    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0]![0]).toBeGreaterThan(0); // floored the re-issue
  });

  it('onModuleDestroy stops the coordinator (no new loops)', async () => {
    const registry = makeRegistry([id.host.generate()]);
    registry.awaitApproval.mockReturnValue(new Promise(() => {}));
    const coord = new ApprovalAwaitCoordinator(registry as never, { onApprovalRequested: vi.fn() } as never);
    coord.onModuleDestroy();
    coord.ensureLoops();
    await tick();
    expect(registry.awaitApproval).not.toHaveBeenCalled();
  });
});
