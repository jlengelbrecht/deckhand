import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { wsEnvelopeSchema } from '@deckhand/contracts';
import type { WebSocket } from 'ws';
import type { ApiTokenService, ValidatedToken } from '../auth/api-token.service.js';
import type { SessionService } from '../auth/session.service.js';
import { parseCookies, RealtimeGateway } from './realtime.gateway.js';

function fakeClient(): {
  client: WebSocket;
  sent: string[];
  closed: { code?: number; reason?: string } | null;
  handlers: Record<string, (raw: unknown) => void>;
} {
  const sent: string[] = [];
  const handlers: Record<string, (raw: unknown) => void> = {};
  let closed: { code?: number; reason?: string } | null = null;
  const client = {
    send: (data: string, cb?: () => void) => {
      sent.push(data);
      cb?.();
    },
    close: (code?: number, reason?: string) => {
      closed = { code, reason };
    },
    on: (event: string, cb: (raw: unknown) => void) => {
      handlers[event] = cb;
    },
  } as unknown as WebSocket;
  return {
    client,
    sent,
    get closed() {
      return closed;
    },
    handlers,
  };
}

const request = (headers: Record<string, string> = {}, url = '/api/v1/ws'): IncomingMessage =>
  ({ headers, url }) as unknown as IncomingMessage;

const sessions = (result: { operatorId: string } | null): SessionService =>
  ({ validate: vi.fn(() => Promise.resolve(result)) }) as unknown as SessionService;
const tokens = (result: ValidatedToken | null): ApiTokenService =>
  ({ validate: vi.fn(() => Promise.resolve(result)) }) as unknown as ApiTokenService;

describe('RealtimeGateway', () => {
  it('acks an operator session handshake (cookie)', async () => {
    const gw = new RealtimeGateway(sessions({ operatorId: 'op_1' }), tokens(null));
    const c = fakeClient();
    await gw.handleConnection(c.client, request({ cookie: 'deckhand.session=good' }));
    expect(c.closed).toBeNull();
    const frame = wsEnvelopeSchema.parse(JSON.parse(c.sent[0]!));
    expect(frame.type).toBe('connection.ack');
    expect(frame.data).toEqual({ principalKind: 'operator-session', scopes: [] });
  });

  it('acks a scoped-token handshake via the ?token= query param', async () => {
    const gw = new RealtimeGateway(
      sessions(null),
      tokens({ operatorId: 'op_1', scopes: ['identity:read'], tokenId: 'tok_1' }),
    );
    const c = fakeClient();
    await gw.handleConnection(c.client, request({}, '/api/v1/ws?token=dk_secret'));
    const frame = wsEnvelopeSchema.parse(JSON.parse(c.sent[0]!));
    expect(frame.type).toBe('connection.ack');
    expect(frame.data).toEqual({ principalKind: 'scoped-token', scopes: ['identity:read'] });
  });

  it('emits an RFC 9457 error frame and closes 4401 on an unauthenticated handshake', async () => {
    const gw = new RealtimeGateway(sessions(null), tokens(null));
    const c = fakeClient();
    await gw.handleConnection(c.client, request());
    const frame = wsEnvelopeSchema.parse(JSON.parse(c.sent[0]!));
    expect(frame.type).toBe('error');
    expect(frame.data).toMatchObject({ status: 401, title: 'Authentication required' });
    expect(c.closed).toEqual({ code: 4401, reason: 'unauthorized' });
  });

  it('answers a ping frame with a pong on an authenticated socket', async () => {
    const gw = new RealtimeGateway(sessions({ operatorId: 'op_1' }), tokens(null));
    const c = fakeClient();
    await gw.handleConnection(c.client, request({ cookie: 'deckhand.session=good' }));
    c.handlers.message?.(JSON.stringify({ type: 'ping' }));
    const pong = wsEnvelopeSchema.parse(JSON.parse(c.sent[1]!));
    expect(pong.type).toBe('pong');
  });
});

describe('parseCookies', () => {
  it('parses a Cookie header into a map', () => {
    expect(parseCookies('a=1; deckhand.session=xyz; b=2')).toMatchObject({
      a: '1',
      'deckhand.session': 'xyz',
      b: '2',
    });
  });
  it('returns empty for a missing header', () => {
    expect(parseCookies(undefined)).toEqual({});
  });
});
