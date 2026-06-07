import { describe, expect, it } from 'vitest';
import { ID_PREFIXES, id } from './ids.js';

describe('prefixed-ULID id helpers', () => {
  const domains = Object.keys(ID_PREFIXES) as Array<keyof typeof ID_PREFIXES>;

  it('exposes a factory for every required domain', () => {
    expect(domains.sort()).toEqual([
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
});
