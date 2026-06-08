import createClient from 'openapi-fetch';
import type { paths } from './schema';

/**
 * The Secure API client (AC4). It is typed entirely by `./schema.d.ts`, which is
 * generated from `packages/contracts/openapi.json` (the single contract) — no
 * hand-written request/response types. Same-origin in dev via the Vite proxy and
 * in prod via the tunnel, so the operator session cookie rides along
 * (`credentials: 'include'`). Regenerate after a contract change:
 * `pnpm --filter @deckhand/web gen:api`.
 */
export const api = createClient<paths>({ baseUrl: '/', credentials: 'include' });
