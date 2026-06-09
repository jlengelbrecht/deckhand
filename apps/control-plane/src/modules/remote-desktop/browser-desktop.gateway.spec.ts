import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { NotFoundException } from '@nestjs/common';
import { id } from '@deckhand/contracts';
import { BrowserDesktopGateway } from './browser-desktop.gateway.js';
import type { DesktopRelayService } from './desktop-relay.service.js';
import type { AgentConnectionRegistry } from '../agents/agent-connection.registry.js';
import type { SessionsService } from '../sessions/sessions.service.js';
import type { HostsService } from '../hosts/hosts.service.js';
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
    url: opts.url ?? '/api/v1/remote-desktop',
  } as unknown as IncomingMessage;
}

const operatorId = id.operator.generate();
const hostId = id.host.generate();
const sessionId = id.session.generate();

interface Doubles {
  registerBrowser: ReturnType<typeof vi.fn>;
  openDesktopStream: ReturnType<typeof vi.fn>;
  auditRecord: ReturnType<typeof vi.fn>;
}

function makeGateway(over: {
  cookieSession?: { operatorId: string } | null;
  token?: { operatorId: string; scopes: string[]; tokenId: string } | null;
  getSession?: () => Promise<{ hostId: string; status: string }>;
  getHost?: () => Promise<{ remoteDesktopType: string | null }>;
  openStream?: () => Promise<{ streamId: string }>;
}): { gateway: BrowserDesktopGateway; d: Doubles } {
  const registerBrowser = vi.fn();
  const openDesktopStream = over.openStream ?? vi.fn(() => Promise.resolve({ streamId: 'rdesk_1' }));
  const auditRecord = vi.fn(() => Promise.resolve());
  const sessions = {
    validate: vi.fn(() => Promise.resolve(over.cookieSession ?? null)),
  } as unknown as SessionService;
  const tokens = { validate: vi.fn(() => Promise.resolve(over.token ?? null)) } as unknown as ApiTokenService;
  const sessionsService = {
    get: over.getSession ?? (() => Promise.resolve({ hostId, status: 'running' })),
  } as unknown as SessionsService;
  const hostsService = {
    get: over.getHost ?? (() => Promise.resolve({ remoteDesktopType: 'vnc' })),
  } as unknown as HostsService;
  const connections = { openDesktopStream } as unknown as AgentConnectionRegistry;
  const relay = { registerBrowser } as unknown as DesktopRelayService;
  const audit = { record: auditRecord } as unknown as AuditService;
  const gateway = new BrowserDesktopGateway(
    sessions,
    tokens,
    sessionsService,
    hostsService,
    connections,
    relay,
    audit,
  );
  return {
    gateway,
    d: { registerBrowser, openDesktopStream: openDesktopStream as ReturnType<typeof vi.fn>, auditRecord },
  };
}

const url = (sid: string | null) =>
  sid ? `/api/v1/remote-desktop?sessionId=${sid}` : '/api/v1/remote-desktop';

describe('BrowserDesktopGateway (Story 2.6)', () => {
  it('closes 4401 when neither a session cookie nor a token authenticates', async () => {
    const { gateway } = makeGateway({});
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4401, expect.any(String));
  });

  it('closes 4403 when a scoped token lacks sessions:attach (reused from the terminal, AC2)', async () => {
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

  it('closes 4409 when the host has no remote desktop configured (AC3 server-side guard)', async () => {
    const { gateway, d } = makeGateway({
      cookieSession: { operatorId },
      getHost: () => Promise.resolve({ remoteDesktopType: null }),
    });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4409, expect.any(String));
    expect(d.openDesktopStream).not.toHaveBeenCalled(); // never reaches the agent
  });

  it('closes 4409 when the host advertises rdp — config-only in v1, no VNC stream (AC3)', async () => {
    const { gateway, d } = makeGateway({
      cookieSession: { operatorId },
      getHost: () => Promise.resolve({ remoteDesktopType: 'rdp' }),
    });
    const ws = fakeWs();
    await gateway.handleConnection(ws, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    expect(ws.close).toHaveBeenCalledWith(4409, expect.any(String));
    expect(d.openDesktopStream).not.toHaveBeenCalled(); // rdp never opens a VNC stream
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

    expect(d.openDesktopStream).toHaveBeenCalledWith(hostId, sessionId);
    expect(d.registerBrowser).toHaveBeenCalledWith('rdesk_1', ws, operatorId, []);
    expect(d.auditRecord).toHaveBeenCalledWith({
      actor: operatorId,
      action: 'session.remoteDesktop.attached',
      target: sessionId,
      metadata: { hostId, streamId: 'rdesk_1' },
    });
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('supersedes a prior desktop attach to the same session — newest wins', async () => {
    const { gateway, d } = makeGateway({ cookieSession: { operatorId } });
    const first = fakeWs();
    const second = fakeWs();

    await gateway.handleConnection(first, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));
    await gateway.handleConnection(second, request({ cookie: 'deckhand.session=s', url: url(sessionId) }));

    expect(first.close).toHaveBeenCalledWith(4409, expect.any(String));
    expect(second.close).not.toHaveBeenCalled();
    expect(d.registerBrowser).toHaveBeenCalledTimes(2);
  });
});
