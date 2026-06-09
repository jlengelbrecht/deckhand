// Zod -> OpenAPI 3.1 pipeline (AR-1, AR-4, AC2/AC4). The Zod schemas in
// ./api are the single source of truth; this module derives the OpenAPI
// document from them. The committed `openapi.json` is regenerated and diffed in
// CI (see scripts/check-drift.ts) — any drift fails the build.
import { z } from 'zod';
import { apiSchemas } from './api/index.js';

export const OPENAPI_FILENAME = 'openapi.json';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (name: string) => ({ 'application/json': { schema: ref(name) } });
const problem = { 'application/problem+json': { schema: ref('ProblemDetails') } };
// Opaque WebAuthn ceremony blobs (owned by the WebAuthn spec / @simplewebauthn).
const opaqueObject = { 'application/json': { schema: { type: 'object', additionalProperties: true } } };
const ok = { 'application/json': { schema: { type: 'object', properties: { ok: { const: true } } } } };

// Auth is a public bootstrap surface; the protected Secure API requires either
// the operator session cookie or a scoped bearer token (FR-9, single ingress).
const SESSION = [{ operatorSession: [] }];
const SESSION_OR_TOKEN = [{ operatorSession: [] }, { scopedToken: [] }];

/** Build the OpenAPI 3.1 document from the Zod schema registry. */
export function buildOpenApiDocument(): Record<string, unknown> {
  const schemas: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(apiSchemas)) {
    // draft-2020-12 is the JSON Schema dialect OpenAPI 3.1 uses.
    schemas[name] = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Deckhand Secure API',
      version: '1.0.0',
      description:
        'The single Secure API surface (FR-9, AR-4): versioned REST under /api/v1 plus a ' +
        'WebSocket surface at /api/v1/ws. Browser clients authenticate with the operator ' +
        'session cookie; non-browser clients (agent, mobile, glasses) with a scoped, ' +
        'revocable bearer token (FR-10). Errors use the RFC 9457 problem-details envelope ' +
        '(application/problem+json) uniformly across REST and WS. Generated from the ' +
        'packages/contracts Zod schemas — the single source of truth.',
    },
    paths: {
      // --- Health (public) ---------------------------------------------------
      '/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Liveness/readiness probe',
          responses: {
            '200': { description: 'Service health', content: json('Health') },
            '503': { description: 'Database unreachable', content: problem },
          },
        },
      },
      // --- Operator auth (public bootstrap, FR-2/AR-5) -----------------------
      '/auth/session': {
        get: {
          operationId: 'getAuthSession',
          summary: 'Current auth + first-run state',
          responses: { '200': { description: 'Auth session state', content: json('AuthSession') } },
        },
      },
      '/auth/setup/passkey/begin': {
        post: {
          operationId: 'beginSetupPasskey',
          requestBody: { content: json('SetupBeginRequest') },
          responses: { '200': { description: 'WebAuthn registration options', content: opaqueObject } },
        },
      },
      '/auth/setup/passkey/finish': {
        post: {
          operationId: 'finishSetupPasskey',
          requestBody: { content: opaqueObject },
          responses: { '200': { description: 'Auth session state', content: json('AuthSession') } },
        },
      },
      '/auth/setup/totp/begin': {
        post: {
          operationId: 'beginSetupTotp',
          security: SESSION,
          responses: { '200': { description: 'TOTP enrollment material', content: json('TotpEnrollment') } },
        },
      },
      '/auth/setup/totp/finish': {
        post: {
          operationId: 'finishSetupTotp',
          security: SESSION,
          requestBody: { content: json('TotpVerifyRequest') },
          responses: { '200': { description: 'Confirmed', content: ok } },
        },
      },
      '/auth/login/passkey/begin': {
        post: {
          operationId: 'beginLoginPasskey',
          responses: { '200': { description: 'WebAuthn authentication options', content: opaqueObject } },
        },
      },
      '/auth/login/passkey/finish': {
        post: {
          operationId: 'finishLoginPasskey',
          requestBody: { content: opaqueObject },
          responses: { '200': { description: 'Logged in', content: ok } },
        },
      },
      '/auth/login/totp': {
        post: {
          operationId: 'loginTotp',
          requestBody: { content: json('TotpVerifyRequest') },
          responses: { '200': { description: 'Logged in', content: ok } },
        },
      },
      '/auth/logout': {
        post: {
          operationId: 'logout',
          responses: { '200': { description: 'Logged out', content: ok } },
        },
      },
      // --- Scoped tokens (operator only, FR-9/FR-10) -------------------------
      '/api/v1/tokens': {
        post: {
          operationId: 'issueToken',
          summary: 'Issue a scoped token (secret returned once)',
          security: SESSION,
          requestBody: { content: json('TokenIssueRequest') },
          responses: {
            '201': { description: 'Issued token + one-time secret', content: json('TokenIssued') },
            '403': { description: 'Operator session required', content: problem },
          },
        },
        get: {
          operationId: 'listTokens',
          summary: 'List the operator tokens (metadata only)',
          security: SESSION,
          responses: {
            '200': {
              description: 'Token metadata',
              content: { 'application/json': { schema: { type: 'array', items: ref('TokenSummary') } } },
            },
            '403': { description: 'Operator session required', content: problem },
          },
        },
      },
      '/api/v1/tokens/{tokenId}': {
        delete: {
          operationId: 'revokeToken',
          summary: 'Revoke a token immediately',
          security: SESSION,
          parameters: [
            { name: 'tokenId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '204': { description: 'Revoked' },
            '403': { description: 'Operator session required', content: problem },
            '404': { description: 'No such active token', content: problem },
          },
        },
      },
      // --- Host registry (FR-3, dual-guard, hosts:read/write) ----------------
      '/api/v1/hosts': {
        post: {
          operationId: 'createHost',
          summary: 'Register a Dev VM',
          security: SESSION_OR_TOKEN,
          requestBody: { content: json('HostCreateRequest') },
          responses: {
            '201': { description: 'Registered host', content: json('HostSummary') },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (hosts:write)', content: problem },
            '409': { description: 'Host name already registered', content: problem },
          },
        },
        get: {
          operationId: 'listHosts',
          summary: 'List the registered hosts',
          security: SESSION_OR_TOKEN,
          responses: {
            '200': {
              description: 'Hosts',
              content: { 'application/json': { schema: { type: 'array', items: ref('HostSummary') } } },
            },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (hosts:read)', content: problem },
          },
        },
      },
      '/api/v1/hosts/{hostId}': {
        get: {
          operationId: 'getHost',
          summary: 'Resolve a single host',
          security: SESSION_OR_TOKEN,
          parameters: [{ name: 'hostId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Host', content: json('HostSummary') },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (hosts:read)', content: problem },
            '404': { description: 'No such host', content: problem },
          },
        },
        delete: {
          operationId: 'deleteHost',
          summary: 'Deregister a host (refused if bound to a project)',
          security: SESSION_OR_TOKEN,
          parameters: [{ name: 'hostId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '204': { description: 'Deregistered' },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (hosts:write)', content: problem },
            '404': { description: 'No such host', content: problem },
            '409': { description: 'Host is bound to one or more projects', content: problem },
          },
        },
      },
      // --- Project registry (FR-3, dual-guard, projects:read/write) ----------
      '/api/v1/projects': {
        post: {
          operationId: 'createProject',
          summary: 'Bind a project to a repo, host(s), and a Framework',
          security: SESSION_OR_TOKEN,
          requestBody: { content: json('ProjectCreateRequest') },
          responses: {
            '201': { description: 'Bound project', content: json('ProjectSummary') },
            '400': { description: 'References an unknown host', content: problem },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (projects:write)', content: problem },
            '409': { description: 'Project name already registered', content: problem },
          },
        },
        get: {
          operationId: 'listProjects',
          summary: 'List the registered projects',
          security: SESSION_OR_TOKEN,
          responses: {
            '200': {
              description: 'Projects',
              content: { 'application/json': { schema: { type: 'array', items: ref('ProjectSummary') } } },
            },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (projects:read)', content: problem },
          },
        },
      },
      '/api/v1/projects/{projectId}': {
        get: {
          operationId: 'getProject',
          summary: 'Resolve a single project',
          security: SESSION_OR_TOKEN,
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Project', content: json('ProjectSummary') },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (projects:read)', content: problem },
            '404': { description: 'No such project', content: problem },
          },
        },
        delete: {
          operationId: 'deleteProject',
          summary: 'Delete a project (cascades its host bindings)',
          security: SESSION_OR_TOKEN,
          parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '204': { description: 'Deleted' },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (projects:write)', content: problem },
            '404': { description: 'No such project', content: problem },
          },
        },
      },
      // --- Coding-Agent sessions (FR-5/FR-6, dual-guard) ---------------------
      '/api/v1/sessions': {
        post: {
          operationId: 'spawnSession',
          summary: 'Spawn a Coding-Agent session on a bound host+project',
          security: SESSION_OR_TOKEN,
          requestBody: { content: json('SessionSpawnRequest') },
          responses: {
            '201': { description: 'Spawned session', content: json('SessionSummary') },
            '400': { description: 'Malformed request', content: problem },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (sessions:write)', content: problem },
            '404': { description: 'Host/project unknown or not bound', content: problem },
            '409': {
              description: 'Host unreachable, Safety Envelope required, or per-project cap reached',
              content: problem,
            },
            '502': { description: 'Agent failed to start the session', content: problem },
          },
        },
        get: {
          operationId: 'listSessions',
          summary: 'List the operator sessions (running + finished)',
          security: SESSION_OR_TOKEN,
          responses: {
            '200': {
              description: 'Sessions',
              content: { 'application/json': { schema: { type: 'array', items: ref('SessionSummary') } } },
            },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (sessions:read)', content: problem },
          },
        },
      },
      '/api/v1/sessions/{sessionId}': {
        get: {
          operationId: 'getSession',
          summary: 'Resolve a single session',
          security: SESSION_OR_TOKEN,
          parameters: [{ name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Session', content: json('SessionSummary') },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (sessions:read)', content: problem },
            '404': { description: 'No such session', content: problem },
          },
        },
        delete: {
          operationId: 'terminateSession',
          summary: 'Terminate a running session (destructive)',
          security: SESSION_OR_TOKEN,
          parameters: [{ name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '204': { description: 'Terminated' },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (sessions:write)', content: problem },
            '404': { description: 'No such session', content: problem },
            '409': {
              description: 'Session already finished, or its host is unreachable',
              content: problem,
            },
          },
        },
      },
      // --- Co-pilot hook-gate approvals (FR-13/AR-17, dual-guard) ------------
      '/api/v1/sessions/{sessionId}/approvals': {
        get: {
          operationId: 'listSessionApprovals',
          summary: 'List a session\'s hook-gate approvals (filter by status)',
          security: SESSION_OR_TOKEN,
          parameters: [
            { name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'status',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['pending', 'approved', 'denied', 'expired'] },
            },
          ],
          responses: {
            '200': {
              description: 'Approvals',
              content: {
                'application/json': { schema: { type: 'array', items: ref('SessionApprovalSummary') } },
              },
            },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (sessions:read)', content: problem },
            '404': { description: 'No such session', content: problem },
          },
        },
      },
      '/api/v1/sessions/{sessionId}/approvals/{approvalId}': {
        post: {
          operationId: 'resolveSessionApproval',
          summary: 'Approve or deny a pending hook-gate (optionally always-allow)',
          security: SESSION_OR_TOKEN,
          parameters: [
            { name: 'sessionId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'approvalId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: { content: json('ResolveApprovalRequest') },
          responses: {
            '200': { description: 'Resolved approval', content: json('SessionApprovalSummary') },
            '400': { description: 'Malformed request', content: problem },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope (sessions:approve)', content: problem },
            '404': { description: 'No such session or approval', content: problem },
            '409': { description: 'Approval already resolved', content: problem },
          },
        },
      },
      // --- Representative scoped resource (FR-9, dual-guard) ------------------
      '/api/v1/identity': {
        get: {
          operationId: 'getIdentity',
          summary: 'The authenticated principal + its scopes',
          security: SESSION_OR_TOKEN,
          responses: {
            '200': { description: 'Caller identity', content: json('IdentityResponse') },
            '401': { description: 'Not authenticated', content: problem },
            '403': { description: 'Out of scope', content: problem },
          },
        },
      },
    },
    components: {
      schemas,
      securitySchemes: {
        operatorSession: {
          type: 'apiKey',
          in: 'cookie',
          name: 'deckhand.session',
          description: 'Operator session cookie (browser, FR-2/AR-5). Set by the auth ceremonies.',
        },
        scopedToken: {
          type: 'http',
          scheme: 'bearer',
          description: 'Opaque, scoped, revocable bearer token for non-browser clients (FR-10/AR-6).',
        },
      },
    },
  };
}

/** Recursively sort object keys so serialization is byte-stable across runs. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON serialization of the OpenAPI document (trailing newline). */
export function serializeOpenApiDocument(doc: Record<string, unknown>): string {
  return `${JSON.stringify(sortKeys(doc), null, 2)}\n`;
}
