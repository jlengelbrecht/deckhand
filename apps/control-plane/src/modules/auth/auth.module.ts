import { Module } from '@nestjs/common';
import { ApiTokenService } from './api-token.service.js';
import { AuditService } from './audit.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { IdentityController } from './identity.controller.js';
import { SessionService } from './session.service.js';
import { TokenController } from './token.controller.js';
import { TotpService } from './totp.service.js';
import { WebAuthnService } from './webauthn.service.js';

/**
 * Operator authentication feature module (FR-2, AR-5/AR-16). Owns FR-9/FR-10
 * scoped tokens too. Exports SessionService + ApiTokenService so the global
 * app-level auth guard can authenticate either an operator session or a scoped
 * bearer token.
 */
@Module({
  controllers: [AuthController, TokenController, IdentityController],
  providers: [
    AuthService,
    WebAuthnService,
    TotpService,
    SessionService,
    ApiTokenService,
    AuditService,
  ],
  exports: [SessionService, ApiTokenService],
})
export class AuthModule {}
