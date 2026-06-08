import { Controller, Get } from '@nestjs/common';
import type { IdentityResponse } from '@deckhand/contracts';
import { CurrentPrincipal, type Principal } from '../../common/principal.js';
import { RequireScopes } from '../../common/scopes.decorator.js';

/**
 * The representative protected resource for the Secure API (Story 1.5). It
 * accepts BOTH guard identities and reflects the caller back — proving the dual
 * guard, scope enforcement (`identity:read`, AC2), and immediate revocation
 * (AC3) end-to-end. Mounted at `/api/v1/identity`.
 */
@Controller({ path: 'identity', version: '1' })
export class IdentityController {
  @Get()
  @RequireScopes('identity:read')
  getIdentity(@CurrentPrincipal() principal: Principal): IdentityResponse {
    return {
      principalKind: principal.kind,
      operatorId: principal.operatorId,
      // Operator sessions hold full authority; tokens report their explicit set.
      scopes: principal.kind === 'operator-session' ? ['*'] : principal.scopes,
      tokenId: principal.tokenId,
    };
  }
}
