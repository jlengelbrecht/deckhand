import { Injectable } from '@nestjs/common';

/** A project's active Safety Envelope (the real shape lands in Epic 5). */
export interface SafetyEnvelope {
  id: string;
}

/**
 * Safety Envelope seam (AR-16, FR-26-31; Story 2.2). The Safety module is the
 * hard spawn precondition: `sessions` cannot spawn an UNATTENDED (skip-permissions)
 * session unless this service reports an active envelope for the project.
 *
 * v1 TRUTH (not a stub-to-tear-out): there is no Safety-Envelope subsystem yet —
 * the sandbox / egress allow-list / secret broker / caps / kill-switch all ship in
 * Epic 5. So {@link getActiveEnvelope} correctly reports that NO envelope is ever
 * active, and every unattended spawn is refused with a reason naming the missing
 * envelope (AC2). Epic 5 implements the real lookup INTO this method behind the
 * same signature — callers (SessionsService) never change.
 */
@Injectable()
export class SafetyService {
  /**
   * Active Safety Envelopes keyed by projectId. EMPTY in v1 — there is no envelope
   * subsystem until Epic 5, which will populate this from real state (sandbox /
   * egress / secret-broker / caps activation) behind the unchanged signature.
   */
  private readonly activeEnvelopes = new Map<string, SafetyEnvelope>();

  /**
   * The active Safety Envelope for a project, or `null` when none is active. v1
   * always reports `null` (the map is empty until Epic 5).
   */
  async getActiveEnvelope(projectId: string): Promise<SafetyEnvelope | null> {
    return this.activeEnvelopes.get(projectId) ?? null;
  }
}
