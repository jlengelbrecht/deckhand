// Web-terminal stream control frames (FR-7, AR-7; Story 2.4). The interactive
// terminal rides a SEPARATE raw WebSocket (browser ⇄ Control-Plane relay ⇄
// Agent dial-back), NOT the JSON-RPC MCP channel — the architecture splits
// "control/status" (NestJS WS) from "terminal passthrough" (raw WS).
//
// On that raw socket the byte stream is the hot path: PTY data rides as BINARY
// frames with NO schema (zero parse overhead). Only the low-frequency CONTROL
// signals ride as TEXT frames, validated by the schemas below:
//   - browser → server: `resize` (from xterm's fit addon)
//   - server → browser: `attached` (drives the "reattached, live" SR announce)
//     and `exit` (the PTY ended).
import { z } from 'zod';

/** Hard bound on terminal dimensions — a sane ceiling, not a real terminal size. */
const MAX_TERMINAL_DIMENSION = 2000;

/**
 * Browser → server control. The only client control today is `resize`, emitted
 * by xterm's fit addon when the pane is laid out / the window changes. PTY input
 * is NOT a control frame — it rides as raw binary.
 */
export const terminalClientControlSchema = z.object({
  type: z.literal('resize'),
  cols: z.number().int().positive().max(MAX_TERMINAL_DIMENSION),
  rows: z.number().int().positive().max(MAX_TERMINAL_DIMENSION),
});
export type TerminalClientControl = z.infer<typeof terminalClientControlSchema>;

/**
 * Server → browser control. `attached` is sent once when the Agent's dial-back
 * is wired to the PTY: `reattached` is `true` when the session already had a
 * live buffer (a reconnect), which the web announces as "reattached, live"
 * (UX-DR22, AC2); `false` on a first attach. `exit` reports the PTY ending so
 * the browser stops input and shows a terminal-ended line.
 */
export const terminalServerControlSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('attached'), reattached: z.boolean() }),
  z.object({ type: z.literal('exit'), exitCode: z.number().int().nullable() }),
]);
export type TerminalServerControl = z.infer<typeof terminalServerControlSchema>;
