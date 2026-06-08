import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { id, type SessionSummary } from '@deckhand/contracts';
import type { Principal } from '../../common/principal.js';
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
  createdAt: '2026-06-07T12:00:00.000Z',
  updatedAt: '2026-06-07T12:00:00.000Z',
};

describe('SessionsController', () => {
  it('spawns a session for the calling operator (201)', async () => {
    const svc = { spawn: vi.fn(() => Promise.resolve(summary)) } as unknown as SessionsService;
    const controller = new SessionsController(svc);
    const body = { hostId: summary.hostId, projectId: summary.projectId, mode: 'normal' as const };

    const result = await controller.spawn(body, operator);

    expect(svc.spawn).toHaveBeenCalledWith('op_1', body);
    expect(result).toBe(summary);
  });
});
