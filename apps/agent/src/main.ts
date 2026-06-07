import { pathToFileURL } from 'node:url';
import { MCP_TOOLS, id } from '@deckhand/contracts';

// The Per-Host Agent shares ONLY @deckhand/contracts (trust edge, AR-7). It
// dials OUT to the Control Plane over MCP — the outbound transport + MCP server
// land in Story 2.1. This stub proves the agent builds against the shared
// contract alone.
export function describeAgent(): { sessionId: string; tools: readonly string[] } {
  return {
    sessionId: id.session.generate(),
    tools: MCP_TOOLS,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(describeAgent()));
}
