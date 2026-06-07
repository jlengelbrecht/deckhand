import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@deckhand/db';
import {
  id,
  type ProjectCreateRequest,
  type ProjectFramework,
  type ProjectSummary,
} from '@deckhand/contracts';
import { PrismaService } from '../../db/prisma.service.js';
import { AuditService } from '../../common/audit.service.js';
import { problem } from '../../common/problem.js';

interface ProjectRow {
  id: string;
  name: string;
  repoUrl: string;
  framework: string;
  createdAt: Date;
  updatedAt: Date;
  projectHosts: { hostId: string }[];
}

function toSummary(row: ProjectRow): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    repoUrl: row.repoUrl,
    framework: row.framework as ProjectFramework,
    hostIds: row.projectHosts.map((ph) => ph.hostId),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Project registry (FR-3; Story 1.6). A project binds to exactly one repo, a
 * declared Framework (BMad in v1), and one or more registered hosts. Binding to
 * an unknown host is refused with an RFC 9457 body and writes nothing (AC3 — no
 * silent drop). Multiple projects are tracked concurrently and each is
 * individually addressable (AC5).
 */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Bind a project to a repo, framework, and host(s). */
  async create(operatorId: string, input: ProjectCreateRequest): Promise<ProjectSummary> {
    const existing = await this.prisma.client.project.findFirst({
      where: { operatorId, name: input.name },
    });
    if (existing) {
      throw new ConflictException(
        problem(409, 'Conflict', 'A project with that name is already registered.'),
      );
    }
    // Every host must be registered to this operator — refuse the whole bind with
    // a reason if any is unknown, before writing anything (AC3).
    const known = await this.prisma.client.host.findMany({
      where: { id: { in: input.hostIds }, operatorId },
      select: { id: true },
    });
    const knownIds = new Set(known.map((h) => h.id));
    const unknown = input.hostIds.filter((h) => !knownIds.has(h));
    if (unknown.length > 0) {
      throw new BadRequestException(
        problem(400, 'Unknown host', `Project references a host that is not registered: ${unknown.join(', ')}.`),
      );
    }

    const projectId = id.project.generate();
    try {
      await this.prisma.client.$transaction(async (tx) => {
        await tx.project.create({
          data: {
            id: projectId,
            operatorId,
            name: input.name,
            repoUrl: input.repoUrl,
            framework: input.framework,
          },
        });
        await tx.projectHost.createMany({
          data: input.hostIds.map((hostId) => ({ id: randomUUID(), projectId, hostId })),
        });
      });
    } catch (err) {
      // The pre-checks above win the common case; the DB constraints are the
      // backstop for a TOCTOU race, and the whole transaction rolls back so
      // nothing is written (AC3 — never a silent partial drop):
      //   P2002 → a concurrent create took the same name → 409.
      //   P2003 → a host was deregistered between the membership check and the
      //           join insert → 400, mirroring the "unknown host" refusal.
      if (err instanceof Prisma.PrismaClientKnownRequestError) {
        if (err.code === 'P2002') {
          throw new ConflictException(
            problem(409, 'Conflict', 'A project with that name is already registered.'),
          );
        }
        if (err.code === 'P2003') {
          throw new BadRequestException(
            problem(400, 'Unknown host', 'Project references a host that is no longer registered.'),
          );
        }
      }
      throw err;
    }

    await this.audit.record({
      actor: operatorId,
      action: 'project.created',
      target: projectId,
      metadata: { name: input.name, framework: input.framework, hostCount: input.hostIds.length },
    });

    return this.get(operatorId, projectId);
  }

  /** List the operator's projects, newest first, each with its bound host ids. */
  async list(operatorId: string): Promise<ProjectSummary[]> {
    const rows = await this.prisma.client.project.findMany({
      where: { operatorId },
      orderBy: { createdAt: 'desc' },
      include: { projectHosts: true },
    });
    return rows.map(toSummary);
  }

  /** Resolve a single project, or refuse with 404 (AC3, AC5). */
  async get(operatorId: string, projectId: string): Promise<ProjectSummary> {
    const row = await this.prisma.client.project.findFirst({
      where: { id: projectId, operatorId },
      include: { projectHosts: true },
    });
    if (!row) {
      throw new NotFoundException(problem(404, 'Not Found', 'No such project.'));
    }
    return toSummary(row);
  }

  /** Delete a project (cascade removes its host bindings). 404 if unknown. */
  async remove(operatorId: string, projectId: string): Promise<void> {
    const row = await this.prisma.client.project.findFirst({ where: { id: projectId, operatorId } });
    if (!row) {
      throw new NotFoundException(problem(404, 'Not Found', 'No such project.'));
    }
    await this.prisma.client.project.delete({ where: { id: projectId } });
    await this.audit.record({ actor: operatorId, action: 'project.deleted', target: projectId });
  }
}
