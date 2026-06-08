// Shared ESLint flat-config preset for the Deckhand monorepo.
// Consumers: `import deckhand from '@deckhand/config/eslint';` then export it
// (optionally spread + add a package-local override).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import ssot from './ssot-rule.js';

/** Base preset applied to every workspace. */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/src/generated/**',
      '**/.turbo/**',
      '**/node_modules/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { '@deckhand/ssot': ssot },
    rules: {
      // AR-1 / AC5 — shared contract types live only in packages/contracts.
      '@deckhand/ssot/no-shared-type-redefinition': 'error',
    },
  },
);
