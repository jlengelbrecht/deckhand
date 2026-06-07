import { Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionService } from './session.service.js';
import { TotpService } from './totp.service.js';
import { WebAuthnService } from './webauthn.service.js';

/**
 * Operator authentication feature module (FR-2, AR-5/AR-16). Exports
 * SessionService so the global app-level auth guard can validate sessions.
 */
@Module({
  controllers: [AuthController],
  providers: [AuthService, WebAuthnService, TotpService, SessionService, AuditService],
  exports: [SessionService],
})
export class AuthModule {}
