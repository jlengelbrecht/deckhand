import { Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AgentConnectionRegistry, NoLiveAgentError } from '../agents/agent-connection.registry.js';
import { ApprovalsService } from './approvals.service.js';

/** Each host's `awaitApproval` long-poll blocks up to this before re-issuing. */
export const AWAIT_TIMEOUT_MS = 60_000;
/** How often the coordinator ensures a loop exists per connected host. */
export const LOOP_INTERVAL_MS = 5_000;
/**
 * Floor between re-issues when a long-poll returns EMPTY far sooner than its
 * budget — a misbehaving Agent that doesn't honour `timeoutMs` must not make the
 * CP hot-spin the MCP socket / a CPU. Only applies to the empty-return path.
 */
export const MIN_POLL_INTERVAL_MS = 1_000;

/**
 * Drives the hook-gate callback (FR-13 / AR-17; Story 2.5): keeps exactly ONE
 * outstanding `awaitApproval` long-poll per connected host (CP→Agent — the CP
 * stays the MCP client). On a returned pending it hands off to {@link
 * ApprovalsService} and immediately re-issues; on timeout it re-issues; on
 * disconnect (`NoLiveAgentError`) it stops that host's loop and a later interval
 * tick restarts it once the host reconnects. Robust to reconnect churn — the
 * connection registry is the source of truth for which hosts are live.
 */
@Injectable()
export class ApprovalAwaitCoordinator implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ApprovalAwaitCoordinator.name);
  private readonly active = new Set<string>();
  private interval: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(
    private readonly registry: AgentConnectionRegistry,
    private readonly approvals: ApprovalsService,
    /** Injectable for tests; defaults to a real timer sleep. `@Optional()` so Nest
     * injects `undefined` (→ the default applies) instead of trying to resolve the
     * function type as a provider — without it the CP cannot boot. */
    @Optional()
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((r) => setTimeout(r, ms)),
  ) {}

  onModuleInit(): void {
    this.interval = setInterval(() => this.ensureLoops(), LOOP_INTERVAL_MS);
    if (typeof this.interval.unref === 'function') this.interval.unref();
    this.ensureLoops();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  /** Start a loop for every connected host that doesn't already have one. */
  ensureLoops(): void {
    if (this.stopped) return;
    for (const hostId of this.registry.connectedHostIds()) {
      if (!this.active.has(hostId)) {
        this.active.add(hostId);
        void this.runLoop(hostId);
      }
    }
  }

  /** Whether a host currently has an active await loop (tests/observability). */
  isActive(hostId: string): boolean {
    return this.active.has(hostId);
  }

  private async runLoop(hostId: string): Promise<void> {
    try {
      while (!this.stopped && this.registry.get(hostId)) {
        const startedAt = Date.now();
        const { approval } = await this.registry.awaitApproval(hostId, AWAIT_TIMEOUT_MS);
        if (approval) {
          // A single bad pending (DB error, etc.) must NOT kill the loop and force a
          // 5s restart gap during which no long-poll is outstanding — log and carry on.
          try {
            await this.approvals.onApprovalRequested(hostId, approval);
          } catch (err) {
            this.logger.error(
              `failed to process approval ${approval.approvalId} for host ${hostId}: ${(err as Error).message}`,
            );
          }
          continue;
        }
        // Empty long-poll: if it returned far sooner than the budget the Agent isn't
        // honouring `timeoutMs` — floor the re-issue so we never hot-spin.
        const elapsed = Date.now() - startedAt;
        if (elapsed < MIN_POLL_INTERVAL_MS) await this.sleep(MIN_POLL_INTERVAL_MS - elapsed);
      }
    } catch (err) {
      if (!(err instanceof NoLiveAgentError)) {
        this.logger.warn(`approval await loop for host ${hostId} ended: ${(err as Error).message}`);
      }
    } finally {
      this.active.delete(hostId);
    }
  }
}
