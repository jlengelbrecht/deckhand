import { describe, expect, it } from 'vitest';
import { API_SCOPES, apiScopeSchema } from '../api/index.js';
import { mcpOpenTerminalStream } from '../mcp/index.js';
import { terminalClientControlSchema, terminalServerControlSchema } from './index.js';

describe('terminal control frames (Story 2.4)', () => {
  describe('sessions:attach scope', () => {
    it('adds sessions:attach to the vocabulary', () => {
      expect(API_SCOPES).toContain('sessions:attach');
      expect(apiScopeSchema.parse('sessions:attach')).toBe('sessions:attach');
    });
  });

  describe('terminalClientControlSchema (resize)', () => {
    it('accepts a valid resize', () => {
      expect(terminalClientControlSchema.parse({ type: 'resize', cols: 120, rows: 40 })).toEqual({
        type: 'resize',
        cols: 120,
        rows: 40,
      });
    });

    it('rejects non-positive / non-integer dimensions', () => {
      expect(() => terminalClientControlSchema.parse({ type: 'resize', cols: 0, rows: 40 })).toThrow();
      expect(() => terminalClientControlSchema.parse({ type: 'resize', cols: 80, rows: -1 })).toThrow();
      expect(() =>
        terminalClientControlSchema.parse({ type: 'resize', cols: 80.5, rows: 40 }),
      ).toThrow();
    });

    it('rejects over-cap dimensions', () => {
      expect(() =>
        terminalClientControlSchema.parse({ type: 'resize', cols: 99999, rows: 40 }),
      ).toThrow();
    });

    it('rejects an unknown type', () => {
      expect(() => terminalClientControlSchema.parse({ type: 'write', cols: 80, rows: 40 })).toThrow();
    });
  });

  describe('terminalServerControlSchema (attached/exit)', () => {
    it('accepts attached with reattached flag', () => {
      expect(terminalServerControlSchema.parse({ type: 'attached', reattached: true })).toEqual({
        type: 'attached',
        reattached: true,
      });
      expect(terminalServerControlSchema.parse({ type: 'attached', reattached: false })).toEqual({
        type: 'attached',
        reattached: false,
      });
    });

    it('accepts exit with a nullable exit code', () => {
      expect(terminalServerControlSchema.parse({ type: 'exit', exitCode: 0 })).toEqual({
        type: 'exit',
        exitCode: 0,
      });
      expect(terminalServerControlSchema.parse({ type: 'exit', exitCode: null })).toEqual({
        type: 'exit',
        exitCode: null,
      });
    });

    it('rejects an unknown type and a missing discriminant field', () => {
      expect(() => terminalServerControlSchema.parse({ type: 'boom' })).toThrow();
      expect(() => terminalServerControlSchema.parse({ type: 'attached' })).toThrow();
      expect(() => terminalServerControlSchema.parse({ type: 'exit' })).toThrow();
    });
  });

  describe('mcpOpenTerminalStream contract (unchanged signature regression guard)', () => {
    it('keeps args { sessionId } and result { streamId }', () => {
      expect(mcpOpenTerminalStream.name).toBe('openTerminalStream');
      const args = mcpOpenTerminalStream.args.parse({ sessionId: 'ses_01JABCDEFGHJKMNPQRSTVWXYZ0' });
      expect(args.sessionId).toBe('ses_01JABCDEFGHJKMNPQRSTVWXYZ0');
      const result = mcpOpenTerminalStream.result.parse({ streamId: 'term_abc' });
      expect(result.streamId).toBe('term_abc');
    });
  });
});
