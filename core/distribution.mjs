import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defaultDevicePath, encodeToml, loadPolicy, readUserConfig, requireThat, validateDevice } from './config.mjs';
import { findSkills } from './native.mjs';
import { requireTrustedConfiguration } from './plan.mjs';

const transport = fileURLToPath(new URL('./asset-zip.py', import.meta.url));
const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const check = (condition, reason) => requireThat(condition, reason, 'DISTRIBUTION');
const stat = name => fs.lstatSync(name, { throwIfNoEntry: false });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sizeLimit = 64 * 1024 * 1024;
const write = (file, data) => fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });

function zip(action, input, output) {
  const result = spawnSync('/usr/bin/python3', ['-IBS', transport, action, input, output],
    { cwd: '/', timeout: 60000, env: { PATH: '/usr/bin:/bin' } });
  check(result.status === 0, 'Invalid asset tree or ZIP. Check the source, file types, links and size limits.');
}

function secureDir(dir, create) {
  if (dir === path.dirname(dir)) return;
  secureDir(path.dirname(dir), create);
  if (!stat(dir) && create) fs.mkdirSync(dir, { mode: 0o700 });
  const s = stat(dir);
  check(!s || (s.isDirectory() && [0, process.getuid()].includes(s.uid) &&
    (!(s.mode & 0o022) || (s.uid === 0 && (s.mode & 0o1000)))), 'Untrusted installation directory');
}

function treeHash(dir) {
  const hash = createHash('sha256');
  function walk(relative) {
    const entry = path.join(dir, relative), s = stat(entry);
    check(s && (s.isDirectory() || s.isSymbolicLink() || (s.isFile() && s.nlink === 1)), 'Invalid installed file');
    hash.update(JSON.stringify([relative, s.mode, s.isDirectory() ? null :
      s.isSymbolicLink() ? fs.readlinkSync(entry) : digest(fs.readFileSync(entry))]));
    if (s.isDirectory()) for (const name of fs.readdirSync(entry).sort()) walk(path.join(relative, name));
  }
  walk('');
  return hash.digest('hex');
}

async function acquire(source, archive, expect) {
  if (source.startsWith('https://')) {
    const url = new URL(source);
    check(!url.username && !url.password && !url.search && !url.hash && /^[a-f0-9]{64}$/.test(expect ?? ''),
      'HTTPS requires a pinned SHA-256 and a URL without credentials, query or fragment');
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
    check(response.ok && response.body, 'Download failed');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      check(size <= sizeLimit, 'ZIP exceeds size limit');
      chunks.push(chunk);
    }
    write(archive, Buffer.concat(chunks));
  } else {
    check(path.isAbsolute(source), 'Expected absolute asset path or HTTPS URL');
    const info = stat(source);
    if (info?.isDirectory()) zip('pack', source, archive);
    else {
      check(info?.isFile() && info.size <= sizeLimit, 'Missing or invalid archive');
      fs.copyFileSync(source, archive, fs.constants.COPYFILE_EXCL);
    }
  }
  const actual = digest(fs.readFileSync(archive));
  check(!expect || expect === actual, 'SHA-256 mismatch');
  return actual;
}

function verifyCandidate(root) {
  const { policy, profileFiles } = loadPolicy(path.join(root, 'acm/config.toml'));
  check(policy.version === 2, 'Expected assembly version 2');
  const referenced = new Set();
  for (const layer of [policy, ...Object.values(policy.acmProfiles ?? {})]) {
    for (const ids of Object.values(layer.skills ?? {})) for (const id of ids) referenced.add(id);
    for (const kind of ['rules', 'instructions']) {
      const name = layer[kind]?.file;
      if (name) check(stat(path.join(root, kind, name))?.isFile(), 'Missing rule or instruction reference');
    }
  }
  const externalSkills = [];
  const inventory = findSkills();
  for (const id of [...referenced].sort()) {
    const files = ['personal', 'third-party'].map(kind => path.join(root, 'skills', kind, id, 'SKILL.md'))
      .filter(file => stat(file));
    if (!files.length) externalSkills.push(id);
    else check(files.length === 1 && stat(files[0]).isFile() && inventory.nameOf(files[0]) === id,
      `Ambiguous or mismatched packaged skill: ${id}`);
  }
  return { policy, profiles: profileFiles.length, externalSkills };
}

function prepareBindings(root, installed, npx) {
  const roots = {};
  for (const [key, folder] of Object.entries({ rules: 'rules', instructions: 'instructions',
    'skills-personal': 'skills/personal', 'skills-third-party': 'skills/third-party', subagents: 'agents/codex' })) {
    if (stat(path.join(root, folder))?.isDirectory()) roots[key] = path.join(installed, folder);
  }
  for (const [kind, marker, value] of [
    ['mcp', '__ABSOLUTE_NPX__', npx],
    ['hooks', '__NATIVE_HOOK_SCRIPT__', path.join(installed, 'hooks/personal/session_start_audit.py')]
  ]) {
    const file = path.join(root, kind, 'codex/config.toml');
    if (!stat(file)) continue;
    let text = fs.readFileSync(file, 'utf8');
    if (text.includes(marker)) {
      if (!value) continue;
      check(/^\/[a-zA-Z0-9_./@+ -]+$/.test(value) && path.resolve(value) === value, 'Unsafe device binding');
      if (kind === 'mcp') {
        check(fs.statSync(value).isFile(), 'Missing npx executable');
        fs.accessSync(value, fs.constants.X_OK);
      } else check(stat(path.join(root, 'hooks/personal/session_start_audit.py'))?.isFile(), 'Missing audit script');
      text = text.replaceAll(marker, value);
    }
    const folder = path.join(root, 'bindings', kind);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    write(path.join(folder, 'config.toml'), text);
    readUserConfig(path.join(folder, 'config.toml'), kind);
    roots[kind] = path.join(installed, 'bindings', kind);
  }
  return roots;
}

function verifyLinkedSkills(home, installed, candidate) {
  const directory = path.join(home, '.agents/skills');
  if (!stat(directory)?.isDirectory()) return;
  for (const id of fs.readdirSync(directory)) {
    const file = path.join(directory, id);
    if (!stat(file)?.isSymbolicLink()) continue;
    const target = path.resolve(directory, fs.readlinkSync(file));
    for (const kind of ['personal', 'third-party']) {
      if (target !== path.join(installed, 'skills', kind, id)) continue;
      const next = path.join(candidate, 'skills', kind, id);
      const other = path.join(candidate, 'skills', kind === 'personal' ? 'third-party' : 'personal');
      const inventory = findSkills();
      inventory.scan(next, 'personal', false, new Set(), true);
      check(inventory.list.size === 1 && inventory.list.get(path.join(next, 'SKILL.md'))?.name === id &&
        (!stat(other) || !fs.readdirSync(other).some(name => name.toLowerCase() === id)),
        `Release would break linked skill: ${id}`);
    }
  }
}

function assertLink(file, target, required) {
  const entry = stat(file);
  check((!entry && !required) || (entry?.isSymbolicLink() && fs.readlinkSync(file) === target), 'Conflicting installation link');
}

export async function distribute(action, opts) {
  const home = process.env.HOME;
  check(process.platform === 'linux' && path.isAbsolute(home ?? '') && fs.realpathSync(home) === home, 'Expected Linux and a physical HOME');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-check-'));
  let lock, stage;
  try {
    const store = path.join(home, '.local/share/acm'), current = path.join(store, 'vault');
    const installed = path.join(current, '07_AI-Assets'), policyRoot = path.join(installed, 'acm');
    const link = path.join(home, '.agents/acm'), bin = path.join(home, '.local/bin/acm');
    const deviceFile = defaultDevicePath(path.join(link, 'config.toml'));
    const update = action === 'update', pack = action === 'pack';
    let before;
    if (!pack) {
      check(!process.env.ACM_CONFIG_DIR && !process.env.ACM_DEVICE_FILE, 'Use default installation paths without overrides');
      for (const dir of [store, path.dirname(deviceFile), path.dirname(link), path.dirname(bin)]) secureDir(dir, false);
      assertLink(link, policyRoot, update);
      assertLink(bin, cli, update);
      if (update) {
        check(stat(current)?.isDirectory() && stat(path.join(current, 'receipt.json'))?.isFile(), 'Missing installed release');
        before = JSON.parse(fs.readFileSync(path.join(current, 'receipt.json'), 'utf8'));
        check(treeHash(installed) === before.tree, 'Local assets changed. Preserve and reconcile them before updating.');
      } else check(!stat(current), 'Already installed. Use update.');
    }
    let source = opts.source ?? before?.source;
    check(source, 'Missing --source');
    if (!source.startsWith('https://')) source = path.resolve(source);
    check(!pack || stat(source)?.isDirectory(), 'Packing requires an asset directory');
    const archive = path.join(scratch, 'assets.zip');
    const sha256 = await acquire(source, archive, opts.expect);
    const candidate = path.join(scratch, '07_AI-Assets');
    zip('unpack', archive, candidate);
    const { policy, profiles, externalSkills } = verifyCandidate(candidate);
    if (pack) {
      check(opts.output, 'Missing --output');
      write(path.resolve(opts.output), fs.readFileSync(archive));
      return { sha256, profiles, externalSkills, output: path.resolve(opts.output) };
    }
    const npx = opts.npx ?? before?.npx;
    const roots = prepareBindings(candidate, installed, npx);
    verifyLinkedSkills(home, installed, candidate);
    const existing = stat(deviceFile);
    check(!existing || existing.isFile(), 'Invalid device file');
    const device = existing ? readUserConfig(deviceFile, 'device') : { version: 1, platform: 'linux', policyRoot, roots };
    check(device.policyRoot === policyRoot && (!update || existing), 'Missing or differently pinned device configuration');
    validateDevice(device, policy);
    if (existing) requireTrustedConfiguration(device, deviceFile);
    const unboundRoots = Object.keys(roots).filter(key => device.roots?.[key] !== roots[key]);
    for (const [key, dir] of Object.entries(device.roots ?? {})) {
      if (dir.startsWith(installed + path.sep)) check(stat(path.join(candidate, path.relative(installed, dir)))?.isDirectory(),
        `Release would remove a configured device root: ${key}`);
    }
    const tree = treeHash(candidate);
    const result = { sha256, profiles, externalSkills, policyRoot, deviceFile, previous: before?.sha256, unboundRoots, executionAllowed: false };
    if (opts['dry-run']) return { ...result, status: 'preview', roots };
    for (const dir of [store, path.dirname(deviceFile), path.dirname(link), path.dirname(bin)]) secureDir(dir, true);
    const guard = path.join(store, 'install.lock');
    write(guard, String(process.pid));
    lock = guard;
    check(update ? stat(current)?.isDirectory() && treeHash(installed) === before.tree : !stat(current), 'Installation changed during review');
    assertLink(link, policyRoot, update);
    assertLink(bin, cli, update);
    if (update) {
      const receipt = JSON.parse(fs.readFileSync(path.join(current, 'receipt.json'), 'utf8'));
      check(JSON.stringify(before) === JSON.stringify(receipt), 'Release changed during review');
      verifyLinkedSkills(home, installed, candidate);
    }
    if (before?.sha256 === sha256 && before.tree === tree && source === before.source) return { ...result, status: 'unchanged' };
    stage = fs.mkdtempSync(path.join(store, 'release-'));
    const stagedAssets = path.join(stage, '07_AI-Assets');
    zip('unpack', archive, stagedAssets);
    prepareBindings(stagedAssets, installed, npx);
    check(treeHash(stagedAssets) === tree, 'Staging verification failed');
    write(path.join(stage, 'receipt.json'), JSON.stringify({ source, sha256, tree, npx }));
    const created = [];
    try {
      if (!existing) { write(deviceFile, encodeToml(device)); created.push(deviceFile); }
      if (!stat(bin)) { fs.symlinkSync(cli, bin); created.push(bin); }
      if (!stat(link)) { fs.symlinkSync(policyRoot, link); created.push(link); }
      if (update) {
        const exchanged = spawnSync('/usr/bin/mv', ['--exchange', '--no-copy', '-T', '--', stage, current]);
        check(exchanged.status === 0, 'Atomic directory exchange unavailable. Previous version retained.');
      } else fs.renameSync(stage, current);
    } catch (error) {
      for (const file of created.reverse()) fs.unlinkSync(file);
      throw error;
    }
    const backup = update ? stage : undefined;
    stage = undefined;
    return { ...result, backup, status: update ? 'updated' : 'installed' };
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    if (lock) fs.unlinkSync(lock);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
