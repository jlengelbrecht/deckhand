import 'reflect-metadata';
import { VERSION_NEUTRAL, VersioningType } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { AppModule } from './app.module.js';
import { ProblemDetailsFilter } from './common/problem-details.filter.js';
import { loadEnvOrExit } from './config/env.js';

// Binds localhost / tunnel-agnostic in code (AR-11). The operator-session +
// ceremony cookies are parsed by cookie-parser; the global auth + scoped-token
// guards are registered inside AppModule; the global RFC 9457 problem-details
// filter (AC1) makes every error envelope uniform. URI versioning mounts new
// Secure API resources under `/api/v1/*` while `/health` and `/auth/*` stay
// version-neutral (unprefixed) — preserving the Story 1.4 contract + web proxy.
async function bootstrap(): Promise<void> {
  // Validate the environment BEFORE building the app — fail fast and name any
  // missing/malformed required variable, never boot half-configured (NFR-2).
  const env = loadEnvOrExit();
  const app = await NestFactory.create(AppModule.forRoot(env));
  app.use(cookieParser());
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableVersioning({
    type: VersioningType.URI,
    prefix: 'api/v',
    defaultVersion: VERSION_NEUTRAL,
  });
  // The secure WS surface (AC1) at /api/v1/ws rides the same HTTP server.
  app.useWebSocketAdapter(new WsAdapter(app));
  await app.listen(env.port, env.host);
}

void bootstrap();
