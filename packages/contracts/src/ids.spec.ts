import { describe, expect, it } from 'vitest';
import {
  ID_PREFIXES,
  agentIdSchema,
  allowRuleIdSchema,
  approvalIdSchema,
  hostIdSchema,
  id,
  projectIdSchema,
  sessionIdSchema,
  tokenIdSchema,
} from './ids.js';

describe('prefixed-ULID id helpers', () => {
  const domains = Object.keys(ID_PREFIXES) as Array<keyof typeof ID_PREFIXES>;

  it('exposes a factory for every required domain', () => {
    expect(domains.sort()).toEqual([
      'agent',
      'allowRule',
      'approval',
      'card',
      'decision',
      'host',
      'operator',
      'project',
      'session',
      'token',
    ]);
  });

  for (const domain of domains) {
    const prefix = ID_PREFIXES[domain];
    const factory = id[domain];

    describe(`${domain} (${prefix}_)`, () => {
      it('generates a value with the correct prefix and 26-char ULID body', () => {
        const value = factory.generate();
        expect(value.startsWith(`${prefix}_`)).toBe(true);
        expect(value.length).toBe(prefix.length + 1 + 26);
      });

      it('recognises its own ids and rejects others', () => {
        const value = factory.generate();
        expect(factory.is(value)).toBe(true);
        expect(factory.is('not-an-id')).toBe(false);
        expect(factory.is(123)).toBe(false);
        expect(factory.is(`${prefix}_short`)).toBe(false);
      });

      it('parse() returns the id and throws on malformed input', () => {
        const value = factory.generate();
        expect(factory.parse(value)).toBe(value);
        expect(() => factory.parse('bad')).toThrow();
      });
    });
  }

  it('does not cross-recognise ids across domains', () => {
    const session = id.session.generate();
    expect(id.host.is(session)).toBe(false);
    expect(id.project.is(session)).toBe(false);
  });

  it('mints operator ids with the op_ prefix (FR-2 single operator)', () => {
    const operator = id.operator.generate();
    expect(operator.startsWith('op_')).toBe(true);
    expect(id.operator.is(operator)).toBe(true);
    expect(id.session.is(operator)).toBe(false);
  });

  it('mints scoped-token ids with the tok_ prefix (FR-9/FR-10 Secure API)', () => {
    const token = id.token.generate();
    expect(token.startsWith('tok_')).toBe(true);
    expect(id.token.is(token)).toBe(true);
    expect(id.operator.is(token)).toBe(false);
    expect(id.token.is(id.session.generate())).toBe(false);
  });

  it('mints agent ids with the agt_ prefix (FR-4 Per-Host Agent)', () => {
    const agent = id.agent.generate();
    expect(agent.startsWith('agt_')).toBe(true);
    expect(id.agent.is(agent)).toBe(true);
    expect(id.host.is(agent)).toBe(false);
  });

  it('mints approval + allow-rule ids with apr_/aar_ prefixes (FR-13 hook gating)', () => {
    const approval = id.approval.generate();
    const rule = id.allowRule.generate();
    expect(approval.startsWith('apr_')).toBe(true);
    expect(rule.startsWith('aar_')).toBe(true);
    expect(id.approval.is(approval)).toBe(true);
    expect(id.allowRule.is(rule)).toBe(true);
    // Distinct domains — neither cross-recognises the other or the dec_ log id.
    expect(id.approval.is(rule)).toBe(false);
    expect(id.allowRule.is(approval)).toBe(false);
    expect(id.approval.is(id.decision.generate())).toBe(false);
  });
});

// Branded id Zod schemas (resolves the Story 1.1 deferred item) — wire-facing id
// fields validate prefix + ULID body, and reject a malformed or wrong-domain id.
describe('branded id Zod schemas', () => {
  const cases = [
    { name: 'host', schema: hostIdSchema, good: id.host.generate(), bad: id.session.generate() },
    { name: 'session', schema: sessionIdSchema, good: id.session.generate(), bad: id.host.generate() },
    { name: 'project', schema: projectIdSchema, good: id.project.generate(), bad: id.host.generate() },
    { name: 'agent', schema: agentIdSchema, good: id.agent.generate(), bad: id.host.generate() },
    { name: 'token', schema: tokenIdSchema, good: id.token.generate(), bad: id.operator.generate() },
    { name: 'approval', schema: approvalIdSchema, good: id.approval.generate(), bad: id.allowRule.generate() },
    { name: 'allowRule', schema: allowRuleIdSchema, good: id.allowRule.generate(), bad: id.approval.generate() },
  ] as const;

  for (const { name, schema, good, bad } of cases) {
    it(`${name}IdSchema accepts a well-formed id and rejects wrong-domain/garbage`, () => {
      expect(schema.parse(good)).toBe(good);
      expect(schema.safeParse(bad).success).toBe(false);
      expect(schema.safeParse('not-an-id').success).toBe(false);
      expect(schema.safeParse(`${name}_short`).success).toBe(false);
      expect(schema.safeParse(42).success).toBe(false);
    });
  }
});
