import { expect, request as playwrightRequest, test } from '@playwright/test';

// Secure API end-to-end (Story 1.5). Reuses the authenticated operator session
// (storageState) for token management — the operator-only surface — and bare
// bearer clients for the scoped-token paths. Proves the dual guard (AC1), scope
// enforcement (AC2), immediate + independent revocation (AC3), and the uniform
// RFC 9457 envelope across the surface (AC1).
test.describe.configure({ mode: 'serial' });

const BASE_URL = 'http://localhost:5173';
const bearer = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

test('scoped tokens: issue, scope-gate, independent revocation, problem+json (AC1–AC4)', async ({
  request,
}) => {
  // 1. Operator (browser session) issues two identity:read tokens + one tokens:read token.
  const issue = async (name: string, scopes: string[]) => {
    const res = await request.post('/api/v1/tokens', { data: { name, scopes } });
    expect(res.status(), `issue ${name}`).toBe(201);
    return res.json() as Promise<{ id: string; token: string; scopes: string[] }>;
  };
  const a = await issue('agent-a', ['identity:read']);
  const b = await issue('agent-b', ['identity:read']);
  const c = await issue('agent-c', ['tokens:read']);
  expect(a.token).toMatch(/^dk_/);

  // The secret is shown once; the list exposes metadata only, never the secret.
  const listRes = await request.get('/api/v1/tokens');
  expect(listRes.status()).toBe(200);
  const list = (await listRes.json()) as Array<{ id: string }>;
  expect(JSON.stringify(list)).not.toContain(a.token);
  expect(list.some((t) => t.id === a.id)).toBe(true);

  // Bare client (empty cookie jar) — the non-browser client path. The explicit
  // empty storageState guarantees no operator session cookie rides along, so the
  // Bearer token is the ONLY credential and the scoped-token guard is exercised.
  const client = await playwrightRequest.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
  });

  // 2. Token A (identity:read) → 200 scoped-token principal (AC2 +, dual guard).
  const idA = await client.get('/api/v1/identity', bearer(a.token));
  expect(idA.status()).toBe(200);
  const idABody = (await idA.json()) as { principalKind: string; scopes: string[] };
  expect(idABody.principalKind).toBe('scoped-token');
  expect(idABody.scopes).toEqual(['identity:read']);

  // 3. Token C (holds tokens:read, NOT identity:read) → 403 out-of-scope (AC2 -).
  const idC = await client.get('/api/v1/identity', bearer(c.token));
  expect(idC.status()).toBe(403);
  expect(idC.headers()['content-type']).toContain('application/problem+json');

  // 4. A scoped token cannot manage tokens (operator-only) → 403 (no escalation).
  const tokensByToken = await client.get('/api/v1/tokens', bearer(a.token));
  expect(tokensByToken.status()).toBe(403);

  // 5. Operator revokes token A → 204.
  const del = await request.delete(`/api/v1/tokens/${a.id}`);
  expect(del.status()).toBe(204);

  // 6. Token A is denied on its VERY NEXT request → 401 (AC3, immediate).
  const idAAfter = await client.get('/api/v1/identity', bearer(a.token));
  expect(idAAfter.status()).toBe(401);
  expect(idAAfter.headers()['content-type']).toContain('application/problem+json');

  // 7. Token B still works — revocation is independent (AC3).
  const idB = await client.get('/api/v1/identity', bearer(b.token));
  expect(idB.status()).toBe(200);

  // 8. Unauthenticated → 401 RFC 9457 (AC1, uniform envelope).
  const noauth = await client.get('/api/v1/identity');
  expect(noauth.status()).toBe(401);
  expect(noauth.headers()['content-type']).toContain('application/problem+json');

  await client.dispose();
});

test('websocket: authenticated handshake yields connection.ack (AC1)', async ({ page }) => {
  await page.goto('/portfolio');
  // The page carries the operator session cookie; the WS upgrade (proxied with
  // ws:true) authenticates it and the gateway acks in the shared envelope.
  const frameType = await page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`ws://${location.host}/api/v1/ws`);
        ws.onmessage = (e) => {
          try {
            resolve((JSON.parse(String(e.data)) as { type: string }).type);
          } catch {
            resolve('parse-error');
          } finally {
            ws.close();
          }
        };
        ws.onerror = () => reject(new Error('ws-error'));
        setTimeout(() => reject(new Error('timeout')), 5000);
      }),
  );
  expect(frameType).toBe('connection.ack');
});
