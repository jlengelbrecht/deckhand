import deckhand from '@deckhand/config/eslint';

export default [
  ...deckhand,
  { ignores: ['src/generated/**'] },
  {
    // Node-run ESM utility scripts (e.g. deploy-time DB reconciliation).
    files: ['scripts/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { process: 'readonly', console: 'readonly', setTimeout: 'readonly' },
    },
  },
];
