import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadEnvOrExit } from './config/env.js';

// Binds localhost / tunnel-agnostic in code (AR-11). Full Secure API wiring
// (auth, scoped tokens, OpenAPI, WS gateway) lands in later Epic 1 stories.
async function bootstrap(): Promise<void> {
  // Validate the environment BEFORE building the app — fail fast and name any
  // missing/malformed required variable, never boot half-configured (NFR-2).
  const env = loadEnvOrExit();
  const app = await NestFactory.create(AppModule);
  await app.listen(env.port, env.host);
}

void bootstrap();
