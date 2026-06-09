// Minimal type shim for noVNC (FR-8; Story 2.6). @novnc/novnc@1.7.0 ships no
// type declarations and exposes only the root specifier (its `exports` maps
// `@novnc/novnc` → `core/rfb.js`). We declare only the slice of the RFB API the
// desktop pane uses: construct against a target element + a WebSocket, the
// read-mostly `viewOnly` flag (UX-DR7), focus, and disconnect.
declare module '@novnc/novnc' {
  export interface RFBOptions {
    shared?: boolean;
    credentials?: { username?: string; password?: string; target?: string };
    wsProtocols?: string[];
  }

  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: RFBOptions);
    /** When true, pointer/key events are not sent to the server (read-mostly). */
    viewOnly: boolean;
    focusOnClick: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    focus(): void;
    blur(): void;
    disconnect(): void;
  }
}
