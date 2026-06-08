import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { type AuthSession, id, type TotpEnrollment } from '@deckhand/contracts';
import { problem } from '../../common/problem.js';
import { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { SessionService } from './session.service.js';
import { TotpService } from './totp.service.js';
import { WebAuthnService } from './webauthn.service.js';

// The web client passes the ceremony options straight to the browser WebAuthn
// API, so we keep them loosely typed at this boundary; SimpleWebAuthn validates
// the returned blobs structurally on `finish`.
type CeremonyOptions = Record<string, unknown>;

/** A begin-ceremony result: options for the browser + the challenge id to cookie. */
export interface CeremonyBegin {
  options: CeremonyOptions;
  challengeId: string;
}

/**
 * Operator-auth orchestration (FR-2, AR-5/AR-6). Enforces the single-operator
 * invariant, drives the WebAuthn + TOTP factors, and issues/clears server-side
 * sessions. Throws NestJS exceptions with RFC 9457 problem-details bodies (the
 * global filter lands in 1.5; typed domain-error classes are a 1.5 refinement).
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webauthn: WebAuthnService,
    private readonly totp: TotpService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  /** Current auth + first-run state for GET /auth/session (AC1, AC2). */
  async getState(sessionSecret: string | undefined): Promise<AuthSession> {
    const op = await this.operator();
    if (!op) return { authenticated: false, setupRequired: true, operator: null };

    const setupComplete = await this.isSetupComplete(op.id);
    const session = sessionSecret ? await this.sessions.validate(sessionSecret) : null;
    const authenticated = session !== null;
    return {
      authenticated,
      setupRequired: !setupComplete,
      operator: authenticated ? { id: op.id, email: op.email } : null,
    };
  }

  // --- First-run setup (single-operator invariant, AC1) -------------------

  async beginSetupPasskey(email: string): Promise<CeremonyBegin> {
    await this.assertNoOperator();
    const begun = await this.webauthn.beginRegistration(email, null);
    return { options: begun.options as unknown as CeremonyOptions, challengeId: begun.challengeId };
  }

  /**
   * Register the first-run passkey, create the operator atomically, and issue
   * the operator session (the passkey is the strong factor; AC3). Setup is still
   * incomplete until TOTP is confirmed — `getState.setupRequired` stays true and
   * the gate keeps the operator on `/setup` — but the TOTP-enrollment endpoints
   * now require this session, closing the unauthenticated-setup-window takeover.
   * Returns the opaque session secret for the cookie.
   */
  async finishSetupPasskey(
    email: string,
    response: RegistrationResponseJSON,
    challengeId: string | undefined,
  ): Promise<string> {
    if (!challengeId) throw this.badCeremony();
    await this.assertNoOperator();
    const credential = await this.webauthn.finishRegistration(challengeId, response);
    if (!credential) throw this.badCeremony();

    // Create the operator + first credential atomically; re-check the count
    // inside the transaction to close a concurrent-setup race (AC1).
    const operatorId = id.operator.generate();
    const normalizedEmail = email.trim().toLowerCase();
    await this.prisma.client.$transaction(async (tx) => {
      if ((await tx.operator.count()) > 0) {
        throw new ConflictException(problem(409, 'Setup already complete'));
      }
      await tx.operator.create({ data: { id: operatorId, email: normalizedEmail } });
      await tx.webAuthnCredential.create({
        data: {
          id: randomUUID(),
          operatorId,
          credentialId: credential.credentialId,
          publicKey: credential.publicKey,
          counter: BigInt(credential.counter),
          transports: credential.transports,
        },
      });
    });
    await this.audit.record({ actor: operatorId, action: 'operator.created', target: operatorId });
    return this.startSession(operatorId, 'passkey-setup');
  }

  async beginSetupTotp(): Promise<TotpEnrollment> {
    const op = await this.requireOperator();
    const existing = await this.prisma.client.totpCredential.findUnique({
      where: { operatorId: op.id },
    });
    if (existing?.confirmedAt != null) {
      throw new ConflictException(problem(409, 'TOTP already enrolled'));
    }
    const { secret, otpauthUri } = this.totp.generateSecret(op.email);
    const secretEncrypted = this.totp.encrypt(secret);
    await this.prisma.client.totpCredential.upsert({
      where: { operatorId: op.id },
      create: { id: randomUUID(), operatorId: op.id, secretEncrypted },
      update: { secretEncrypted, lastUsedStep: null, confirmedAt: null },
    });
    return { secret, otpauthUri };
  }

  /**
   * Confirm TOTP enrollment with a live code (AC1). The operator is already
   * authenticated (the session was issued at passkey-finish); confirming TOTP
   * just flips `confirmedAt`, which completes setup and lets the gate through.
   */
  async finishSetupTotp(code: string): Promise<void> {
    const op = await this.requireOperator();
    const cred = await this.prisma.client.totpCredential.findUnique({
      where: { operatorId: op.id },
    });
    if (!cred) throw new BadRequestException(problem(400, 'TOTP enrollment not started'));
    if (!(await this.totp.verifyForOperator(op.id, code))) {
      throw new UnauthorizedException(problem(401, 'Invalid code'));
    }
    await this.prisma.client.totpCredential.update({
      where: { operatorId: op.id },
      data: { confirmedAt: new Date() },
    });
    await this.audit.record({ actor: op.id, action: 'auth.totp.enrolled', target: op.id });
  }

  // --- Login (AC3) --------------------------------------------------------

  async beginLoginPasskey(): Promise<CeremonyBegin> {
    const op = await this.requireCompleteOperator();
    const begun = await this.webauthn.beginAuthentication(op.id);
    if (!begun) throw new UnauthorizedException(problem(401, 'No passkey registered'));
    return { options: begun.options as unknown as CeremonyOptions, challengeId: begun.challengeId };
  }

  async finishLoginPasskey(
    response: AuthenticationResponseJSON,
    challengeId: string | undefined,
  ): Promise<string> {
    if (!challengeId) throw this.invalidLogin();
    const result = await this.webauthn.finishAuthentication(challengeId, response);
    if (!result) {
      await this.audit.record({ actor: 'anonymous', action: 'auth.login.failed', metadata: { factor: 'passkey' } });
      throw this.invalidLogin();
    }
    return this.startSession(result.operatorId, 'passkey');
  }

  async loginTotp(code: string): Promise<string> {
    const op = await this.requireCompleteOperator();
    if (!(await this.totp.verifyForOperator(op.id, code))) {
      await this.audit.record({ actor: op.id, action: 'auth.login.failed', metadata: { factor: 'totp' } });
      throw this.invalidLogin();
    }
    return this.startSession(op.id, 'totp');
  }

  /**
   * Sign out — idempotent and safe to call without a valid session (the endpoint
   * is public so a stale cookie can always be cleared, AC4). Revokes the session
   * if the cookie resolves to one, and audits both the revocation and the logout.
   */
  async logout(sessionSecret: string | undefined): Promise<void> {
    if (!sessionSecret) return;
    const session = await this.sessions.validate(sessionSecret);
    await this.sessions.revoke(sessionSecret);
    const actor = session?.operatorId ?? 'anonymous';
    if (session) {
      await this.audit.record({ actor, action: 'auth.session.revoked', target: session.operatorId });
    }
    await this.audit.record({ actor, action: 'auth.logout', target: session?.operatorId });
  }

  // --- helpers ------------------------------------------------------------

  private async operator(): Promise<{ id: string; email: string } | null> {
    return this.prisma.client.operator.findFirst({ select: { id: true, email: true } });
  }

  /** True once the operator has a passkey AND a confirmed TOTP (AC1). */
  private async isSetupComplete(operatorId: string): Promise<boolean> {
    const [passkeys, totp] = await Promise.all([
      this.prisma.client.webAuthnCredential.count({ where: { operatorId } }),
      this.prisma.client.totpCredential.findUnique({ where: { operatorId } }),
    ]);
    return passkeys > 0 && totp?.confirmedAt != null;
  }

  private async startSession(operatorId: string, factor: string): Promise<string> {
    const secret = await this.sessions.create(operatorId);
    await this.audit.record({ actor: operatorId, action: 'auth.login.succeeded', target: operatorId, metadata: { factor } });
    return secret;
  }

  private async assertNoOperator(): Promise<void> {
    if (await this.operator()) {
      throw new ConflictException(
        problem(409, 'Setup already complete', 'This deployment already has an operator.'),
      );
    }
  }

  private async requireOperator(): Promise<{ id: string; email: string }> {
    const op = await this.operator();
    if (!op) throw new BadRequestException(problem(400, 'Setup not started'));
    return op;
  }

  private async requireCompleteOperator(): Promise<{ id: string; email: string }> {
    const op = await this.requireOperator();
    if (!(await this.isSetupComplete(op.id))) {
      throw new ConflictException(problem(409, 'Setup incomplete', 'Finish first-run setup before signing in.'));
    }
    return op;
  }

  private badCeremony(): BadRequestException {
    return new BadRequestException(problem(400, 'Invalid or expired ceremony'));
  }

  private invalidLogin(): UnauthorizedException {
    return new UnauthorizedException(problem(401, 'Authentication failed'));
  }
}
