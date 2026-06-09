import { describe, expect, it } from 'vitest';
import { id } from '../ids.js';
import {
  sessionModeSchema,
  sessionSpawnRequestSchema,
  sessionStatusSchema,
  sessionSummarySchema,
} from './index.js';

describe('session DTOs (Story 2.2)', () => {
  it('mode is a closed normal|unattended vocabulary', () => {
    expect(sessionModeSchema.parse('normal')).toBe('normal');
    expect(sessionModeSchema.parse('unattended')).toBe('unattended');
    expect(() => sessionModeSchema.parse('interactive')).toThrow();
  });

  it('status surface for 2.3 is the full lifecycle', () => {
    for (const s of ['spawning', 'running', 'blocked', 'terminated', 'exited', 'failed'] as const) {
      expect(sessionStatusSchema.parse(s)).toBe(s);
    }
    expect(() => sessionStatusSchema.parse('zombie')).toThrow();
  });

  describe('sessionSpawnRequest', () => {
    it('accepts a host_ + prj_ + mode triple', () => {
      const parsed = sessionSpawnRequestSchema.parse({
        hostId: id.host.generate(),
        projectId: id.project.generate(),
        mode: 'unattended',
      });
      expect(parsed.mode).toBe('unattended');
    });

    it('rejects a non-host_ hostId', () => {
      expect(
        sessionSpawnRequestSchema.safeParse({
          hostId: id.session.generate(),
          projectId: id.project.generate(),
          mode: 'normal',
        }).success,
      ).toBe(false);
    });

    it('rejects a non-prj_ projectId', () => {
      expect(
        sessionSpawnRequestSchema.safeParse({
          hostId: id.host.generate(),
          projectId: id.host.generate(),
          mode: 'normal',
        }).success,
      ).toBe(false);
    });

    it('rejects a bad mode', () => {
      expect(
        sessionSpawnRequestSchema.safeParse({
          hostId: id.host.generate(),
          projectId: id.project.generate(),
          mode: 'yolo',
        }).success,
      ).toBe(false);
    });
  });

  describe('sessionSummary', () => {
    const base = {
      id: id.session.generate(),
      hostId: id.host.generate(),
      projectId: id.project.generate(),
      mode: 'normal' as const,
      status: 'running' as const,
      agentPid: 4242,
      startedAt: '2026-06-07T12:00:00.000Z',
      endedAt: null,
      blockedReason: null,
      createdAt: '2026-06-07T12:00:00.000Z',
      updatedAt: '2026-06-07T12:00:00.000Z',
    };

    it('accepts a running session with a pid + startedAt + null terminal fields', () => {
      expect(sessionSummarySchema.parse(base)).toEqual(base);
    });

    it('allows null agentPid/startedAt while spawning', () => {
      const spawning = { ...base, status: 'spawning' as const, agentPid: null, startedAt: null };
      expect(sessionSummarySchema.parse(spawning)).toEqual(spawning);
    });

    it('accepts a terminated session with an endedAt (Story 2.3)', () => {
      const terminated = {
        ...base,
        status: 'terminated' as const,
        endedAt: '2026-06-08T12:00:00.000Z',
      };
      expect(sessionSummarySchema.parse(terminated)).toEqual(terminated);
    });

    it('accepts a blocked session carrying its inline prompt (AC5)', () => {
      const blocked = {
        ...base,
        status: 'blocked' as const,
        blockedReason: 'Approve `rm -rf build/`?',
      };
      expect(sessionSummarySchema.parse(blocked)).toEqual(blocked);
    });

    it('rejects a non-ses_ id, a negative pid, and a bad endedAt', () => {
      expect(sessionSummarySchema.safeParse({ ...base, id: id.host.generate() }).success).toBe(false);
      expect(sessionSummarySchema.safeParse({ ...base, agentPid: -3 }).success).toBe(false);
      expect(sessionSummarySchema.safeParse({ ...base, endedAt: 'nope' }).success).toBe(false);
    });

    it('has no secret/token field', () => {
      expect(Object.keys(sessionSummarySchema.shape)).not.toContain('token');
    });
  });
});
