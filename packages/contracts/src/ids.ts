// Prefixed-ULID id helpers (AR-1 / AR-15). Every public entity id is a
// Crockford-base32 ULID with a domain prefix: `ses_`, `prj_`, `host_`, `card_`,
// `dec_`, `op_`, `tok_`, `agt_`. Ids are branded strings so a HostId can never be
// passed where a SessionId is expected.
import { z } from 'zod';
import { ulid } from 'ulidx';

export const ID_PREFIXES = {
  session: 'ses',
  project: 'prj',
  host: 'host',
  card: 'card',
  decision: 'dec',
  operator: 'op',
  token: 'tok',
  // Per-Host Agent (Epic 2 / Story 2.1). One `agt_` id is minted per registered
  // Agent connection and recorded on the Host (`Host.agentId`).
  agent: 'agt',
  // Co-pilot hook-gate approval (Epic 2 / Story 2.5). One `apr_` id per gated
  // tool call awaiting an approve/deny decision. Distinct from `dec_`
  // (`DecisionId`), which is reserved for the v2 Supervisor decision log.
  approval: 'apr',
  // Always-allow rule (Epic 2 / Story 2.5). One `aar_` id per recorded
  // "always allow this" rule that auto-approves matching future gated calls.
  allowRule: 'aar',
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
export type AgentId = PrefixedId<'agt'>;
export type ApprovalId = PrefixedId<'apr'>;
export type AllowRuleId = PrefixedId<'aar'>;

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
  agent: makeFactory('agt'),
  approval: makeFactory('apr'),
  allowRule: makeFactory('aar'),
} as const;

// --- Branded id Zod schemas (resolves the Story 1.1 deferred item) ----------
// Wire-facing id fields validate the prefix + ULID body, not just `string`, so a
// malformed or wrong-domain id is rejected at the contract boundary. The runtime
// check reuses each factory's `is()`. The inferred TS type stays `string` (no
// nominal brand — matching the deferred-work spec) so these drop into existing
// DTOs without rippling a brand through every consumer. JSON-Schema output is a
// bare `{ type: "string" }` (the refinement carries no representable constraint),
// so swapping these in for `z.string()` does not perturb the OpenAPI surface.
// Predicates carry an explicit `: boolean` return type so the inferred TS type
// stays `string` rather than narrowing to the nominal branded id. Passing the
// type guard `id.X.is` directly — or even a single-call arrow (TS 5.5 infers a
// type predicate from `(v) => id.X.is(v)`) — would brand the output and ripple a
// brand through every existing consumer of these DTOs. The `: boolean` breaks
// that inference while preserving the runtime prefix+ULID validation.
export const sessionIdSchema = z.string().refine((v): boolean => id.session.is(v), 'must be a ses_ ULID');
export const projectIdSchema = z.string().refine((v): boolean => id.project.is(v), 'must be a prj_ ULID');
export const hostIdSchema = z.string().refine((v): boolean => id.host.is(v), 'must be a host_ ULID');
export const cardIdSchema = z.string().refine((v): boolean => id.card.is(v), 'must be a card_ ULID');
export const decisionIdSchema = z.string().refine((v): boolean => id.decision.is(v), 'must be a dec_ ULID');
export const operatorIdSchema = z.string().refine((v): boolean => id.operator.is(v), 'must be an op_ ULID');
export const tokenIdSchema = z.string().refine((v): boolean => id.token.is(v), 'must be a tok_ ULID');
export const agentIdSchema = z.string().refine((v): boolean => id.agent.is(v), 'must be an agt_ ULID');
export const approvalIdSchema = z.string().refine((v): boolean => id.approval.is(v), 'must be an apr_ ULID');
export const allowRuleIdSchema = z.string().refine((v): boolean => id.allowRule.is(v), 'must be an aar_ ULID');
