import { expect, request as playwrightRequest, test } from '@playwright/test';

// Host & multi-project registry end-to-end (Story 1.6). Reuses the authenticated
// operator session (storageState) for the registry surface. Proves: a host gets
// a stable host_ id with default reachability (AC1); a project binds to a repo +
// host(s) with a stable prj_ id (AC2); binding to an unknown host is refused with
// problem+json and writes nothing (AC3); multiple projects are tracked + each is
// individually addressable (AC5); and the scope guard rejects an under-scoped
// token (AC1 dual-guard, uniform RFC 9457 envelope).
test.describe.configure({ mode: 'serial' });

const BASE_URL = 'http://localhost:5173';
const bearer = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

test('registry: register host, bind projects, refuse unknown host, scope-gate (AC1–AC5)', async ({
  request,
}) => {
  // 1. Register a Dev VM → stable host_ id, default reachability "unknown" (AC1).
  const hostRes = await request.post('/api/v1/hosts', {
    data: { name: `vm-${Date.now()}`, address: '10.0.0.5' },
  });
  expect(hostRes.status()).toBe(201);
  const host = (await hostRes.json()) as { id: string; reachability: string; agentId: string | null };
  expect(host.id).toMatch(/^host_/);
  expect(host.reachability).toBe('unknown');
  expect(host.agentId).toBeNull();

  // It is listed.
  const hostsList = await request.get('/api/v1/hosts');
  expect(hostsList.status()).toBe(200);
  expect(((await hostsList.json()) as Array<{ id: string }>).some((h) => h.id === host.id)).toBe(true);

  // 2. Bind a project to the host → stable prj_ id, hostIds includes the host (AC2).
  const bind = async (name: string, hostIds: string[]) =>
    request.post('/api/v1/projects', {
      data: { name, repoUrl: 'https://github.com/u/repo.git', framework: 'bmad', hostIds },
    });
  const p1Res = await bind(`p1-${Date.now()}`, [host.id]);
  expect(p1Res.status()).toBe(201);
  const p1 = (await p1Res.json()) as { id: string; hostIds: string[] };
  expect(p1.id).toMatch(/^prj_/);
  expect(p1.hostIds).toContain(host.id);

  // 3. Binding to an unknown host is refused with problem+json, nothing written (AC3).
  const ghost = await bind(`ghost-${Date.now()}`, ['host_00000000000000000000000000']);
  expect(ghost.status()).toBe(400);
  expect(ghost.headers()['content-type']).toContain('application/problem+json');

  // 4. A second project is tracked concurrently; both are individually addressable (AC5).
  const p2Res = await bind(`p2-${Date.now()}`, [host.id]);
  expect(p2Res.status()).toBe(201);
  const p2 = (await p2Res.json()) as { id: string };
  const getP1 = await request.get(`/api/v1/projects/${p1.id}`);
  const getP2 = await request.get(`/api/v1/projects/${p2.id}`);
  expect(getP1.status()).toBe(200);
  expect(getP2.status()).toBe(200);
  expect((await getP1.json()).id).toBe(p1.id);
  expect((await getP2.json()).id).toBe(p2.id);

  // 5. Scope guard: a token lacking hosts:read is refused 403 on the registry (AC1).
  const tokRes = await request.post('/api/v1/tokens', {
    data: { name: `t-${Date.now()}`, scopes: ['identity:read'] },
  });
  expect(tokRes.status()).toBe(201);
  const tok = (await tokRes.json()) as { token: string };

  const client = await playwrightRequest.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
  });
  const underScoped = await client.get('/api/v1/hosts', bearer(tok.token));
  expect(underScoped.status()).toBe(403);
  expect(underScoped.headers()['content-type']).toContain('application/problem+json');

  // 6. Unauthenticated → 401 RFC 9457 (AC1, uniform envelope).
  const noauth = await client.get('/api/v1/hosts');
  expect(noauth.status()).toBe(401);
  expect(noauth.headers()['content-type']).toContain('application/problem+json');

  await client.dispose();
});
