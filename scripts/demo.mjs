import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, normalizedInstruction } from '../core/plan.mjs';

const example = fileURLToPath(new URL('../examples/', import.meta.url));
export function demo(parent = os.tmpdir()) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(parent), 'acm-demo-'));
  const assets = path.join(root, 'assets');
  fs.cpSync(path.join(example, 'assets'), assets, { recursive: true });
  const workspaces = {};
  for (const [project, directory] of [['mcbeam', 'microbeam'], ['notebook', 'notebook'], ['film', 'film']]) {
    const dir = path.join(root, directory);
    fs.mkdirSync(dir);
    workspaces[project] = [dir];
  }
  const policyPath = path.join(root, 'policy.json');
  const devicePath = path.join(root, 'demo.device.local.json');
  fs.writeFileSync(policyPath, fs.readFileSync(path.join(example, 'policy.json')), { mode: 0o600 });
  const known = JSON.parse(fs.readFileSync(policyPath, 'utf8')).instructions;
  // These are the repository's known synthetic fixtures. Never auto-approve real asset changes this way.
  const instructionApprovals = Object.fromEntries(Object.entries(known).map(([id, { source }]) =>
    [id, hash(normalizedInstruction(fs.readFileSync(path.join(assets, source.path))))]));
  const config = { version: 1, id: 'demo', platform: process.platform, roots: { assets }, workspaces, engines: {}, orca: {},
    aliases: { 'mcbeam-main': workspaces.mcbeam[0] }, instructionApprovals };
  fs.writeFileSync(devicePath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return { root, policyPath, devicePath, workspaces, config };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { config: _, ...fixture } = demo();
  console.log(JSON.stringify(fixture, null, 2));
}
