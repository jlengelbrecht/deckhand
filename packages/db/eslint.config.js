import deckhand from '@deckhand/config/eslint';

export default [
  ...deckhand,
  { ignores: ['src/generated/**'] },
];
