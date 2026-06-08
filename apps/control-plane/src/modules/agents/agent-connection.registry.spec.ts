import { describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { id, mcpSpawnSession } from '@deckhand/contracts';
import {
  AgentCommandError,
  AgentConnectionRegistry,
  NoLiveAgentError,
} from './agent-connection.registry.js';

/** A fake MCP client whose `callTool` returns the given result. */
function fakeClient(callTool: (req: unknown) => Promise<unknown>): Client {
  return { callTool: vi.fn(callTool) } as unknown as Client;
}

describe('AgentConnectionRegistry (Story 2.2)', () => {
  const hostId = id.host.generate();
  const sessionId = id.session.generate();
  const projectId = id.project.generate();
  const spawnArgs = { sessionId, projectId, mode: 'normal' as const };

  it('register/get/remove tracks a connection', () => {
    const reg = new AgentConnectionRegistry();
    const client = fakeClient(() => Promise.resolve({}));
    reg.register(hostId, { client, agentId: 'agt_1', operatorId: 'op_1' });
    expect(reg.get(hostId)?.agentId).toBe('agt_1');
    reg.remove(hostId, 'agt_1');
    expect(reg.get(hostId)).toBeUndefined();
  });

  it('remove is compare-and-set: a stale agentId does not evict a newer connection', () => {
    const reg = new AgentConnectionRegistry();
    const client = fakeClient(() => Promise.resolve({}));
    reg.register(hostId, { client, agentId: 'agt_new', operatorId: 'op_1' });
    // An old socket tearing down must not drop the entry a newer connection owns.
    reg.remove(hostId, 'agt_old');
    expect(reg.get(hostId)?.agentId).toBe('agt_new');
  });

  it('spawnSession calls the typed tool and validates the result (AC1, AC5)', async () => {
    const result = { pid: 4242, startedAt: '2026-06-07T12:00:00.000Z' };
    const callTool = vi.fn(() => Promise.resolve({ structuredContent: result }));
    const reg = new AgentConnectionRegistry();
    reg.register(hostId, { client: fakeClient(callTool), agentId: 'agt_1', operatorId: 'op_1' });

    const out = await reg.spawnSession(hostId, spawnArgs);

    expect(callTool).toHaveBeenCalledWith({ name: mcpSpawnSession.name, arguments: spawnArgs });
    expect(out).toEqual(result);
  });

  it('throws NoLiveAgentError when the host has no live connection (AC3)', async () => {
    const reg = new AgentConnectionRegistry();
    await expect(reg.spawnSession(hostId, spawnArgs)).rejects.toBeInstanceOf(NoLiveAgentError);
  });

  it('throws AgentCommandError when the Agent reports isError (AC1 failure path)', async () => {
    const callTool = vi.fn(() =>
      Promise.resolve({ isError: true, content: [{ text: 'spawnSession failed: ENOENT' }] }),
    );
    const reg = new AgentConnectionRegistry();
    reg.register(hostId, { client: fakeClient(callTool), agentId: 'agt_1', operatorId: 'op_1' });

    await expect(reg.spawnSession(hostId, spawnArgs)).rejects.toBeInstanceOf(AgentCommandError);
  });

  it('rejects when the Agent returns a malformed result (contract violation)', async () => {
    const callTool = vi.fn(() => Promise.resolve({ structuredContent: { pid: -1 } }));
    const reg = new AgentConnectionRegistry();
    reg.register(hostId, { client: fakeClient(callTool), agentId: 'agt_1', operatorId: 'op_1' });

    await expect(reg.spawnSession(hostId, spawnArgs)).rejects.toBeDefined();
  });
});
