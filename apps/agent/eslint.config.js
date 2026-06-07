import deckhand from '@deckhand/config/eslint';

// Trust edge (AR-7): the agent must never import Control-Plane internals — it
// shares only @deckhand/contracts.
export default [
  ...deckhand,
  {
    files: ['**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['@deckhand/control-plane', '@deckhand/control-plane/*'] },
      ],
    },
  },
];
