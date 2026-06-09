#!/usr/bin/env node
// A deterministic stand-in for the real Coding-Agent command in e2e (Story 2.4).
// The Per-Host Agent spawns this UNDER a node-pty PTY (AGENT_CODING_AGENT_CMD), so
// it is the program the web terminal attaches to. It prints a known banner on
// start (so the terminal has assertable output + scrollback to replay on
// reattach), echoes each line back as `echo: <line>`, and exits on `exit`. Kept
// dependency-free and free of prompts/escape codes so terminal assertions are
// stable — unlike a real shell.
//
// Story 2.5: a `gate:<Tool>:<arg>` line simulates a Coding-Agent `PreToolUse`
// hook firing — it runs the REAL bundled hook-bridge (resolved from
// `AGENT_HOOK_BRIDGE_CMD`, with the spawner-injected `DECKHAND_*` env) against a
// synthetic hook payload, exercising the full AR-17 path (bridge → Agent socket →
// `awaitApproval` → Control Plane → browser → resolve) without a real `claude`.
// It prints `gate-result#<seq>: allow|deny` (a monotonic per-call sequence number)
// so the terminal journey can wait for the FRESH result of THIS call — never match
// a stale `allow`/`deny` line from an earlier gate (critical for the always-allow
// re-run, which must prove a NEW auto-approval, not the prior approve's lingering line).
import process from 'node:process';
import { spawn } from 'node:child_process';

process.stdout.write('deckhand-fake-agent ready\r\n');

let gateSeq = 0;

function runGate(toolName, arg) {
  const seq = ++gateSeq;
  const cmd = process.env.AGENT_HOOK_BRIDGE_CMD;
  if (!cmd) {
    process.stdout.write(`gate-result#${seq}: deny (no bridge configured)\r\n`);
    return;
  }
  const [bin, ...args] = cmd.split(' ');
  // Mirror Claude Code's PreToolUse stdin contract; Bash carries `command`.
  const toolInput = toolName === 'Bash' ? { command: arg } : { file_path: arg };
  const payload = JSON.stringify({
    session_id: 'claude-fake',
    tool_name: toolName,
    tool_input: toolInput,
    cwd: process.cwd(),
    permission_mode: 'default',
  });
  const child = spawn(bin, args, { env: process.env });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => (out += d));
  child.on('close', () => {
    let decision = 'deny';
    try {
      decision = JSON.parse(out).hookSpecificOutput.permissionDecision;
    } catch {
      decision = 'deny';
    }
    process.stdout.write(`gate-result#${seq}: ${decision}\r\n`);
  });
  child.on('error', () => process.stdout.write(`gate-result#${seq}: deny (bridge error)\r\n`));
  child.stdin.end(`${payload}\n`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  // The PTY line discipline delivers a line on CR (Enter); split on CR or LF.
  let match;
  while ((match = /\r\n|\r|\n/.exec(buffer)) !== null) {
    const line = buffer.slice(0, match.index);
    buffer = buffer.slice(match.index + match[0].length);
    if (line.trim() === 'exit') {
      process.stdout.write('bye\r\n');
      process.exit(0);
    }
    const gate = /^gate:([^:]+):(.*)$/.exec(line.trim());
    if (gate) {
      runGate(gate[1], gate[2]);
      continue;
    }
    process.stdout.write(`echo: ${line}\r\n`);
  }
});

// Keep the process alive on the PTY even with no input.
process.stdin.resume();
