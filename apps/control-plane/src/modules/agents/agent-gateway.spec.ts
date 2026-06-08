import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { ApiScope } from '@deckhand/contracts';
import type { Principal } from '../../common/principal.js';
import type { ApiTokenService } from '../auth/api-token.service.js';
import type { AgentsService } from './agents.service.js';
import { AgentConnectionRegistry } from './agent-connection.registry.js';
import { AgentGateway, verifyAgentUpgrade } from './agent-gateway.js';

const req = (headers: Record<string, string | undefined>): IncomingMessage =>
  ({ headers }) as unknown as IncomingMessage;

describe('verifyAgentUpgrade (CSWSH guard, AC2/AC3)', () => {
  it('accepts a non-browser upgrade with no Origin header', () => {
    expect(verifyAgentUpgrade({ req: req({ authorization: 'Bearer dk_x' }) })).toBe(true);
  });

  it('rejects any upgrade carrying a browser Origin (cross-site WS hijack)', () => {
    expect(verifyAgentUpgrade({ req: req({ origin: 'https://evil.example' }) })).toBe(false);
    expect(verifyAgentUpgrade({ origin: 'https://evil.example', req: req({}) })).toBe(false);
  });
});

interface CloseCall {
  code: number;
  reason: string;
}
function fakeSocket(): { socket: WebSocket; closes: CloseCall[] } {
  const closes: CloseCall[] = [];
  const socket = {
    close: (code: number, reason: string): void => {
      closes.push({ code, reason });
    },
    on: (): WebSocket => socket,
  } as unknown as WebSocket;
  return { socket, closes };
}

function fakeTokens(principal: Principal | null): ApiTokenService {
  return { validate: () => Promise.resolve(principal) } as unknown as ApiTokenService;
}

function fakeAgents(): {
  service: AgentsService;
  rejections: { operatorId: string; reason: string }[];
} {
  const rejections: { operatorId: string; reason: string }[] = [];
  const service = {
    recordRejection: (operatorId: string, reason: string): Promise<void> => {
      rejections.push({ operatorId, reason });
      return Promise.resolve();
    },
  } as unknown as AgentsService;
  return { service, rejections };
}

/** The reject paths never reach registration, so a fresh empty registry suffices. */
const fakeRegistry = (): AgentConnectionRegistry => new AgentConnectionRegistry();

const principal = (scopes: ApiScope[]): Principal => ({
  kind: 'scoped-token',
  operatorId: 'op_01JABCDEFGHJKMNPQRSTVWXYZ0',
  scopes,
  tokenId: 'tok_01JABCDEFGHJKMNPQRSTVWXYZ0',
});

describe('AgentGateway.handleConnection (reject paths are closed + audited, AC3)', () => {
  it('rejects + audits a browser Origin that bypassed verifyClient (defense-in-depth)', async () => {
    const { service: agents, rejections } = fakeAgents();
    const gw = new AgentGateway(fakeTokens(principal(['agents:connect'])), agents, fakeRegistry());
    const { socket, closes } = fakeSocket();

    await gw.handleConnection(socket, req({ origin: 'https://evil.example' }));

    expect(rejections).toEqual([{ operatorId: 'anonymous', reason: 'browser-origin' }]);
    expect(closes).toEqual([{ code: 4403, reason: 'origin not allowed' }]);
  });

  it('rejects + audits a missing Authorization header', async () => {
    const { service: agents, rejections } = fakeAgents();
    const gw = new AgentGateway(fakeTokens(principal(['agents:connect'])), agents, fakeRegistry());
    const { socket, closes } = fakeSocket();

    await gw.handleConnection(socket, req({}));

    expect(rejections).toEqual([{ operatorId: 'anonymous', reason: 'missing-bearer' }]);
    expect(closes).toEqual([{ code: 4401, reason: 'authorization required' }]);
  });

  it('rejects + audits an invalid/revoked token (validate → null)', async () => {
    const { service: agents, rejections } = fakeAgents();
    const gw = new AgentGateway(fakeTokens(null), agents, fakeRegistry());
    const { socket, closes } = fakeSocket();

    await gw.handleConnection(socket, req({ authorization: 'Bearer dk_revoked' }));

    expect(rejections).toEqual([{ operatorId: 'anonymous', reason: 'invalid-or-revoked-token' }]);
    expect(closes).toEqual([{ code: 4401, reason: 'invalid token' }]);
  });

  it('rejects + audits a valid token lacking the agents:connect scope', async () => {
    const { service: agents, rejections } = fakeAgents();
    const p = principal([]); // no agents:connect
    const gw = new AgentGateway(fakeTokens(p), agents, fakeRegistry());
    const { socket, closes } = fakeSocket();

    await gw.handleConnection(socket, req({ authorization: 'Bearer dk_wrongscope' }));

    expect(rejections).toEqual([{ operatorId: p.operatorId, reason: 'insufficient-scope' }]);
    expect(closes).toEqual([{ code: 4403, reason: 'insufficient scope' }]);
  });
});
