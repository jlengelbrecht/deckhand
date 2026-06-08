import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { ZodError } from 'zod';
import type { ProblemDetails } from '@deckhand/contracts';
import { problem } from './problem.js';

// Minimal Express response/request shapes — avoids a hard dependency on
// @types/express here (the platform is platform-express).
interface ResponseLike {
  setHeader(name: string, value: string): void;
  status(code: number): ResponseLike;
  send(body: string): void;
}
interface RequestLike {
  url?: string;
  originalUrl?: string;
}

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

const PROBLEM_MEDIA_TYPE = 'application/problem+json';

/**
 * Global exception filter (AR-4, AC1). Converts every error — Zod validation
 * failures, Nest HttpExceptions, and unexpected throws — into a single RFC 9457
 * problem-details envelope served as `application/problem+json`, uniform across
 * the whole Secure API. No stack traces or internals are ever leaked (NFR-1):
 * unexpected errors collapse to a bare 500. Handlers/guards that already throw a
 * `problem()` body have it preserved verbatim (instance stamped).
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemDetails');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<ResponseLike>();
    const req = http.getRequest<RequestLike>();
    const instance = req.originalUrl ?? req.url;

    const body = this.toProblem(exception, instance);
    res.setHeader('Content-Type', PROBLEM_MEDIA_TYPE);
    res.status(body.status).send(JSON.stringify(body));
  }

  private toProblem(exception: unknown, instance?: string): ProblemDetails {
    if (exception instanceof ZodError) {
      const detail = exception.issues
        .map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`)
        .join('; ');
      return stampInstance(problem(400, TITLES[400] ?? 'Bad Request', detail), instance);
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      // A guard/service/handler that threw a ready-made RFC 9457 body via
      // problem() — preserve it (incl. its vetted `detail`), only stamp instance.
      if (isProblemShape(response)) {
        return stampInstance({ ...(response as ProblemDetails) }, instance);
      }
      // Otherwise synthesize from the status title ONLY — never echo a
      // framework/library exception message (NFR-1: no internals leaked). Our
      // own client-facing detail always rides a problem() body (handled above).
      return stampInstance(problem(status, TITLES[status] ?? exception.name), instance);
    }

    // Unexpected — log server-side, return a bare 500 (never leak internals).
    this.logger.error(
      'Unhandled exception',
      exception instanceof Error ? exception.stack : String(exception),
    );
    return stampInstance(problem(500, TITLES[500] ?? 'Internal Server Error'), instance);
  }
}

function stampInstance(p: ProblemDetails, instance?: string): ProblemDetails {
  return instance ? { ...p, instance } : p;
}

function isProblemShape(value: unknown): value is ProblemDetails {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.type === 'string' && typeof v.title === 'string' && typeof v.status === 'number';
}
