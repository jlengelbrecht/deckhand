import { type DynamicModule, Global, Module } from '@nestjs/common';
import type { Env } from './env.js';

/** DI token for the validated runtime {@link Env} (Story 1.4). */
export const ENV = 'DECKHAND_ENV';

/**
 * Exposes the validated environment (parsed in `main.ts` before the app is
 * created) to the DI container so services consume typed config instead of
 * reading `process.env` ad hoc. Global so any module can inject {@link ENV}.
 */
@Global()
@Module({})
export class ConfigModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: ENV, useValue: env }],
      exports: [ENV],
    };
  }
}
