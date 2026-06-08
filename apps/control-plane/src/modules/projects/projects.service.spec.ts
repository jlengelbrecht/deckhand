import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@deckhand/db';
import { describe, expect, it } from 'vitest';
import type { AuditService } from '../../common/audit.service.js';
import type { PrismaService } from '../../db/prisma.service.js';
import { ProjectsService } from './projects.service.js';

interface ProjectRow {
  id: string;
  operatorId: string;
  name: string;
  repoUrl: string;
  framework: string;
  createdAt: Date;
  updatedAt: Date;
}
interface JoinRow {
  id: string;
  projectId: string;
  hostId: string;
}

/** In-memory stand-in for the host/project/projectHost delegates + $transaction. */
function fakePrisma(hostIds: string[] = []): {
  service: PrismaService;
  projects: ProjectRow[];
  joins: JoinRow[];
} {
  const projects: ProjectRow[] = [];
  const joins: JoinRow[] = [];
  let clock = 0;

  const withHosts = (p: ProjectRow) => ({
    ...p,
    projectHosts: joins.filter((j) => j.projectId === p.id).map((j) => ({ hostId: j.hostId })),
  });

  const project = {
    findFirst: ({
      where,
    }: {
      where: { id?: string; operatorId?: string; name?: string };
      include?: unknown;
    }) => {
      const found = projects.find(
        (p) =>
          (where.id === undefined || p.id === where.id) &&
          (where.operatorId === undefined || p.operatorId === where.operatorId) &&
          (where.name === undefined || p.name === where.name),
      );
      return Promise.resolve(found ? withHosts(found) : null);
    },
    findMany: ({
      where,
      orderBy,
    }: {
      where: { operatorId: string };
      orderBy?: { createdAt: 'asc' | 'desc' };
      include?: unknown;
    }) => {
      const list = projects.filter((p) => p.operatorId === where.operatorId);
      if (orderBy?.createdAt === 'desc') {
        list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }
      return Promise.resolve(list.map(withHosts));
    },
    create: ({ data }: { data: Omit<ProjectRow, 'createdAt' | 'updatedAt'> }) => {
      clock += 1;
      const now = new Date(clock * 1000);
      const row: ProjectRow = { createdAt: now, updatedAt: now, ...data };
      projects.push(row);
      return Promise.resolve(row);
    },
    delete: ({ where }: { where: { id: string } }) => {
      const i = projects.findIndex((p) => p.id === where.id);
      const [removed] = projects.splice(i, 1);
      // cascade: drop bindings
      for (let j = joins.length - 1; j >= 0; j -= 1) {
        if (joins[j]!.projectId === where.id) joins.splice(j, 1);
      }
      return Promise.resolve(removed);
    },
  };
  const host = {
    findMany: ({ where }: { where: { id: { in: string[] }; operatorId: string } }) =>
      Promise.resolve(
        where.id.in.filter((hid) => hostIds.includes(hid)).map((hid) => ({ id: hid })),
      ),
  };
  const projectHost = {
    createMany: ({ data }: { data: JoinRow[] }) => {
      joins.push(...data);
      return Promise.resolve({ count: data.length });
    },
  };
  const client = {
    project,
    host,
    projectHost,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(client),
  };
  return { service: { client } as unknown as PrismaService, projects, joins };
}

function fakeAudit(): { service: AuditService; events: { action: string }[] } {
  const events: { action: string }[] = [];
  const service = {
    record: (e: { action: string }) => {
      events.push(e);
      return Promise.resolve();
    },
  } as unknown as AuditService;
  return { service, events };
}

const OP = 'op_01JABCDEFGHJKMNPQRSTVWXYZ0';
const H1 = 'host_01JABCDEFGHJKMNPQRSTVWXY1';
const H2 = 'host_01JABCDEFGHJKMNPQRSTVWXY2';
const base = { repoUrl: 'https://github.com/u/repo.git', framework: 'bmad' as const };

describe('ProjectsService (Story 1.6)', () => {
  it('binds a project to registered host(s) and audits the creation', async () => {
    const { service: prisma, projects, joins } = fakePrisma([H1, H2]);
    const { service: audit, events } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);

    const created = await svc.create(OP, { name: 'app', ...base, hostIds: [H1, H2] });

    expect(created.id).toMatch(/^prj_/);
    expect(created.hostIds.sort()).toEqual([H1, H2].sort());
    expect(projects).toHaveLength(1);
    expect(joins).toHaveLength(2);
    expect(events.at(-1)?.action).toBe('project.created');
  });

  it('refuses binding to an unknown host (400) and writes nothing (no silent drop)', async () => {
    const { service: prisma, projects, joins } = fakePrisma([H1]);
    const { service: audit } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);

    await expect(
      svc.create(OP, { name: 'app', ...base, hostIds: [H1, 'host_ghost'] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(projects).toHaveLength(0); // rolled back / never written
    expect(joins).toHaveLength(0);
  });

  it('refuses a duplicate project name (409)', async () => {
    const { service: prisma } = fakePrisma([H1]);
    const { service: audit } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);
    await svc.create(OP, { name: 'app', ...base, hostIds: [H1] });

    await expect(svc.create(OP, { name: 'app', ...base, hostIds: [H1] })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('tracks multiple projects concurrently, each individually addressable (AC5)', async () => {
    const { service: prisma } = fakePrisma([H1]);
    const { service: audit } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);
    const a = await svc.create(OP, { name: 'a', ...base, hostIds: [H1] });
    const b = await svc.create(OP, { name: 'b', ...base, hostIds: [H1] });

    expect((await svc.list(OP)).map((p) => p.id)).toEqual([b.id, a.id]);
    expect((await svc.get(OP, a.id)).name).toBe('a');
    expect((await svc.get(OP, b.id)).name).toBe('b');
  });

  it('refuses get on an unknown project (404)', async () => {
    const { service: prisma } = fakePrisma([H1]);
    const { service: audit } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);
    await expect(svc.get(OP, 'prj_missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('removes a project and cascades its host bindings', async () => {
    const { service: prisma, projects, joins } = fakePrisma([H1]);
    const { service: audit, events } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);
    const p = await svc.create(OP, { name: 'a', ...base, hostIds: [H1] });

    await svc.remove(OP, p.id);
    expect(projects).toHaveLength(0);
    expect(joins).toHaveLength(0);
    expect(events.at(-1)?.action).toBe('project.deleted');
  });

  // The pre-checks pass (name free, all hostIds known) but the transaction fails
  // on a DB constraint — a TOCTOU race. The whole txn rolls back (nothing written)
  // and the error is mapped to a clean refusal, never a raw 500 (AC3).
  function failingTxnPrisma(error: unknown): PrismaService {
    return {
      client: {
        project: { findFirst: () => Promise.resolve(null) },
        host: {
          findMany: ({ where }: { where: { id: { in: string[] } } }) =>
            Promise.resolve(where.id.in.map((hid) => ({ id: hid }))),
        },
        $transaction: () => Promise.reject(error),
      },
    } as unknown as PrismaService;
  }

  it('maps a concurrent duplicate-name constraint violation to 409, not 500 (P2002 backstop)', async () => {
    const prisma = failingTxnPrisma(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    const { service: audit } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);

    await expect(svc.create(OP, { name: 'app', ...base, hostIds: [H1] })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('maps a host removed mid-write (FK) to 400 unknown host, not 500 (P2003 backstop)', async () => {
    const prisma = failingTxnPrisma(
      new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
        code: 'P2003',
        clientVersion: 'test',
      }),
    );
    const { service: audit } = fakeAudit();
    const svc = new ProjectsService(prisma, audit);

    await expect(svc.create(OP, { name: 'app', ...base, hostIds: [H1] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
