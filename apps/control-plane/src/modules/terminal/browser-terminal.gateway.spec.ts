import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { NotFoundException } from '@nestjs/common';
import { id } from '@deckhand/contracts';
import { BrowserTerminalGateway } from './browser-terminal.gateway.js';
import type { TerminalRelayService } from './terminal-relay.service.js';
import type { AgentConnectionRegistry } from '../agents/agent-connection.registry.js';
import type { SessionsService } from '../sessions/sessions.service.js';
import type { ApiTokenService } from '../auth/api-token.service.js';
import type { SessionService } from '../auth/session.service.js';
import type { AuditService } from '../../common/audit.service.js';

function fakeWs() {
  const handlers: Record<string, Array<() => void>> = {};
  const ws = {
    close: vi.fn(),
    on: vi.fn((event: string, cb: () => void) => {
      (handlers[event] ??= []).push(cb);
      return ws;
    }),
    off: vi.fn(),
  };
  return Object.assign(ws as unknown as WebSocket, {
    emit: (event: string) => handlers[event]?.forEach((cb) => cb()),
  });
}

function request(opts: { cookie?: string; auth?: string; url?: string }): IncomingMessage {
  return {
    headers: { cookie: opts.cookie, authorization: opts.auth },
    url: opts.url ?? '/api/v1/terminal',
  } as unknown as IncomingMessage;
}

const operatorId = id.operator.generate();
const hostId = id.host.generate();
const sessionId = id.session.generate();

interface Doubles {
  sessions: SessionService;
  tokens: ApiTokenService;
  sessionsService: SessionsService;
  connections: AgentConnectionRegistry;
  relay: TerminalRelayService;
  audit: AuditService;
  registerBrowser: ReturnType<typeof vi.fn>;
  openTerminalStream: ReturnType<typeof vi.fn>;
  auditRecord: ReturnType<typeof vi.fn>;
}

function makeGateway(over: {
  cookieSession?: { operatorId: string } | null;
  token?: { operatorId: string; scopes: string[]; tokenId: string } | null;
  getSession?: () => Promise<{ hostId: string; status: string }>;
  openStream?: () => Promise<{ streamId: string }>;
}): { gateway: BrowserTerminalGateway; d: Doubles } {
  const registerBrowser = vi.fn();
  const openTerminalStream = over.openStream ?? vi.fn(() => Promise.resolve({ streamId: 'term_1' }));
  const auditRecord = vi.fn(() => Promise.resolve());
  const d: Doubles = {
    sessions: { validate: vi.fn(() => Promise.resolve(over.cookieSession ?? null)) } as unknown as SessionService,
    tokens: { validate: vi.fn(() => Promise.resolve(over.token ?? null)) } as unknown as ApiTokenService,
    sessionsService: {
      get: over.getSession ?? (() => Promise.resolve({ hostId, status: 'running' })),
    } as unknown as SessionsService,
    connections: { openTerminalStream } as unknown as AgentConnectionRegistry,
    relay: { registerBrowser } as unknown as TerminalRelayService,
    audit: { record: auditRecord } as unknown as AuditService,
    registerBrowser,
    openTerminalStream: openTerminalStream as ReturnType<typeof vi.fn>,
    auditRecord,
  };
  const gateway = new BrowserTerminalGateway(
    d.sessions,
    d.tokens,
    d.sessionsService,
    d.connections,
    d.relay,
    d.audit,
  );
  return { gateway, d };
}

const url = (sid: string | null) =>
  sid ? `/api/v1/terminal?sessionId=${sid}` : '/api/v1/terminal';

describe('BrowserTerminalGateway (Story 2.4)', () => {
  it('closes 4401 when neither a session cookie nor a token authenticates', async () => {
    const { gateway } = makeGateway({});
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4401, expect.any(String));
  });

  it('closes 4403 when a scoped token lacks sessions:attach', async () => {
    const { gateway } = makeGateway({
      token: { operatorId, scopes: ['sessions:read'], tokenId: 'tok_1' },
    });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ auth: 'Bearer dk_x', url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4403, expect.any(String));
  });

  it('closes 4400 when sessionId is missing', async () => {
    const { gateway } = makeGateway({ cookieSession: { operatorId } });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ cookie: 'deckhand.session=s', url: url(null) }));
    expect(ws.close).toHaveBeenCalledWith(4400, expect.any(String));
  });

  it('closes 4404 when the session is not owned/found (no leak)', async () => {
    const { gateway } = makeGateway({
      cookieSession: { operatorId },
      getSession: () => Promise.reject(new NotFoundException()),
    });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4404, expect.any(String));
  });

  it('closes 4409 when the session is not attachable (e.g. spawning)', async () => {
    const { gateway } = makeGateway({
      cookieSession: { operatorId },
      getSession: () => Promise.resolve({ hostId, status: 'spawning' }),
    });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4409, expect.any(String));
  });

  it('closes 4409 when the agent cannot open the stream', async () => {
    const { gateway } = makeGateway({
      cookieSession: { operatorId },
      openStream: vi.fn(() => Promise.reject(new Error('no live agent'))),
    });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4409, expect.any(String));
  });

  it('happy path: opens the stream, registers the browser, audits the attach', async () => {
    const { gateway, d } = makeGateway({ cookieSession: { operatorId } });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));

    expect(d.openTerminalStream).toHaveBeenCalledWith(hostId, sessionId);
    expect(d.registerBrowser).toHaveBeenCalledWith('term_1', ws, operatorId, []);
    expect(d.auditRecord).toHaveBeenCalledWith({
      actor: operatorId,
      action: 'session.terminal.attached',
      target: sessionId,
      metadata: { hostId, streamId: 'term_1' },
    });
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('supersedes a prior attach to the same session — newest wins (D2)', async () => {
    // A reattach (reload / reconnect / dev StrictMode remount) is the same operator
    // re-attaching; the newcomer must WIN (rejecting it broke reattach — AC2). The
    // prior socket is closed (4409, fatal for the old client) and the new one
    // registers.
    const { gateway, d } = makeGateway({ cookieSession: { operatorId } });
    const first = fakeWs();
    const second = fakeWs();

    await gateway.handleConnection(first, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    await gateway.handleConnection(second, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));

    expect(first.close).toHaveBeenCalledWith(4409, expect.any(String)); // prior superseded
    expect(second.close).not.toHaveBeenCalled(); // newcomer wins
    expect(d.registerBrowser).toHaveBeenCalledTimes(2);
  });

  it('frees the session slot when the first attach closes (re-attach allowed)', async () => {
    const { gateway, d } = makeGateway({ cookieSession: { operatorId } });
    const first = fakeWs();

    await gateway.handleConnection(first, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    first.emit('close'); // operator disconnects

    const second = fakeWs();
    await gateway.handleConnection(second, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));

    expect(second.close).not.toHaveBeenCalled();
    expect(d.registerBrowser).toHaveBeenCalledTimes(2);
  });
});
