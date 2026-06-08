import 'vitest';
import type { AxeMatchers } from 'vitest-axe/matchers';

// vitest 3 no longer reads the legacy `Vi.Assertion` namespace that
// vitest-axe/extend-expect augments, so merge the axe matcher into vitest's
// Assertion directly. The `any` default must match vitest's own
// `Assertion<T = any>` for the interface-merge to be legal.
declare module 'vitest' {
  /* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars */
  interface Assertion<T = any> extends AxeMatchers {}
  interface AsymmetricMatchersContaining extends AxeMatchers {}
  /* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars */
}
