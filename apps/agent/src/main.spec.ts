import { describe, expect, it } from 'vitest';
import { id } from '@deckhand/contracts';
import { describeAgent } from './main.js';

describe('agent', () => {
  it('uses shared contract ids and MCP tool names', () => {
    const info = describeAgent();
    expect(id.session.is(info.sessionId)).toBe(true);
    expect(info.tools).toContain('spawnSession');
  });
});
