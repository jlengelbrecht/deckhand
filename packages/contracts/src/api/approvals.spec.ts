import { describe, expect, it } from 'vitest';
import { id } from '../ids.js';
import {
  resolveApprovalRequestSchema,
  sessionApprovalSummarySchema,
} from './index.js';

describe('hook-gate approval DTOs (Story 2.5)', () => {
  describe('resolveApprovalRequest', () => {
    it('accepts the three meaningful decision × scope combinations', () => {
      for (const combo of [
        { decision: 'approve', scope: 'once' },
        { decision: 'approve', scope: 'always' },
        { decision: 'deny', scope: 'once' },
      ] as const) {
        expect(resolveApprovalRequestSchema.parse(combo)).toEqual(combo);
      }
    });

    it('rejects the contradictory deny + scope:always', () => {
      const result = resolveApprovalRequestSchema.safeParse({ decision: 'deny', scope: 'always' });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues[0]?.path).toEqual(['scope']);
    });

    it('rejects an unknown decision or scope', () => {
      expect(resolveApprovalRequestSchema.safeParse({ decision: 'maybe', scope: 'once' }).success).toBe(false);
      expect(resolveApprovalRequestSchema.safeParse({ decision: 'approve', scope: 'forever' }).success).toBe(false);
      expect(resolveApprovalRequestSchema.safeParse({ decision: 'approve' }).success).toBe(false);
    });
  });

  describe('sessionApprovalSummary', () => {
    const base = {
      id: id.approval.generate(),
      sessionId: id.session.generate(),
      toolName: 'Bash',
      toolSummary: 'Bash: `npm test`',
      requestedAt: '2026-06-08T12:00:00.000Z',
    };

    it('accepts a pending approval with null scope/reason/resolvedAt', () => {
      const parsed = sessionApprovalSummarySchema.parse({
        ...base,
        status: 'pending',
        scope: null,
        reason: null,
        resolvedAt: null,
      });
      expect(parsed.status).toBe('pending');
      expect(parsed.resolvedAt).toBeNull();
    });

    it('accepts a resolved approval carrying scope + resolvedAt', () => {
      const parsed = sessionApprovalSummarySchema.parse({
        ...base,
        status: 'approved',
        scope: 'always',
        reason: null,
        resolvedAt: '2026-06-08T12:01:00.000Z',
      });
      expect(parsed.scope).toBe('always');
    });

    it('bounds the agent-supplied strings (no unbounded toolSummary)', () => {
      expect(
        sessionApprovalSummarySchema.safeParse({
          ...base,
          toolSummary: 'x'.repeat(8_193), // over APPROVAL_TOOL_SUMMARY_MAX
          status: 'pending',
          scope: null,
          reason: null,
          resolvedAt: null,
        }).success,
      ).toBe(false);
    });

    it('rejects a wrong-domain id and an unknown status', () => {
      expect(
        sessionApprovalSummarySchema.safeParse({
          ...base,
          id: id.session.generate(),
          status: 'pending',
          scope: null,
          reason: null,
          resolvedAt: null,
        }).success,
      ).toBe(false);
      expect(
        sessionApprovalSummarySchema.safeParse({
          ...base,
          status: 'zombie',
          scope: null,
          reason: null,
          resolvedAt: null,
        }).success,
      ).toBe(false);
    });
  });
});
