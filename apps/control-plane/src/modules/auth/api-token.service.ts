import { Injectable } from '@nestjs/common';
import { type ApiScope, id, type TokenIssued, type TokenSummary } from '@deckhand/contracts';
import { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { generateSessionSecret, hashToken } from './auth-crypto.js';

/** The principal an authenticated scoped token resolves to. */
export interface ValidatedToken {
  operatorId: string;
  scopes: ApiScope[];
  tokenId: string;
}

// Recognisable, non-sensitive prefix for the opaque secret (secret-scanner
// friendly, GitHub `ghp_`-style). The whole `dk_…` string is what the client
// sends and what is hashed at rest.
const TOKEN_SECRET_PREFIX = 'dk_';

/**
 * Scoped, revocable API tokens for non-browser clients (FR-9/FR-10, AR-6;
 * Story 1.5). Mirrors the operator-session model exactly: the client holds an
 * opaque secret, only its SHA-256 hash is stored, and validity is re-checked
 * against the DB on every request so revocation is immediate and independent
 * (AC3). Chosen over JWTs because instant revocation is a hard requirement.
 */
@Injectable()
export class ApiTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Issue a scoped token. The plaintext secret is returned ONCE, here only. */
  async issue(operatorId: string, name: string, scopes: ApiScope[]): Promise<TokenIssued> {
    const tokenId = id.token.generate();
    const secret = `${TOKEN_SECRET_PREFIX}${generateSessionSecret()}`;
    const row = await this.prisma.client.apiToken.create({
      data: { id: tokenId, operatorId, name, tokenHash: hashToken(secret), scopes },
    });
    // Audit the issue (never the secret) to the append-only log.
    await this.audit.record({
      actor: operatorId,
      action: 'token.issued',
      target: tokenId,
      metadata: { scopes },
    });
    return {
      id: row.id,
      name: row.name,
      scopes: row.scopes as ApiScope[],
      token: secret,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /**
   * Resolve a bearer secret to its principal, or null when unknown / revoked.
   * Bumps `lastUsedAt` — the authoritative, independent "use recorded" trail
   * (AC2). No stale grace: a revoked token is denied on its very next call (AC3).
   */
  async validate(secret: string): Promise<ValidatedToken | null> {
    if (!secret) return null;
    const row = await this.prisma.client.apiToken.findUnique({
      where: { tokenHash: hashToken(secret) },
    });
    if (!row || row.revokedAt !== null) return null;
    // Bump lastUsedAt, but only while still live — `revokedAt: null` guards a
    // concurrent revoke landing between the read above and this write, so a
    // revoked token never has its use trail advanced. Fire-and-forget: a failed
    // use-stamp must never break the request path (mirrors AuditService).
    await this.prisma.client.apiToken
      .updateMany({ where: { id: row.id, revokedAt: null }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
    return { operatorId: row.operatorId, scopes: row.scopes as ApiScope[], tokenId: row.id };
  }

  /**
   * Revoke one token immediately (AC3). Scoped to the owning operator; returns
   * whether a live token was revoked (idempotent — re-revoking is a no-op).
   */
  async revoke(tokenId: string, operatorId: string): Promise<boolean> {
    const result = await this.prisma.client.apiToken.updateMany({
      where: { id: tokenId, operatorId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count > 0) {
      await this.audit.record({ actor: operatorId, action: 'token.revoked', target: tokenId });
    }
    return result.count > 0;
  }

  /** List an operator's tokens — metadata only, never the secret/hash. */
  async list(operatorId: string): Promise<TokenSummary[]> {
    const rows = await this.prisma.client.apiToken.findMany({
      where: { operatorId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      scopes: row.scopes as ApiScope[],
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    }));
  }
}
