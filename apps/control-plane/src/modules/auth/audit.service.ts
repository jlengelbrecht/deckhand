import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../db/prisma.service.js';

/** A single auditable auth event (NFR-4). Never carry secrets/tokens/codes. */
export interface AuditEvent {
  /** Operator id, or 'anonymous' for pre-auth events. */
  actor: string;
  /** Dotted action, e.g. 'operator.created', 'auth.login.succeeded'. */
  action: string;
  target?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Writes append-only audit rows (NFR-4). The `deckhand_app` runtime role has
 * INSERT/SELECT on `audit_log_entries` (never UPDATE/DELETE). Auditing must not
 * break the auth path, so a write failure is logged and swallowed rather than
 * surfaced to the operator. (Candidate to promote to `common/` when more domains
 * need it — kept in the auth module for Story 1.4 scope.)
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(event: AuditEvent): Promise<void> {
    try {
      await this.prisma.client.auditLogEntry.create({
        data: {
          id: randomUUID(),
          actor: event.actor,
          action: event.action,
          target: event.target ?? null,
          metadata: (event.metadata ?? undefined) as object | undefined,
        },
      });
    } catch (error) {
      this.logger.warn(`Failed to write audit entry "${event.action}": ${(error as Error).message}`);
    }
  }
}
