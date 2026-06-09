import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { id } from '@deckhand/contracts';
import { REQUIRED_SCOPES_KEY } from '../../common/scopes.decorator.js';
import { CoPilotController } from './co-pilot.controller.js';

const principal = { kind: 'operator-session' as const, operatorId: id.operator.generate(), scopes: [], tokenId: null };

describe('CoPilotController (Story 2.5)', () => {
  const sessionId = id.session.generate();
  const approvalId = id.approval.generate();

  const makeController = () => {
    const approvals = {
      listApprovals: vi.fn(() => Promise.resolve([])),
      resolve: vi.fn(() => Promise.resolve({ id: approvalId, status: 'approved' } as never)),
    };
    return { controller: new CoPilotController(approvals as never), approvals };
  };

  it('list passes a valid status filter through and ignores an invalid one', async () => {
    const { controller, approvals } = makeController();
    await controller.list(sessionId, 'pending', principal);
    expect(approvals.listApprovals).toHaveBeenCalledWith(principal.operatorId, sessionId, 'pending');

    await controller.list(sessionId, 'garbage', principal);
    expect(approvals.listApprovals).toHaveBeenLastCalledWith(principal.operatorId, sessionId, undefined);
  });

  it('resolve routes the decision + scope to the service', async () => {
    const { controller, approvals } = makeController();
    await controller.resolve(sessionId, approvalId, { decision: 'approve', scope: 'always' }, principal);
    expect(approvals.resolve).toHaveBeenCalledWith(principal.operatorId, sessionId, approvalId, 'approve', 'always');
  });

  it('guards: list needs sessions:read, resolve needs sessions:approve', () => {
    expect(Reflect.getMetadata(REQUIRED_SCOPES_KEY, CoPilotController.prototype.list)).toEqual(['sessions:read']);
    expect(Reflect.getMetadata(REQUIRED_SCOPES_KEY, CoPilotController.prototype.resolve)).toEqual([
      'sessions:approve',
    ]);
  });
});
