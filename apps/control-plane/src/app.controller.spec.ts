import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { healthSchema, problemDetailsSchema } from '@deckhand/contracts';
import { AppController } from './app.controller.js';
import type { DatabaseHealthService } from './health/db.health.js';

const dbHealth = (ready: boolean): DatabaseHealthService =>
  ({ isReady: () => Promise.resolve(ready) }) as DatabaseHealthService;

describe('AppController', () => {
  it('returns a contract-valid health payload when the database is reachable', async () => {
    const controller = new AppController(dbHealth(true));
    const result = await controller.getHealth();
    expect(() => healthSchema.parse(result)).not.toThrow();
    expect(result.status).toBe('ok');
    expect(result.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('throws a 503 with an RFC 9457 problem-details body when the database is unreachable', async () => {
    const controller = new AppController(dbHealth(false));
    await expect(controller.getHealth()).rejects.toBeInstanceOf(ServiceUnavailableException);
    try {
      await controller.getHealth();
      expect.unreachable('getHealth should have thrown');
    } catch (error) {
      const exception = error as ServiceUnavailableException;
      expect(exception.getStatus()).toBe(503);
      const body = exception.getResponse();
      expect(() => problemDetailsSchema.parse(body)).not.toThrow();
      expect((body as { status: number }).status).toBe(503);
    }
  });
});
