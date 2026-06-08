import { Inject, Injectable } from '@nestjs/common';
import * as OTPAuth from 'otpauth';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../db/prisma.service.js';
import { decryptSecret, encryptSecret } from './auth-crypto.js';

const ISSUER = 'Deckhand';
const ALGORITHM = 'SHA1';
const DIGITS = 6;
const PERIOD = 30;
const WINDOW = 1; // accept the adjacent step on each side for clock skew

/**
 * TOTP fallback factor (AR-5). The secret is symmetric, so it is stored
 * encrypted at rest (AES-256-GCM, see auth-crypto) — never plaintext. A replay
 * guard rejects any code whose time-step is at or below the last accepted step.
 */
@Injectable()
export class TotpService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Generate a fresh secret + `otpauth://` URI for authenticator-app enrollment. */
  generateSecret(label: string): { secret: string; otpauthUri: string } {
    const secret = new OTPAuth.Secret({ size: 20 });
    const totp = new OTPAuth.TOTP({
      issuer: ISSUER,
      label,
      algorithm: ALGORITHM,
      digits: DIGITS,
      period: PERIOD,
      secret,
    });
    return { secret: secret.base32, otpauthUri: totp.toString() };
  }

  /** Encrypt a base32 secret for storage. */
  encrypt(base32: string): string {
    return encryptSecret(base32, this.env.authEncryptionKey);
  }

  /**
   * Verify a code against a base32 secret. Returns the matched absolute
   * time-step (for the replay guard) or null when no code in the window matches.
   */
  verifyCode(base32: string, code: string, now: number = Date.now()): number | null {
    const totp = new OTPAuth.TOTP({
      algorithm: ALGORITHM,
      digits: DIGITS,
      period: PERIOD,
      secret: OTPAuth.Secret.fromBase32(base32),
    });
    const delta = totp.validate({ token: code, timestamp: now, window: WINDOW });
    if (delta === null) return null;
    return Math.floor(now / 1000 / PERIOD) + delta;
  }

  /** Verify a code against the operator's stored secret + enforce replay (AC3). */
  async verifyForOperator(operatorId: string, code: string, now: number = Date.now()): Promise<boolean> {
    const cred = await this.prisma.client.totpCredential.findUnique({ where: { operatorId } });
    if (!cred) return false;
    const base32 = decryptSecret(cred.secretEncrypted, this.env.authEncryptionKey);
    const step = this.verifyCode(base32, code, now);
    if (step === null) return false;
    if (cred.lastUsedStep !== null && step <= cred.lastUsedStep) return false; // replay
    await this.prisma.client.totpCredential.update({
      where: { operatorId },
      data: { lastUsedStep: step },
    });
    return true;
  }
}
