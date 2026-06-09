import { Module } from '@nestjs/common';
import { SafetyService } from './safety.service.js';

/**
 * Safety Envelope feature module (AR-16; Story 2.2 seam, Epic 5 implementation).
 * Self-contained per the enforcement rule. Exports {@link SafetyService} so
 * SessionsModule can gate unattended spawns on an active envelope (FR-5/FR-10).
 */
@Module({
  providers: [SafetyService],
  exports: [SafetyService],
})
export class SafetyModule {}
