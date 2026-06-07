import 'reflect-metadata';
import cookieParser from 'cookie-parser';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadEnvOrExit } from './config/env.js';

// Binds localhost / tunnel-agnostic in code (AR-11). The operator-session +
// ceremony cookies are parsed by cookie-parser; the global app-level auth guard
// (FR-2) is registered inside AppModule. Scoped tokens, OpenAPI publish, and the
// WS gateway land in later Epic 1 stories.
async function bootstrap(): Promise<void> {
  // Validate the environment BEFORE building the app — fail fast and name any
  // missing/malformed required variable, never boot half-configured (NFR-2).
  const env = loadEnvOrExit();
  const app = await NestFactory.create(AppModule.forRoot(env));
  app.use(cookieParser());
  await app.listen(env.port, env.host);
}

void bootstrap();
