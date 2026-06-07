import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../db/prisma.service.js';
import { generateSessionSecret, hashToken } from './auth-crypto.js';

/**
 * Server-side operator sessions (AR-5, AR-6). The cookie carries an opaque
 * random secret; only its SHA-256 hash is stored. Validity is re-checked against
 * the DB on every request, so expiry and revocation are immediate — no stale
 * grace (AC4). Chosen over JWTs precisely because revocation must be instant.
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Issue a session for an operator; returns the opaque cookie value. */
  async create(operatorId: string): Promise<string> {
    // Opportunistic cleanup so expired/revoked rows don't accumulate forever.
    const now = new Date();
    await this.prisma.client.operatorSession.deleteMany({
      where: { OR: [{ expiresAt: { lt: now } }, { revokedAt: { not: null } }] },
    });
    const secret = generateSessionSecret();
    const expiresAt = new Date(now.getTime() + this.env.sessionTtlHours * 3_600_000);
    await this.prisma.client.operatorSession.create({
      data: { id: randomUUID(), operatorId, tokenHash: hashToken(secret), expiresAt },
    });
    return secret;
  }

  /**
   * Resolve a cookie value to its operator, or null when missing / expired /
   * revoked. Bumps lastUsedAt. No grace period (AC4).
   */
  async validate(secret: string): Promise<{ operatorId: string } | null> {
    if (!secret) return null;
    const row = await this.prisma.client.operatorSession.findUnique({
      where: { tokenHash: hashToken(secret) },
    });
    if (!row || row.revokedAt !== null || row.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    await this.prisma.client.operatorSession
      .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
    return { operatorId: row.operatorId };
  }

  /** Revoke a session immediately (sign-out, AC4). */
  async revoke(secret: string): Promise<void> {
    if (!secret) return;
    await this.prisma.client.operatorSession.updateMany({
      where: { tokenHash: hashToken(secret), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
