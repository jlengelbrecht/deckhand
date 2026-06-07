import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { healthSchema } from '@deckhand/contracts';
import { AppController } from './app.controller.js';

describe('AppController', () => {
  it('returns a contract-valid health payload', () => {
    const controller = new AppController();
    const result = controller.getHealth();
    expect(() => healthSchema.parse(result)).not.toThrow();
    expect(result.status).toBe('ok');
    expect(result.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });
});
