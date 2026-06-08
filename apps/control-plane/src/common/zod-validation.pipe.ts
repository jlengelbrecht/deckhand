import { Injectable, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

/**
 * Validates a request payload against a `@deckhand/contracts` Zod schema (AR-1).
 * On failure it throws the raw `ZodError`, which the global
 * {@link ProblemDetailsFilter} renders as a uniform RFC 9457 400 — so request
 * validation and error formatting share one path. Used per-param:
 * `@Body(new ZodValidationPipe(schema))`. The contract schema is the single
 * source of truth — never hand-write a duplicate validator here.
 */
@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    return this.schema.parse(value);
  }
}
