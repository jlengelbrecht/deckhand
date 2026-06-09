import { describe, expect, it } from 'vitest';
import {
  API_SCOPES,
  hostCreateRequestSchema,
  hostReachabilitySchema,
  hostSummarySchema,
  projectCreateRequestSchema,
  projectFrameworkSchema,
  projectSummarySchema,
} from './index.js';

describe('registry DTOs (Story 1.6)', () => {
  it('adds host/project scopes to the vocabulary (plus the agent + session scopes)', () => {
    expect([...API_SCOPES].sort()).toEqual([
      'agents:connect',
      'hosts:read',
      'hosts:write',
      'identity:read',
      'projects:read',
      'projects:write',
      'sessions:approve',
      'sessions:attach',
      'sessions:read',
      'sessions:write',
      'tokens:read',
    ]);
  });

  describe('hostCreateRequest', () => {
    it('accepts a trimmed name + address', () => {
      const parsed = hostCreateRequestSchema.parse({ name: '  dev-vm-1  ', address: ' 10.0.0.5 ' });
      expect(parsed.name).toBe('dev-vm-1');
      expect(parsed.address).toBe('10.0.0.5');
    });

    it('rejects an empty name', () => {
      expect(() => hostCreateRequestSchema.parse({ name: '', address: '10.0.0.5' })).toThrow();
    });

    it('rejects an over-long address', () => {
      expect(() =>
        hostCreateRequestSchema.parse({ name: 'x', address: 'a'.repeat(256) }),
      ).toThrow();
    });

    it('rejects a missing address', () => {
      expect(() => hostCreateRequestSchema.parse({ name: 'x' })).toThrow();
    });
  });

  it('host reachability is a closed vocabulary', () => {
    expect(hostReachabilitySchema.parse('unknown')).toBe('unknown');
    expect(hostReachabilitySchema.parse('reachable')).toBe('reachable');
    expect(hostReachabilitySchema.parse('unreachable')).toBe('unreachable');
    expect(() => hostReachabilitySchema.parse('online')).toThrow();
  });

  it('hostSummary allows null agentId/lastSeenAt/remoteDesktopType and has no secret field', () => {
    const parsed = hostSummarySchema.parse({
      id: 'host_01JABCDEFGHJKMNPQRSTVWXYZ0',
      name: 'dev-vm-1',
      address: '10.0.0.5',
      reachability: 'unknown',
      agentId: null,
      lastSeenAt: null,
      remoteDesktopType: null,
      createdAt: '2026-06-07T12:00:00Z',
      updatedAt: '2026-06-07T12:00:00Z',
    });
    expect(parsed.agentId).toBeNull();
    expect(parsed.lastSeenAt).toBeNull();
    expect(parsed.remoteDesktopType).toBeNull();
  });

  it('hostSummary carries a remote-desktop capability when configured (Story 2.6)', () => {
    const parsed = hostSummarySchema.parse({
      id: 'host_01JABCDEFGHJKMNPQRSTVWXYZ0',
      name: 'dev-vm-1',
      address: '10.0.0.5',
      reachability: 'reachable',
      agentId: 'agt_01JABCDEFGHJKMNPQRSTVWXYZ0',
      lastSeenAt: '2026-06-07T12:00:00Z',
      remoteDesktopType: 'vnc',
      createdAt: '2026-06-07T12:00:00Z',
      updatedAt: '2026-06-07T12:00:00Z',
    });
    expect(parsed.remoteDesktopType).toBe('vnc');
    // Closed vocabulary — only vnc|rdp (RDP is config-reserved in v1).
    expect(
      hostSummarySchema.safeParse({
        id: 'host_01JABCDEFGHJKMNPQRSTVWXYZ0',
        name: 'x',
        address: 'x',
        reachability: 'reachable',
        agentId: null,
        lastSeenAt: null,
        remoteDesktopType: 'spice',
        createdAt: '2026-06-07T12:00:00Z',
        updatedAt: '2026-06-07T12:00:00Z',
      }).success,
    ).toBe(false);
  });

  describe('projectCreateRequest', () => {
    it('accepts a project bound to one or more hosts', () => {
      const parsed = projectCreateRequestSchema.parse({
        name: '  glycemicgpt  ',
        repoUrl: ' https://github.com/u/repo.git ',
        framework: 'bmad',
        hostIds: ['host_01JABCDEFGHJKMNPQRSTVWXYZ0'],
      });
      expect(parsed.name).toBe('glycemicgpt');
      expect(parsed.repoUrl).toBe('https://github.com/u/repo.git');
      expect(parsed.hostIds).toHaveLength(1);
    });

    it('rejects an empty hostIds set', () => {
      expect(() =>
        projectCreateRequestSchema.parse({
          name: 'x',
          repoUrl: 'https://github.com/u/repo',
          framework: 'bmad',
          hostIds: [],
        }),
      ).toThrow();
    });

    it('rejects duplicate hostIds', () => {
      expect(() =>
        projectCreateRequestSchema.parse({
          name: 'x',
          repoUrl: 'https://github.com/u/repo',
          framework: 'bmad',
          hostIds: ['host_01JABCDEFGHJKMNPQRSTVWXYZ0', 'host_01JABCDEFGHJKMNPQRSTVWXYZ0'],
        }),
      ).toThrow();
    });

    it('rejects an unknown framework', () => {
      expect(() =>
        projectCreateRequestSchema.parse({
          name: 'x',
          repoUrl: 'https://github.com/u/repo',
          framework: 'speckit',
          hostIds: ['host_01JABCDEFGHJKMNPQRSTVWXYZ0'],
        }),
      ).toThrow();
    });

    it('rejects a missing repoUrl', () => {
      expect(() =>
        projectCreateRequestSchema.parse({
          name: 'x',
          framework: 'bmad',
          hostIds: ['host_01JABCDEFGHJKMNPQRSTVWXYZ0'],
        }),
      ).toThrow();
    });
  });

  it('project framework is bmad-only in v1', () => {
    expect(projectFrameworkSchema.parse('bmad')).toBe('bmad');
    expect(() => projectFrameworkSchema.parse('gsd')).toThrow();
  });

  it('projectSummary carries its bound host ids', () => {
    const parsed = projectSummarySchema.parse({
      id: 'prj_01JABCDEFGHJKMNPQRSTVWXYZ0',
      name: 'glycemicgpt',
      repoUrl: 'https://github.com/u/repo.git',
      framework: 'bmad',
      hostIds: ['host_01JABCDEFGHJKMNPQRSTVWXYZ0'],
      createdAt: '2026-06-07T12:00:00Z',
      updatedAt: '2026-06-07T12:00:00Z',
    });
    expect(parsed.hostIds).toHaveLength(1);
  });
});
