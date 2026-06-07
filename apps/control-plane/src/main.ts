import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

// Binds localhost / tunnel-agnostic in code (AR-11). Full Secure API wiring
// (auth, scoped tokens, OpenAPI, WS gateway) lands in later Epic 1 stories.
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '127.0.0.1');
}

void bootstrap();
