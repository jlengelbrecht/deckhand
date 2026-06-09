import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { id, type SessionSummary } from '@deckhand/contracts';
import type { Principal } from '../../common/principal.js';
import { REQUIRED_SCOPES_KEY } from '../../common/scopes.decorator.js';
import { SessionsController } from './sessions.controller.js';
import type { SessionsService } from './sessions.service.js';

const operator: Principal = { kind: 'operator-session', operatorId: 'op_1', scopes: [], tokenId: null };

const summary: SessionSummary = {
  id: id.session.generate(),
  hostId: id.host.generate(),
  projectId: id.project.generate(),
  mode: 'normal',
  status: 'running',
  agentPid: 4242,
  startedAt: '2026-06-07T12:00:00.000Z',
  endedAt: null,
  blockedReason: null,
  createdAt: '2026-06-07T12:00:00.000Z',
  updatedAt: '2026-06-07T12:00:00.000Z',
};

const scopesOf = (method: keyof SessionsController): string[] =>
  Reflect.getMetadata(REQUIRED_SCOPES_KEY, SessionsController.prototype[method] as object) as string[];

describe('SessionsController', () => {
  it('spawns a session for the calling operator (201, sessions:write)', async () => {
    const svc = { spawn: vi.fn(() => Promise.resolve(summary)) } as unknown as SessionsService;
    const controller = new SessionsController(svc);
    const body = { hostId: summary.hostId, projectId: summary.projectId, mode: 'normal' as const };

    const result = await controller.spawn(body, operator);

    expect(svc.spawn).toHaveBeenCalledWith('op_1', body);
    expect(result).toBe(summary);
  });

  it('lists the operator sessions (sessions:read)', async () => {
    const svc = { list: vi.fn(() => Promise.resolve([summary])) } as unknown as SessionsService;
    const controller = new SessionsController(svc);

    const result = await controller.list(operator);

    expect(svc.list).toHaveBeenCalledWith('op_1');
    expect(result).toEqual([summary]);
    expect(scopesOf('list')).toEqual(['sessions:read']);
  });

  it('resolves one session (sessions:read)', async () => {
    const svc = { get: vi.fn(() => Promise.resolve(summary)) } as unknown as SessionsService;
    const controller = new SessionsController(svc);

    const result = await controller.get(summary.id, operator);

    expect(svc.get).toHaveBeenCalledWith('op_1', summary.id);
    expect(result).toBe(summary);
    expect(scopesOf('get')).toEqual(['sessions:read']);
  });

  it('terminates a session (204, sessions:write)', async () => {
    const terminate = vi.fn(() => Promise.resolve());
    const svc = { terminate } as unknown as SessionsService;
    const controller = new SessionsController(svc);

    await controller.terminate(summary.id, operator);

    expect(terminate).toHaveBeenCalledWith('op_1', summary.id);
    expect(scopesOf('terminate')).toEqual(['sessions:write']);
  });
});
