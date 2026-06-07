import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { HostsModule } from '../hosts/hosts.module.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { RegistryService } from './registry.service.js';

/**
 * Project registry feature module (FR-3, AR-16; Story 1.6). Imports HostsModule
 * to validate host bindings + resolve actions. Exports RegistryService — the
 * single host+project resolution seam Epic 2+ action surfaces depend on.
 */
@Module({
  imports: [AuditModule, HostsModule],
  controllers: [ProjectsController],
  providers: [ProjectsService, RegistryService],
  exports: [ProjectsService, RegistryService],
})
export class ProjectsModule {}
