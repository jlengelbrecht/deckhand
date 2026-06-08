import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Shared on-disk handoff between the agent-setup project (writes), the terminal
// project (reads host/project ids), and agent-teardown (reads the pid to kill).
const here = resolve(fileURLToPath(import.meta.url), '..');
export const AGENT_STATE = resolve(here, '..', '.auth', 'agent.json');

export interface AgentState {
  hostId: string;
  projectId: string;
  pid: number;
  workspaceRoot: string;
}
