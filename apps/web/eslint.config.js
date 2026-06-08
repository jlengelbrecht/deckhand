import deckhand from '@deckhand/config/eslint';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';

// Web app extends the shared preset (TS + SSOT rule) with the accessibility and
// React-hooks rule sets — the lint half of the WCAG 2.2 AA floor (AC4).
export default [
  ...deckhand,
  { ...jsxA11y.flatConfigs.recommended, files: ['**/*.{ts,tsx}'] },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
];
