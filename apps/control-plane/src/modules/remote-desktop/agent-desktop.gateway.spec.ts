import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { AgentDesktopGateway } from './agent-desktop.gateway.js';
import type { DesktopRelayService } from './desktop-relay.service.js';
import type { ApiTokenService } from '../auth/api-token.service.js';

function fakeWs() {
  return { close: vi.fn(), on: vi.fn(), off: vi.fn() } as unknown as WebSocket;
}

function request(opts: { origin?: string; auth?: string; url?: string }): IncomingMessage {
  return {
    headers: { origin: opts.origin, authorization: opts.auth },
    url: opts.url ?? '/api/v1/agents/remote-desktop',
  } as unknown as IncomingMessage;
}

function makeGateway(token: { operatorId: string; scopes: string[]; tokenId: string } | null) {
  const registerAgent = vi.fn();
  const tokens = { validate: vi.fn(() => Promise.resolve(token)) } as unknown as ApiTokenService;
  const relay = { registerAgent } as unknown as DesktopRelayService;
  return { gateway: new AgentDesktopGateway(tokens, relay), registerAgent };
}

describe('AgentDesktopGateway (Story 2.6)', () => {
  const okToken = { operatorId: 'op_1', scopes: ['agents:connect'], tokenId: 'tok_1' };
  const streamUrl = '/api/v1/agents/remote-desktop?streamId=rdesk_1';

  it('closes 4403 on a browser Origin (defense-in-depth CSWSH)', async () => {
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
    await gateway.handleConnection(ws, request({ auth: 'Bearer dk_x', url: '/api/v1/agents/remote-desktop' }));
    expect(ws.close).toHaveBeenCalledWith(4400, expect.any(String));
  });

  it('registers the agent socket with the relay on a valid dial-back', async () => {
    const { gateway, registerAgent } = makeGateway(okToken);
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ auth: 'Bearer dk_x', url: streamUrl }));
    expect(registerAgent).toHaveBeenCalledWith('rdesk_1', ws, 'op_1', []);
    expect(ws.close).not.toHaveBeenCalled();
  });
});
