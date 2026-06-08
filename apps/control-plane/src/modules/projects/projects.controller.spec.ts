import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '@deckhand/contracts';
import type { Principal } from '../../common/principal.js';
import { ProjectsController } from './projects.controller.js';
import type { ProjectsService } from './projects.service.js';

const operator: Principal = { kind: 'operator-session', operatorId: 'op_1', scopes: [], tokenId: null };

const project: ProjectSummary = {
  id: 'prj_1',
  name: 'app',
  repoUrl: 'https://github.com/u/repo.git',
  framework: 'bmad',
  hostIds: ['host_1'],
  createdAt: '2026-06-07T12:00:00Z',
  updatedAt: '2026-06-07T12:00:00Z',
};

const body = { name: 'app', repoUrl: 'https://github.com/u/repo.git', framework: 'bmad' as const, hostIds: ['host_1'] };

describe('ProjectsController', () => {
  it('binds a project for the calling operator', async () => {
    const svc = { create: vi.fn(() => Promise.resolve(project)) } as unknown as ProjectsService;
    const controller = new ProjectsController(svc);
    const result = await controller.create(body, operator);
    expect(svc.create).toHaveBeenCalledWith('op_1', body);
    expect(result.hostIds).toEqual(['host_1']);
  });

  it('lists the operator projects', async () => {
    const svc = { list: vi.fn(() => Promise.resolve([project])) } as unknown as ProjectsService;
    const controller = new ProjectsController(svc);
    expect(await controller.list(operator)).toEqual([project]);
    expect(svc.list).toHaveBeenCalledWith('op_1');
  });

  it('gets a project by id (individually addressable, AC5)', async () => {
    const svc = { get: vi.fn(() => Promise.resolve(project)) } as unknown as ProjectsService;
    const controller = new ProjectsController(svc);
    expect(await controller.get('prj_1', operator)).toBe(project);
    expect(svc.get).toHaveBeenCalledWith('op_1', 'prj_1');
  });

  it('removes a project (204)', async () => {
    const svc = { remove: vi.fn(() => Promise.resolve()) } as unknown as ProjectsService;
    const controller = new ProjectsController(svc);
    await expect(controller.remove('prj_1', operator)).resolves.toBeUndefined();
    expect(svc.remove).toHaveBeenCalledWith('op_1', 'prj_1');
  });
});
