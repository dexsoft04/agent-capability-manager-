import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeToml, readUserConfig } from '../core/config.mjs';
import { hash, normalizedInstruction } from '../core/plan.mjs';

const example = fileURLToPath(new URL('../examples/', import.meta.url));
export function demo(parent = os.tmpdir()) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(parent), 'acm-demo-'));
  const assets = path.join(root, 'assets');
  fs.cpSync(path.join(example, 'assets'), assets, { recursive: true });
  const workspaces = {};
  for (const [project, directory] of [['demogame', 'demogame'], ['demonotes', 'demonotes'], ['film', 'film']]) {
    const dir = path.join(root, directory);
    fs.mkdirSync(dir);
    workspaces[project] = [dir];
  }
  const policyPath = path.join(root, 'config.toml');
  const devicePath = path.join(root, 'device.toml');
  fs.writeFileSync(policyPath, fs.readFileSync(path.join(example, 'config.toml')), { mode: 0o600 });
  const known = readUserConfig(policyPath, 'policy').instructions;
  // These are the repository's known synthetic fixtures. Never auto-approve real asset changes this way.
  const instructionApprovals = Object.fromEntries(Object.entries(known).map(([id, { source }]) =>
    [id, hash(normalizedInstruction(fs.readFileSync(path.join(assets, source.path))))]));
  const config = { version: 1, id: 'demo', platform: process.platform, roots: { assets }, workspaces, engines: {}, orca: {},
    aliases: { 'demogame-main': workspaces.demogame[0] }, instructionApprovals };
  fs.writeFileSync(devicePath, encodeToml(config), { mode: 0o600 });
  return { root, policyPath, devicePath, workspaces, config };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { config: _, ...fixture } = demo();
  console.log(JSON.stringify(fixture, null, 2));
}
