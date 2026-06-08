import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { HostsController } from './hosts.controller.js';
import { HostsService } from './hosts.service.js';

/**
 * Host registry feature module (FR-3, AR-16; Story 1.6). Exports HostsService so
 * the projects module can validate a project's host bindings + resolve actions
 * to a registered host.
 */
@Module({
  imports: [AuditModule],
  controllers: [HostsController],
  providers: [HostsService],
  exports: [HostsService],
})
export class HostsModule {}
