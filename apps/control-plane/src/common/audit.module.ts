import { Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';

/**
 * Shared append-only audit writer (NFR-4), promoted from the auth module in
 * Story 1.6. Imported by every domain that records auditable actions (auth,
 * hosts, projects) so they share one provider rather than re-declaring it.
 */
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
