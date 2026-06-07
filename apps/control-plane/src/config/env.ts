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
});

/** Validated, camelCase runtime configuration. */
export interface Env {
  databaseUrl: string;
  host: string;
  port: number;
  nodeEnv: 'development' | 'production' | 'test';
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
