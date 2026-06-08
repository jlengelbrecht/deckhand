/**
 * Single-Source-of-Truth (SSOT) ESLint rule — enforces AR-1 / AC5.
 *
 * Shared domain types, the WS event envelope, and MCP tool/method contracts may
 * be DECLARED only in `packages/contracts`. Any `interface` or `type` declaration
 * of one of these names anywhere else fails lint with a message pointing back to
 * the single source of truth.
 *
 * The rule flags the names unconditionally; `packages/contracts` turns the rule
 * OFF for its own files (see packages/contracts eslint config), so contracts is
 * the one place these may live.
 */

const DEFAULT_SHARED_NAMES = [
  'Operator',
  'Session',
  'Project',
  'Host',
  'Card',
  'Decision',
  'DecisionLogEntry',
  'AuditLogEntry',
  'EventEnvelope',
  'WsEnvelope',
  'McpTool',
  'McpToolName',
  'McpToolResult',
];

const MESSAGE =
  "Shared type '{{name}}' must be defined once in `packages/contracts` and imported — never redefined here (AR-1 single-source-of-truth). Import it from '@deckhand/contracts' instead.";

/** @type {import('eslint').Rule.RuleModule} */
const noSharedTypeRedefinition = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow declaring shared contract types outside packages/contracts (AR-1 single source of truth).',
    },
    schema: [
      {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: { redefined: MESSAGE },
  },
  create(context) {
    // `names` is ADDITIVE — it extends the built-in set, never replaces it.
    const reserved = new Set([...DEFAULT_SHARED_NAMES, ...(context.options[0]?.names ?? [])]);

    function check(node) {
      const name = node.id?.name;
      if (!name) return;
      if (reserved.has(name)) {
        context.report({ node: node.id, messageId: 'redefined', data: { name } });
      }
    }

    // Cover every TS construct that introduces a type into a scope.
    return {
      TSInterfaceDeclaration: check,
      TSTypeAliasDeclaration: check,
      TSEnumDeclaration: check,
      ClassDeclaration: check,
    };
  },
};

const plugin = {
  meta: { name: '@deckhand/ssot', version: '0.0.0' },
  rules: { 'no-shared-type-redefinition': noSharedTypeRedefinition },
};

export default plugin;
export { DEFAULT_SHARED_NAMES };
