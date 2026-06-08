import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { ZodError, z } from 'zod';
import { ZodValidationPipe } from './zod-validation.pipe.js';

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(z.object({ code: z.string().regex(/^\d{6}$/) }));

  it('returns the parsed value on valid input', () => {
    expect(pipe.transform({ code: '123456' })).toEqual({ code: '123456' });
  });

  it('throws a ZodError on invalid input (for the global filter to render as 400)', () => {
    expect(() => pipe.transform({ code: 'nope' })).toThrow(ZodError);
    expect(() => pipe.transform({})).toThrow(ZodError);
  });
});
