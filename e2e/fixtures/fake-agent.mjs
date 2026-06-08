#!/usr/bin/env node
// A deterministic stand-in for the real Coding-Agent command in e2e (Story 2.4).
// The Per-Host Agent spawns this UNDER a node-pty PTY (AGENT_CODING_AGENT_CMD), so
// it is the program the web terminal attaches to. It prints a known banner on
// start (so the terminal has assertable output + scrollback to replay on
// reattach), echoes each line back as `echo: <line>`, and exits on `exit`. Kept
// dependency-free and free of prompts/escape codes so terminal assertions are
// stable — unlike a real shell.
import process from 'node:process';

process.stdout.write('deckhand-fake-agent ready\r\n');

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
    process.stdout.write(`echo: ${line}\r\n`);
  }
});

// Keep the process alive on the PTY even with no input.
process.stdin.resume();
