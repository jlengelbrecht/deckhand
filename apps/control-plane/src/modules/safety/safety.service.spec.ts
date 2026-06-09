import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { id } from '@deckhand/contracts';
import { SafetyService } from './safety.service.js';

describe('SafetyService (Story 2.2 seam, AR-16)', () => {
  it('reports NO active envelope for any project in v1 (envelope ships in Epic 5)', async () => {
    const safety = new SafetyService();
    expect(await safety.getActiveEnvelope(id.project.generate())).toBeNull();
    expect(await safety.getActiveEnvelope(id.project.generate())).toBeNull();
  });
});
