import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { ZodType } from 'zod';
import {
  type AuthSession,
  setupBeginRequestSchema,
  type TotpEnrollment,
  totpVerifyRequestSchema,
} from '@deckhand/contracts';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { CEREMONY_COOKIE, SESSION_COOKIE } from '../../common/cookies.js';
import { problem } from '../../common/problem.js';
import { Public } from '../../common/public.decorator.js';
import { AuthService } from './auth.service.js';

const CEREMONY_MAX_AGE_MS = 5 * 60 * 1000;

// Minimal cookie req/res shapes (cookie-parser populates req.cookies; res.cookie
// / clearCookie are Express methods) — avoids depending on @types/express here.
interface CookieRequest {
  cookies?: Record<string, string>;
  operator?: { id: string };
}
interface CookieResponse {
  cookie(name: string, value: string, options: Record<string, unknown>): unknown;
  clearCookie(name: string, options?: Record<string, unknown>): unknown;
}

/**
 * Operator authentication endpoints (FR-2, AR-5). All routes are `@Public()`
 * (the global guard's allow-list) except `logout`, which requires a live
 * session. The WebAuthn challenge id rides an HttpOnly ceremony cookie between
 * begin/finish; the session rides an HttpOnly session cookie.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Get('session')
  async session(@Req() req: CookieRequest): Promise<AuthSession> {
    return this.auth.getState(req.cookies?.[SESSION_COOKIE]);
  }

  @Public()
  @Post('setup/passkey/begin')
  @HttpCode(200)
  async setupPasskeyBegin(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: CookieResponse,
  ): Promise<Record<string, unknown>> {
    const { email } = this.parse(setupBeginRequestSchema, body);
    const { options, challengeId } = await this.auth.beginSetupPasskey(email);
    this.setCeremony(res, challengeId);
    return options;
  }

  @Public()
  @Post('setup/passkey/finish')
  @HttpCode(200)
  async setupPasskeyFinish(
    @Body() body: { email?: unknown; response?: unknown },
    @Req() req: CookieRequest,
    @Res({ passthrough: true }) res: CookieResponse,
  ): Promise<AuthSession> {
    const { email } = this.parse(setupBeginRequestSchema, { email: body.email });
    const challengeId = req.cookies?.[CEREMONY_COOKIE];
    // The passkey is the strong factor → issue the session now. TOTP enrollment
    // still required (setupRequired stays true), and the TOTP-setup endpoints
    // below now require this session.
    const secret = await this.auth.finishSetupPasskey(
      email,
      body.response as RegistrationResponseJSON,
      challengeId,
    );
    this.clearCeremony(res);
    this.setSession(res, secret);
    return this.auth.getState(secret);
  }

  // TOTP setup requires the passkey-issued session (NOT @Public) so the setup
  // window cannot be hijacked by an unauthenticated client.
  @Post('setup/totp/begin')
  @HttpCode(200)
  async setupTotpBegin(): Promise<TotpEnrollment> {
    return this.auth.beginSetupTotp();
  }

  @Post('setup/totp/finish')
  @HttpCode(200)
  async setupTotpFinish(@Body() body: unknown): Promise<{ ok: true }> {
    const { code } = this.parse(totpVerifyRequestSchema, body);
    await this.auth.finishSetupTotp(code);
    return { ok: true };
  }

  @Public()
  @Post('login/passkey/begin')
  @HttpCode(200)
  async loginPasskeyBegin(
    @Res({ passthrough: true }) res: CookieResponse,
  ): Promise<Record<string, unknown>> {
    const { options, challengeId } = await this.auth.beginLoginPasskey();
    this.setCeremony(res, challengeId);
    return options;
  }

  @Public()
  @Post('login/passkey/finish')
  @HttpCode(200)
  async loginPasskeyFinish(
    @Body() body: { response?: unknown },
    @Req() req: CookieRequest,
    @Res({ passthrough: true }) res: CookieResponse,
  ): Promise<{ ok: true }> {
    const challengeId = req.cookies?.[CEREMONY_COOKIE];
    const secret = await this.auth.finishLoginPasskey(
      body.response as AuthenticationResponseJSON,
      challengeId,
    );
    this.clearCeremony(res);
    this.setSession(res, secret);
    return { ok: true };
  }

  @Public()
  @Post('login/totp')
  @HttpCode(200)
  async loginTotp(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: CookieResponse,
  ): Promise<{ ok: true }> {
    const { code } = this.parse(totpVerifyRequestSchema, body);
    const secret = await this.auth.loginTotp(code);
    this.setSession(res, secret);
    return { ok: true };
  }

  // Public + idempotent: a stale/expired cookie must still be clearable (no 401
  // dead-end). Revokes the session if the cookie resolves to one, always clears it.
  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() req: CookieRequest,
    @Res({ passthrough: true }) res: CookieResponse,
  ): Promise<{ ok: true }> {
    await this.auth.logout(req.cookies?.[SESSION_COOKIE]);
    this.clearSession(res);
    return { ok: true };
  }

  // --- helpers ------------------------------------------------------------

  private parse<T>(schema: ZodType<T>, body: unknown): T {
    const result = schema.safeParse(body);
    if (!result.success) {
      throw new BadRequestException(
        problem(400, 'Invalid request', result.error.issues.map((i) => i.message).join('; ')),
      );
    }
    return result.data;
  }

  private cookieOptions(maxAgeMs: number): Record<string, unknown> {
    return {
      httpOnly: true,
      secure: this.env.nodeEnv === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: maxAgeMs,
    };
  }

  private setSession(res: CookieResponse, secret: string): void {
    res.cookie(SESSION_COOKIE, secret, this.cookieOptions(this.env.sessionTtlHours * 3_600_000));
  }

  private clearSession(res: CookieResponse): void {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  private setCeremony(res: CookieResponse, challengeId: string): void {
    res.cookie(CEREMONY_COOKIE, challengeId, this.cookieOptions(CEREMONY_MAX_AGE_MS));
  }

  private clearCeremony(res: CookieResponse): void {
    res.clearCookie(CEREMONY_COOKIE, { path: '/' });
  }
}
