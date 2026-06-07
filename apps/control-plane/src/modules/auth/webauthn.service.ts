import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../db/prisma.service.js';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** Mapped registration result ready to persist as a WebAuthnCredential. */
export interface RegisteredCredential {
  credentialId: string;
  publicKey: string; // base64url
  counter: number;
  transports: string[];
}

/**
 * WebAuthn/passkey ceremonies (AR-5) via @simplewebauthn/server. Challenges are
 * persisted server-side (auth_challenges) and consumed at `finish`, tying
 * begin↔finish and blocking replay. RP id/origin come from validated env so the
 * ceremony matches the deployment domain. The real authenticator crypto is
 * exercised end-to-end by the Playwright virtual authenticator (Task 8).
 */
@Injectable()
export class WebAuthnService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async beginRegistration(
    email: string,
    operatorId: string | null,
  ): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string }> {
    const options = await generateRegistrationOptions({
      rpName: this.env.rpName,
      rpID: this.env.rpId,
      userName: email,
      userID: new TextEncoder().encode(operatorId ?? email),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
    const challengeId = await this.storeChallenge('registration', options.challenge, operatorId);
    return { options, challengeId };
  }

  async finishRegistration(
    challengeId: string,
    response: RegistrationResponseJSON,
  ): Promise<RegisteredCredential | null> {
    const challenge = await this.consumeChallenge(challengeId, 'registration');
    if (!challenge) return null;
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: this.env.rpOrigins,
      expectedRPID: this.env.rpId,
      requireUserVerification: false,
    });
    if (!verification.verified || !verification.registrationInfo) return null;
    const cred = verification.registrationInfo.credential;
    return {
      credentialId: cred.id,
      publicKey: Buffer.from(cred.publicKey).toString('base64url'),
      counter: cred.counter,
      transports: cred.transports ?? [],
    };
  }

  async beginAuthentication(
    operatorId: string,
  ): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string } | null> {
    const creds = await this.prisma.client.webAuthnCredential.findMany({ where: { operatorId } });
    if (creds.length === 0) return null;
    const options = await generateAuthenticationOptions({
      rpID: this.env.rpId,
      allowCredentials: creds.map((c) => ({
        id: c.credentialId,
        transports: c.transports as AuthenticatorTransportFuture[],
      })),
      userVerification: 'preferred',
    });
    const challengeId = await this.storeChallenge('authentication', options.challenge, operatorId);
    return { options, challengeId };
  }

  async finishAuthentication(
    challengeId: string,
    response: AuthenticationResponseJSON,
  ): Promise<{ operatorId: string } | null> {
    const challenge = await this.consumeChallenge(challengeId, 'authentication');
    if (!challenge) return null;
    const cred = await this.prisma.client.webAuthnCredential.findUnique({
      where: { credentialId: response.id },
    });
    if (!cred) return null;
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: this.env.rpOrigins,
      expectedRPID: this.env.rpId,
      credential: {
        id: cred.credentialId,
        publicKey: new Uint8Array(Buffer.from(cred.publicKey, 'base64url')),
        counter: Number(cred.counter),
        transports: cred.transports as AuthenticatorTransportFuture[],
      },
      requireUserVerification: false,
    });
    if (!verification.verified) return null;
    await this.prisma.client.webAuthnCredential.update({
      where: { id: cred.id },
      data: { counter: BigInt(verification.authenticationInfo.newCounter) },
    });
    return { operatorId: cred.operatorId };
  }

  private async storeChallenge(
    kind: 'registration' | 'authentication',
    challenge: string,
    operatorId: string | null,
  ): Promise<string> {
    // Opportunistic cleanup so abandoned ceremonies (the begin endpoints are
    // public) don't accumulate unboundedly.
    await this.prisma.client.authChallenge.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    const row = await this.prisma.client.authChallenge.create({
      data: {
        id: randomUUID(),
        kind,
        challenge,
        operatorId: operatorId ?? null,
        expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
      },
    });
    return row.id;
  }

  /**
   * Load + atomically consume a challenge; null if missing, already consumed,
   * wrong kind, or expired. The delete is authoritative — we only proceed if we
   * actually removed the row, so a failed/raced delete cannot enable replay.
   */
  private async consumeChallenge(
    challengeId: string,
    kind: 'registration' | 'authentication',
  ): Promise<{ challenge: string; operatorId: string | null } | null> {
    const row = await this.prisma.client.authChallenge.findUnique({ where: { id: challengeId } });
    if (!row) return null;
    const { count } = await this.prisma.client.authChallenge.deleteMany({ where: { id: row.id } });
    if (count !== 1) return null; // someone else consumed it, or the delete failed
    if (row.kind !== kind || row.expiresAt.getTime() <= Date.now()) return null;
    return { challenge: row.challenge, operatorId: row.operatorId };
  }
}
