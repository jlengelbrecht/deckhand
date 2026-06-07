// Prefixed-ULID id helpers (AR-1 / AR-15). Every public entity id is a
// Crockford-base32 ULID with a domain prefix: `ses_`, `prj_`, `host_`, `card_`,
// `dec_`, `op_`, `tok_`. Ids are branded strings so a HostId can never be passed
// where a SessionId is expected.
import { ulid } from 'ulidx';

export const ID_PREFIXES = {
  session: 'ses',
  project: 'prj',
  host: 'host',
  card: 'card',
  decision: 'dec',
  operator: 'op',
  token: 'tok',
} as const;

export type IdDomain = keyof typeof ID_PREFIXES;
export type IdPrefix = (typeof ID_PREFIXES)[IdDomain];

declare const brand: unique symbol;
export type PrefixedId<P extends IdPrefix> = string & { readonly [brand]: P };

export type SessionId = PrefixedId<'ses'>;
export type ProjectId = PrefixedId<'prj'>;
export type HostId = PrefixedId<'host'>;
export type CardId = PrefixedId<'card'>;
export type DecisionId = PrefixedId<'dec'>;
export type OperatorId = PrefixedId<'op'>;
export type TokenId = PrefixedId<'tok'>;

// Crockford base32, 26 chars, excludes I L O U.
const ULID_BODY = '[0-9A-HJKMNP-TV-Z]{26}';

export interface IdFactory<P extends IdPrefix> {
  readonly prefix: P;
  generate(): PrefixedId<P>;
  is(value: unknown): value is PrefixedId<P>;
  parse(value: string): PrefixedId<P>;
}

function makeFactory<P extends IdPrefix>(prefix: P): IdFactory<P> {
  const re = new RegExp(`^${prefix}_${ULID_BODY}$`);
  return {
    prefix,
    generate: () => `${prefix}_${ulid()}` as PrefixedId<P>,
    is: (value: unknown): value is PrefixedId<P> =>
      typeof value === 'string' && re.test(value),
    parse: (value: string) => {
      if (!re.test(value)) {
        throw new Error(`Invalid ${prefix} id: ${JSON.stringify(value)}`);
      }
      return value as PrefixedId<P>;
    },
  };
}

/** Id factories, one per domain. e.g. `id.session.generate()`. */
export const id = {
  session: makeFactory('ses'),
  project: makeFactory('prj'),
  host: makeFactory('host'),
  card: makeFactory('card'),
  decision: makeFactory('dec'),
  operator: makeFactory('op'),
  token: makeFactory('tok'),
} as const;
