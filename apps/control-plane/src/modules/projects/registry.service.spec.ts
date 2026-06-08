import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { HostSummary, ProjectSummary } from '@deckhand/contracts';
import type { HostsService } from '../hosts/hosts.service.js';
import type { ProjectsService } from './projects.service.js';
import { RegistryService } from './registry.service.js';

const OP = 'op_01JABCDEFGHJKMNPQRSTVWXYZ0';
const host = { id: 'host_1' } as HostSummary;
const project = { id: 'prj_1' } as ProjectSummary;

/**
 * `boundHostIds` is the set of hosts the resolved project is bound to (the
 * `ProjectHost` join). Defaults to the host under test so the happy path
 * resolves; override to an empty/other set to exercise the unbound-pair refusal.
 */
function svc(opts: {
  hostKnown: boolean;
  projectKnown: boolean;
  boundHostIds?: string[];
}): RegistryService {
  const hosts = {
    get: (_op: string, hostId: string) =>
      opts.hostKnown
        ? Promise.resolve({ ...host, id: hostId })
        : Promise.reject(new NotFoundException('No such host.')),
  } as unknown as HostsService;
  const projects = {
    get: (_op: string, projectId: string) =>
      opts.projectKnown
        ? Promise.resolve({ ...project, id: projectId, hostIds: opts.boundHostIds ?? ['host_1'] })
        : Promise.reject(new NotFoundException('No such project.')),
  } as unknown as ProjectsService;
  return new RegistryService(hosts, projects);
}

describe('RegistryService.resolve (Story 1.6, AC3 seam)', () => {
  it('resolves a host + project that are bound to each other', async () => {
    const resolved = await svc({ hostKnown: true, projectKnown: true, boundHostIds: ['host_1'] }).resolve(
      OP,
      'host_1',
      'prj_1',
    );
    expect(resolved.host.id).toBe('host_1');
    expect(resolved.project.id).toBe('prj_1');
  });

  it('refuses an unknown host', async () => {
    await expect(
      svc({ hostKnown: false, projectKnown: true }).resolve(OP, 'host_x', 'prj_1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses an unknown project', async () => {
    await expect(
      svc({ hostKnown: true, projectKnown: false }).resolve(OP, 'host_1', 'prj_x'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a valid host + valid project that are NOT bound to each other', async () => {
    await expect(
      svc({ hostKnown: true, projectKnown: true, boundHostIds: ['host_other'] }).resolve(
        OP,
        'host_1',
        'prj_1',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
