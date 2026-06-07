import 'reflect-metadata';
import {
  type ArgumentsHost,
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { problem } from './problem.js';
import { ProblemDetailsFilter } from './problem-details.filter.js';

function host(url = '/x'): {
  arg: ArgumentsHost;
  res: { headers: Record<string, string>; statusCode: number; body: string };
} {
  const res = {
    headers: {} as Record<string, string>,
    statusCode: 0,
    body: '',
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    send(body: string) {
      this.body = body;
    },
  };
  const req = { url, originalUrl: url };
  const arg = {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
  } as unknown as ArgumentsHost;
  return { arg, res };
}

describe('ProblemDetailsFilter', () => {
  const filter = new ProblemDetailsFilter();

  it('serves every error as application/problem+json with the request instance', () => {
    const { arg, res } = host('/api/v1/identity');
    filter.catch(new ForbiddenException(problem(403, 'Forbidden', 'out of scope')), arg);
    expect(res.headers['Content-Type']).toBe('application/problem+json');
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body)).toMatchObject({
      type: 'about:blank',
      title: 'Forbidden',
      status: 403,
      detail: 'out of scope',
      instance: '/api/v1/identity',
    });
  });

  it('maps a ZodError to a 400 with field-level detail (no values echoed)', () => {
    const { arg, res } = host('/auth/login/totp');
    let err: unknown;
    try {
      z.object({ code: z.string() }).parse({});
    } catch (e) {
      err = e;
    }
    filter.catch(err, arg);
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.title).toBe('Bad Request');
    expect(body.detail).toContain('code');
  });

  it('collapses an unexpected error to a bare 500, leaking no internals', () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { arg, res } = host();
    filter.catch(new Error('secret stack trace detail'), arg);
    expect(res.statusCode).toBe(500);
    const body = JSON.parse(res.body);
    expect(body.status).toBe(500);
    expect(body.title).toBe('Internal Server Error');
    expect(res.body).not.toContain('secret stack trace detail');
  });

  it('preserves a ready-made problem body (the health 503 path)', () => {
    const { arg, res } = host('/health');
    filter.catch(
      new ServiceUnavailableException(
        problem(503, 'Service Unavailable', 'Database is not reachable.'),
      ),
      arg,
    );
    const body = JSON.parse(res.body);
    expect(body.status).toBe(503);
    expect(body.detail).toBe('Database is not reachable.');
    expect(body.instance).toBe('/health');
  });
});
