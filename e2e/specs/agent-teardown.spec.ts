import { readFileSync, rmSync } from 'node:fs';
import { test } from '@playwright/test';
import { AGENT_STATE, type AgentState } from '../fixtures/agent-state';

// Teardown for the agent-setup project: kill the detached Per-Host Agent process
// GROUP (it spawned PTY children) and clean up the workspace + state file. Runs
// after every project that depends on agent-setup has finished.
test('agent-teardown: stop the agent and clean up', async () => {
  let state: AgentState;
  try {
    state = JSON.parse(readFileSync(AGENT_STATE, 'utf8')) as AgentState;
  } catch {
    return; // nothing was set up
  }

  try {
    // Negative pid → signal the whole process group (the agent + its PTY children).
    process.kill(-state.pid, 'SIGTERM');
  } catch {
    // already gone
  }
  if (!process.env.E2E_KEEP) {
    try {
      rmSync(state.workspaceRoot, { recursive: true, force: true });
    } catch {
      // best-effort
    }
    rmSync(AGENT_STATE, { force: true });
  }
});
