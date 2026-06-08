// Runtime environment configuration for the Control Plane (FR-1, NFR-2).
//
// This is app-internal config — NOT a wire contract — so the schema lives here,
// not in `packages/contracts`. The Control Plane validates its environment
// BEFORE the Nest application is created (see main.ts); a missing or malformed
// required variable fails fast with a human-readable message naming the
// offending variable, rather than booting half-configured (e.g. the historical
// `Number(process.env.PORT)` → NaN → random-port bug).
import { z } from 'zod';

const envSchema = z.object({
  // Required: Postgres connection string used by the Prisma driver adapter.
  DATABASE_URL: z
    .string({ message: 'DATABASE_URL is required' })
    .min(1, 'DATABASE_URL is required'),
  // Optional: TCP port. Empty/unset → default 3000 (matches compose's
  // `${PORT:-3000}`); otherwise must be a whole number in 1–65535. Non-integer
  // forms ("3000.0", "0x1F", whitespace) are rejected rather than silently
  // coerced.
  PORT: z.preprocess(
    (v) => {
      if (v === undefined || v === '') return undefined;
      if (typeof v === 'string' && !/^\d+$/.test(v.trim())) return Number.NaN;
      return v;
    },
    z.coerce
      .number({ message: 'PORT must be a whole number between 1 and 65535' })
      .int('PORT must be a whole number between 1 and 65535')
      .min(1, 'PORT must be between 1 and 65535')
      .max(65535, 'PORT must be between 1 and 65535')
      .default(3000),
  ),
  // Optional: bind address. Defaults to localhost (AR-11 — tunnel-agnostic; no
  // inbound exposure in code, external access is a transport concern).
  HOST: z.string().min(1, 'HOST must be a non-empty host').default('127.0.0.1'),
  // Optional: runtime mode.
  NODE_ENV: z
    .enum(['development', 'production', 'test'], {
      message: 'NODE_ENV must be one of: development, production, test',
    })
    .default('development'),
  // --- Operator auth (FR-2, AR-5; Story 1.4) -----------------------------
  // Required: 32-byte key (base64) for AES-256-GCM encryption of the TOTP
  // secret at rest. Generate with `openssl rand -base64 32`. Validated to decode
  // to exactly 32 bytes; the value is never echoed in error output.
  AUTH_ENCRYPTION_KEY: z
    .string({ message: 'AUTH_ENCRYPTION_KEY is required (base64 of 32 bytes; `openssl rand -base64 32`)' })
    .min(1, 'AUTH_ENCRYPTION_KEY is required (base64 of 32 bytes; `openssl rand -base64 32`)')
    .refine((v) => decodedByteLength(v) === 32, {
      message: 'AUTH_ENCRYPTION_KEY must be base64 of exactly 32 bytes (`openssl rand -base64 32`)',
    }),
  // Optional: WebAuthn Relying Party id (the registrable domain). Defaults to
  // `localhost` for dev; MUST be set to the deployment hostname in production.
  RP_ID: z.string().min(1, 'RP_ID must be a non-empty host').default('localhost'),
  // Optional: WebAuthn RP display name.
  RP_NAME: z.string().min(1).default('Deckhand'),
  // Optional: expected origin(s) for ceremony verification — comma-separated.
  // Defaults to the Vite dev origin; set to the deployment origin in production.
  RP_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  // Optional: operator session lifetime in hours (1..720). Default 12.
  SESSION_TTL_HOURS: z.coerce
    .number({ message: 'SESSION_TTL_HOURS must be a whole number of hours (1..720)' })
    .int('SESSION_TTL_HOURS must be a whole number of hours (1..720)')
    .min(1, 'SESSION_TTL_HOURS must be between 1 and 720')
    .max(720, 'SESSION_TTL_HOURS must be between 1 and 720')
    .default(12),
  // --- Coding-Agent sessions (FR-5; Story 2.2) ---------------------------
  // Optional: max concurrent (spawning|running) sessions per project (1..100).
  // The cap is enforced in a serializable transaction at spawn (AC4). Default 5.
  SESSIONS_MAX_PER_PROJECT: z.coerce
    .number({ message: 'SESSIONS_MAX_PER_PROJECT must be a whole number (1..100)' })
    .int('SESSIONS_MAX_PER_PROJECT must be a whole number (1..100)')
    .min(1, 'SESSIONS_MAX_PER_PROJECT must be between 1 and 100')
    .max(100, 'SESSIONS_MAX_PER_PROJECT must be between 1 and 100')
    .default(5),
})
  // Production must not run on the localhost WebAuthn defaults — the ceremony
  // origin/RP id must match the real deployment domain or every passkey fails.
  .superRefine((data, ctx) => {
    // RP_ORIGIN must list at least one real origin after splitting (e.g. " , "
    // is non-empty as a string but parses to nothing → every ceremony would fail).
    if (data.RP_ORIGIN.split(',').map((o) => o.trim()).filter((o) => o.length > 0).length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['RP_ORIGIN'],
        message: 'RP_ORIGIN must list at least one origin',
      });
    }
    if (data.NODE_ENV === 'production' && data.RP_ID === 'localhost') {
      ctx.addIssue({
        code: 'custom',
        path: ['RP_ID'],
        message: 'RP_ID must be set to the deployment hostname in production (not localhost)',
      });
    }
    if (data.NODE_ENV === 'production' && data.RP_ORIGIN.includes('localhost')) {
      ctx.addIssue({
        code: 'custom',
        path: ['RP_ORIGIN'],
        message: 'RP_ORIGIN must be set to the deployment origin in production (not localhost)',
      });
    }
  });

/** Decoded byte length of a base64 string (0 if it is not valid base64). */
function decodedByteLength(value: string): number {
  try {
    return Buffer.from(value, 'base64').length;
  } catch {
    return 0;
  }
}

/** Validated, camelCase runtime configuration. */
export interface Env {
  databaseUrl: string;
  host: string;
  port: number;
  nodeEnv: 'development' | 'production' | 'test';
  /** Base64 of the 32-byte AES-256-GCM key for TOTP-at-rest (AR-5). */
  authEncryptionKey: string;
  /** WebAuthn Relying Party id (registrable domain). */
  rpId: string;
  /** WebAuthn RP display name. */
  rpName: string;
  /** Expected origin(s) for WebAuthn ceremony verification. */
  rpOrigins: string[];
  /** Operator session lifetime in hours. */
  sessionTtlHours: number;
  /** Max concurrent (spawning|running) Coding-Agent sessions per project (AC4). */
  sessionsMaxPerProject: number;
}

export type ValidateEnvResult =
  | { success: true; env: Env }
  | { success: false; message: string };

/**
 * Validate the given environment source (defaults to `process.env`). Pure — it
 * never exits the process — so it is unit-testable. Returns either the parsed,
 * camelCased {@link Env} or a human-readable message naming each offending
 * variable (no secret values are echoed).
 */
export function validateEnv(source: Record<string, unknown> = process.env): ValidateEnvResult {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) {
    return {
      success: true,
      env: {
        databaseUrl: parsed.data.DATABASE_URL,
        host: parsed.data.HOST,
        port: parsed.data.PORT,
        nodeEnv: parsed.data.NODE_ENV,
        authEncryptionKey: parsed.data.AUTH_ENCRYPTION_KEY,
        rpId: parsed.data.RP_ID,
        rpName: parsed.data.RP_NAME,
        rpOrigins: parsed.data.RP_ORIGIN.split(',')
          .map((o) => o.trim())
          .filter((o) => o.length > 0),
        sessionTtlHours: parsed.data.SESSION_TTL_HOURS,
        sessionsMaxPerProject: parsed.data.SESSIONS_MAX_PER_PROJECT,
      },
    };
  }

  const lines = parsed.error.issues.map((issue) => {
    const name = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `  - ${name}: ${issue.message}`;
  });
  return {
    success: false,
    message: `Invalid environment configuration:\n${lines.join('\n')}`,
  };
}

/**
 * Validate the environment or terminate the process. Used at boot so the
 * Control Plane never starts half-configured (NFR-2). On failure it prints the
 * naming message to stderr and exits non-zero.
 */
export function loadEnvOrExit(source: Record<string, unknown> = process.env): Env {
  const result = validateEnv(source);
  if (!result.success) {
    // Boot-time fatal, before the Nest logger exists.
    console.error(result.message);
    process.exit(1);
  }
  return result.env;
}
