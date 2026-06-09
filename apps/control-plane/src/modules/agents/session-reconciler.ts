/**
 * The reconcile seam (Story 2.3). `AgentGateway` (in AgentsModule) needs to drive
 * "mark naturally-exited sessions" off the agent health lifecycle, but `sessions`
 * depends on `agents` — not the reverse. This token inverts the dependency: the
 * gateway optionally injects a `SessionReconciler`, and SessionsModule binds the
 * concrete `SessionsService` to the token (`useExisting`). AgentsModule stays free
 * of any import of SessionsModule, so the module graph has no cycle.
 */
export interface SessionReconciler {
  /** Mark host sessions absent from the Agent's live set as `exited` (AC2). */
  reconcile(hostId: string, liveSessionIds: string[]): Promise<void>;
}

/** DI token for {@link SessionReconciler} (bound by SessionsModule). */
export const SESSION_RECONCILER = Symbol('SESSION_RECONCILER');
