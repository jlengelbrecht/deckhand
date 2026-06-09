import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { AgentTerminalGateway } from './agent-terminal.gateway.js';
import { verifyAgentUpgrade } from '../agents/agent-gateway.js';
import type { TerminalRelayService } from './terminal-relay.service.js';
import type { ApiTokenService } from '../auth/api-token.service.js';

function fakeWs() {
  return { close: vi.fn(), on: vi.fn(), off: vi.fn() } as unknown as WebSocket;
}

function request(opts: { origin?: string; auth?: string; url?: string }): IncomingMessage {
  return {
    headers: { origin: opts.origin, authorization: opts.auth },
    url: opts.url ?? '/api/v1/agents/terminal',
  } as unknown as IncomingMessage;
}

function makeGateway(token: { operatorId: string; scopes: string[]; tokenId: string } | null) {
  const registerAgent = vi.fn();
  const tokens = { validate: vi.fn(() => Promise.resolve(token)) } as unknown as ApiTokenService;
  const relay = { registerAgent } as unknown as TerminalRelayService;
  return { gateway: new AgentTerminalGateway(tokens, relay), registerAgent };
}

describe('verifyAgentUpgrade (reused for the terminal ingest, CSWSH)', () => {
  it('rejects an upgrade carrying a browser Origin', () => {
    expect(verifyAgentUpgrade({ origin: 'https://evil.example', req: { headers: {} } as IncomingMessage })).toBe(
      false,
    );
  });
  it('allows a non-browser upgrade (no Origin)', () => {
    expect(verifyAgentUpgrade({ req: { headers: {} } as IncomingMessage })).toBe(true);
  });
});

describe('AgentTerminalGateway (Story 2.4)', () => {
  const okToken = { operatorId: 'op_1', scopes: ['agents:connect'], tokenId: 'tok_1' };
  const streamUrl = '/api/v1/agents/terminal?streamId=term_1';

  it('closes 4403 on a browser Origin (defense-in-depth)', async () => {
    const { gateway, registerAgent } = makeGateway(okToken);
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ origin: 'https://x', url: streamUrl }));
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String));
    expect(registerAgent).not.toHaveBeenCalled();
  });

  it('closes 4401 when the bearer is missing', async () => {
    const { gateway } = makeGateway(okToken);
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ url: streamUrl }));
    expect(ws.close).toHaveBeenCalledWith(4401, expect.any(String));
  });

  it('closes 4401 when the token is invalid/revoked', async () => {
    const { gateway } = makeGateway(null);
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ auth: 'Bearer dk_x', url: streamUrl }));
    expect(ws.close).toHaveBeenCalledWith(4401, expect.any(String));
  });

  it('closes 4403 when the token lacks agents:connect', async () => {
    const { gateway } = makeGateway({ operatorId: 'op_1', scopes: ['sessions:read'], tokenId: 'tok_1' });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ auth: 'Bearer dk_x', url: streamUrl }));
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String));
  });

  it('closes 4400 when streamId is missing', async () => {
    const { gateway } = makeGateway(okToken);
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ auth: 'Bearer dk_x', url: '/api/v1/agents/terminal' }));
    expect(ws.close).toHaveBeenCalledWith(4400, expect.any(String));
  });

  it('registers the agent socket with the relay on a valid dial-back', async () => {
    const { gateway, registerAgent } = makeGateway(okToken);
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ auth: 'Bearer dk_x', url: streamUrl }));
    expect(registerAgent).toHaveBeenCalledWith('term_1', ws, 'op_1', []);
    expect(ws.close).not.toHaveBeenCalled();
  });
});
