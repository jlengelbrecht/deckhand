import { WS_EVENT_NAMES } from '@deckhand/contracts';

// The brand design system + app shell land in Story 1.3. This stub proves the
// web app builds on React 19 + Vite and consumes shared types from
// @deckhand/contracts (never redefining them — AR-1).
export function App(): React.JSX.Element {
  return (
    <main>
      <h1>Deckhand</h1>
      <p>{WS_EVENT_NAMES.length} event types defined in the shared contract.</p>
    </main>
  );
}
