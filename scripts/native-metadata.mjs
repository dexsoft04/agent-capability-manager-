import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readUserConfig, requireThat, validateDevice } from '../core/config.mjs';
import { prepare, requireTrustedConfiguration } from '../core/plan.mjs';

// Uses locally supplied, already-reviewed device files and workspace registrations.
// Only filesystem metadata/allowlisted sources are inspected; no engine, account, or project code is run.
const policy = readUserConfig(fileURLToPath(new URL('../policies/codex-platform-migration.toml', import.meta.url)), 'policy');
const [localDevice] = process.argv.slice(2);
requireThat(localDevice && path.isAbsolute(localDevice), 'Usage: node scripts/native-metadata.mjs /absolute/local-device.toml');
const device = validateDevice(readUserConfig(localDevice, 'device'), policy, { platform: process.platform });
requireTrustedConfiguration(device, localDevice);
const ambient = { HOME: os.homedir(), ...(process.env.CODEX_HOME === undefined ? {} : { CODEX_HOME: process.env.CODEX_HOME }) };
for (const [project, workspaces] of Object.entries(device.workspaces)) {
  for (const [workspaceIndex, workspace] of workspaces.entries()) {
    for (const role of policy.roles) {
      const { view } = prepare(policy, device, { engine: 'codex', project, bot: 'terminal', role, workspace }, { ambient });
      const { status, retainedRules, matches, inventory, developerInstructions } = view.native;
      console.log(JSON.stringify({ project, workspaceIndex, role, status, retainedRules, matches, inventory, developerInstructions,
        approvals: view.instructions.fragments.map(({ id, approved }) => ({ id, approved })), issues: view.issues }));
    }
  }
}
