import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import {
  type TokenIssued,
  type TokenIssueRequest,
  tokenIssueRequestSchema,
  type TokenSummary,
} from '@deckhand/contracts';
import { CurrentPrincipal, type Principal } from '../../common/principal.js';
import { problem } from '../../common/problem.js';
import { OperatorOnly } from '../../common/scopes.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { ApiTokenService } from './api-token.service.js';

/**
 * Token management (FR-9/FR-10). `@OperatorOnly()` — only the operator (browser
 * session) may issue, list, or revoke tokens; a scoped token cannot mint or
 * escalate tokens (privilege-escalation defense). Mounted at `/api/v1/tokens`.
 */
@Controller({ path: 'tokens', version: '1' })
@OperatorOnly()
export class TokenController {
  constructor(private readonly tokens: ApiTokenService) {}

  @Post()
  async issue(
    @Body(new ZodValidationPipe(tokenIssueRequestSchema)) body: TokenIssueRequest,
    @CurrentPrincipal() principal: Principal,
  ): Promise<TokenIssued> {
    return this.tokens.issue(principal.operatorId, body.name, body.scopes);
  }

  @Get()
  async list(@CurrentPrincipal() principal: Principal): Promise<TokenSummary[]> {
    return this.tokens.list(principal.operatorId);
  }

  @Delete(':tokenId')
  @HttpCode(204)
  async revoke(
    @Param('tokenId') tokenId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<void> {
    const revoked = await this.tokens.revoke(tokenId, principal.operatorId);
    if (!revoked) {
      throw new NotFoundException(problem(404, 'Not Found', 'No such active token.'));
    }
  }
}
