import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { HostSummary } from '@deckhand/contracts';
import type { Principal } from '../../common/principal.js';
import { HostsController } from './hosts.controller.js';
import type { HostsService } from './hosts.service.js';

const operator: Principal = { kind: 'operator-session', operatorId: 'op_1', scopes: [], tokenId: null };

const host: HostSummary = {
  id: 'host_1',
  name: 'dev-vm-1',
  address: '10.0.0.5',
  reachability: 'unknown',
  agentId: null,
  lastSeenAt: null,
  remoteDesktopType: null,
  createdAt: '2026-06-07T12:00:00Z',
  updatedAt: '2026-06-07T12:00:00Z',
};

describe('HostsController', () => {
  it('registers a host for the calling operator', async () => {
    const svc = { create: vi.fn(() => Promise.resolve(host)) } as unknown as HostsService;
    const controller = new HostsController(svc);
    const result = await controller.create({ name: 'dev-vm-1', address: '10.0.0.5' }, operator);
    expect(svc.create).toHaveBeenCalledWith('op_1', { name: 'dev-vm-1', address: '10.0.0.5' });
    expect(result.id).toBe('host_1');
  });

  it('lists the operator hosts', async () => {
    const svc = { list: vi.fn(() => Promise.resolve([host])) } as unknown as HostsService;
    const controller = new HostsController(svc);
    expect(await controller.list(operator)).toEqual([host]);
    expect(svc.list).toHaveBeenCalledWith('op_1');
  });

  it('gets a host by id', async () => {
    const svc = { get: vi.fn(() => Promise.resolve(host)) } as unknown as HostsService;
    const controller = new HostsController(svc);
    expect(await controller.get('host_1', operator)).toBe(host);
    expect(svc.get).toHaveBeenCalledWith('op_1', 'host_1');
  });

  it('removes a host (204)', async () => {
    const svc = { remove: vi.fn(() => Promise.resolve()) } as unknown as HostsService;
    const controller = new HostsController(svc);
    await expect(controller.remove('host_1', operator)).resolves.toBeUndefined();
    expect(svc.remove).toHaveBeenCalledWith('op_1', 'host_1');
  });
});
