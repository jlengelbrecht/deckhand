import deckhand from '@deckhand/config/eslint';

// packages/contracts is the ONE place shared contract types may be declared, so
// the SSOT rule is intentionally disabled here.
export default [
  ...deckhand,
  {
    files: ['**/*.{ts,tsx}'],
    rules: { '@deckhand/ssot/no-shared-type-redefinition': 'off' },
  },
];
