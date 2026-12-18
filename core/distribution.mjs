import fs from 'node:fs';
import { mac, posixHost, swapMacRelease } from './host.mjs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defaultDevicePath, encodeToml, isLocalPath, loadPolicy, readUserConfig, requireThat, validateDevice } from './config.mjs';
import { findSkills } from './native.mjs';
import { requireTrustedConfiguration } from './plan.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const check = (condition, reason) => requireThat(condition, reason, 'DISTRIBUTION');
const stat = name => fs.lstatSync(name, { throwIfNoEntry: false });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sizeLimit = 64 * 1024 * 1024;
const write = (file, data) => fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });

const windows = process.platform === 'win32';
const rootsToCopy = ['acm', 'rules', 'instructions', 'skills/personal', 'skills/third-party',
  'skills/references', 'agents', 'hooks', 'workflows', 'mcp'];
const excluded = /^(?:auth\.json|credentials\.json|device\.toml|id_rsa|id_ed25519|cookies|memory\.md|memories)$|\.(?:pem|key|p12|db|sqlite)$/i;

// Only visit explicitly managed roots. Never follow a source directory link.
function snapshot(source, target, references = {}, expanded = {}) {
  const files = new Map(), names = new Set();
  let total = 0, entries = 0;
  function collect(relative) {
    const file = path.join(source, relative);
    const info = stat(file);
    if (!info) return;
    check(++entries <= 24000 && !names.has(relative.toLowerCase()), 'Too many entries or conflicting names');
    names.add(relative.toLowerCase());
    if (info.isDirectory()) {
      check(fs.realpathSync(file) === file, 'Unexpected directory redirect');
      for (const name of fs.readdirSync(file).sort()) {
        if (name.startsWith('.') || ['node_modules', '__pycache__'].includes(name) || /\.(?:log|pyc)$/.test(name)) continue;
        check(!excluded.test(name) && !/[\x00-\x1f\x7f\\:]/.test(name), 'Unexpected file in asset directory');
        collect(relative + '/' + name);
      }
      return;
    }
    check(!rootsToCopy.includes(relative) && (!relative.startsWith('acm/') ||
      relative === 'acm/config.toml' || /^acm\/profiles\/[^/]+\.toml$/.test(relative)), 'Invalid asset path');
    check(files.size < 12000 && (total += info.size) <= sizeLimit, 'Asset directory exceeds limits');
    const restored = Object.hasOwn(references, relative);
    if (info.isSymbolicLink() || restored) {
      if (restored) check(windows && relative.startsWith('skills/') && info.isFile() && info.nlink === 1 &&
        fs.realpathSync(file) === file, 'Invalid restored reference');
      const link = restored ? references[relative] : fs.readlinkSync(file).split(path.sep).join('/');
      check(typeof link === 'string', 'Invalid reference path');
      const dest = path.posix.join(path.posix.dirname(relative), link);
      check(!/^[\\/]|[:\\]/.test(link) && /^(skills|agents)\//.test(relative) &&
        relative.split('/')[0] === dest.split('/')[0] && path.posix.relative(path.posix.dirname(relative), dest) === link,
        'Invalid asset link');
      files.set(relative, { link, dest, restored });
    } else {
      check(info.isFile() && info.nlink === 1, 'Unsupported asset file');
      files.set(relative, { mode: info.mode & 0o111 ? 0o700 : 0o600, info });
    }
  }
  const skills = stat(path.join(source, 'skills'));
  check(!skills || skills.isDirectory(), 'Invalid skill directory');
  for (const name of rootsToCopy) collect(name);
  check(files.has('acm/config.toml'), 'Missing acm/config.toml');
  const hash = createHash('sha256');
  fs.mkdirSync(target, { mode: 0o700 });
  for (const [name, entry] of files) {
    const out = path.join(target, name);
    fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
    if (entry.link) {
      check(files.get(entry.dest)?.info, 'Asset link must point directly to a selected file');
      hash.update(JSON.stringify([name, 'link', entry.link]));
      // Windows resolves a relative link through the discovery junction against
      // the user directory. Copy only the validated snapshot target below.
      if (windows && name.startsWith('skills/')) {
        expanded[name] = entry.link;
        if (!entry.restored) check((total += files.get(entry.dest).info.size) <= sizeLimit, 'Expanded skill references exceed limits');
      } else fs.symlinkSync(entry.link, out, 'file');
    } else {
      const file = path.join(source, name);
      check(fs.realpathSync(file) === file, 'Asset file redirected');
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const s = fs.fstatSync(fd);
        check(s.isFile() && s.dev === entry.info.dev && s.ino === entry.info.ino &&
          s.size === entry.info.size && s.nlink === 1, 'Asset changed during snapshot');
        const bytes = fs.readFileSync(fd);
        check(bytes.length === s.size, 'Asset size changed during snapshot');
        hash.update(JSON.stringify([name, 'file', digest(bytes)]));
        fs.writeFileSync(out, bytes, { flag: 'wx', mode: entry.mode });
      } finally { fs.closeSync(fd); }
    }
  }
  if (windows) for (const [name, entry] of files) {
    if (!entry.link || !name.startsWith('skills/')) continue;
    const original = path.join(target, entry.dest);
    if (entry.restored) check(fs.readFileSync(path.join(source, name)).equals(fs.readFileSync(original)), 'Modified backup reference');
    fs.copyFileSync(original, path.join(target, name), fs.constants.COPYFILE_EXCL);
  }
  return hash.digest('hex');
}

function localDirectory(value) {
  check(typeof value === 'string' && value && !/^(?:[a-z][\w+.-]*:\/\/|[\\/]{2})/i.test(value),
    'Expected a local asset directory');
  const dir = path.resolve(value);
  check(isLocalPath(dir, process.platform) && stat(dir)?.isDirectory() && fs.realpathSync(dir) === dir,
    'Expected a physical local asset directory');
  return dir;
}

function commandText() {
  check(!/[\r\n"%!]/.test(cli + process.execPath), 'Unsafe launcher path');
  return '@echo off\r\n"' + process.execPath + '" "' + cli + '" %*\r\n';
}

function checkCommand(file, required) {
  if (!windows) return assertLink(file, cli, required);
  const info = stat(file);
  check((!info && !required) || (info?.isFile() && info.nlink === 1 &&
    fs.readFileSync(file, 'utf8') === commandText()), 'Conflicting ACM command');
}

function secureDir(dir, create) {
  if (dir === path.dirname(dir)) return;
  secureDir(path.dirname(dir), create);
  if (!stat(dir) && create) fs.mkdirSync(dir, { mode: 0o700 });
  const s = stat(dir);
  check(!s || (s.isDirectory() && (windows || [0, process.getuid()].includes(s.uid) &&
    (!(s.mode & 0o022) || (s.uid === 0 && (s.mode & 0o1000))))), 'Untrusted installation directory');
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

function windowsBinding(file, kind, value, marker) {
  const source = readUserConfig(file, kind);
  check(isLocalPath(value, 'win32') && path.resolve(value) === value, 'Invalid Windows binding');
  if (kind === 'mcp') {
    // Resolve the local npm launcher to argv. Never execute a cmd/bat shim.
    check(path.basename(value).toLowerCase() === 'npx.cmd' && stat(value)?.isFile(), 'Expected local npx.cmd');
    const node = path.join(path.dirname(value), 'node.exe');
    const entry = path.join(path.dirname(value), 'node_modules/npm/bin/npx-cli.js');
    check(stat(node)?.isFile() && stat(entry)?.isFile(), 'Missing local node.exe or npx-cli.js');
    for (const server of Object.values(source.mcp_servers ?? {})) {
      if (server.command !== marker) continue;
      check(!server.args || Array.isArray(server.args), 'Invalid npx arguments');
      server.command = node;
      server.args = [entry, ...(server.args ?? [])];
    }
  } else {
    const python = spawnSync('python.exe', ['-IBS', '-c', 'import sys; print(sys.executable)'],
      { cwd: path.parse(file).root, encoding: 'utf8', windowsHide: true, timeout: 3000 });
    const interpreter = python.stdout?.trim();
    if (python.status !== 0 || !isLocalPath(interpreter, 'win32') || !fs.statSync(interpreter).isFile() ||
      !/^[a-z]:[\\A-Za-z0-9_.-]+$/i.test(interpreter) || !/^[a-z]:[\\A-Za-z0-9_. -]+$/i.test(value)) return null;
    for (const groups of Object.values(source.hooks ?? {})) for (const group of groups) {
      for (const row of group.hooks) if (row.command === 'python3 "' + marker + '"') {
        row.command = (interpreter + ' "' + value + '"').replaceAll('\\', '/');
      }
    }
  }
  const result = encodeToml(source);
  check(!result.includes(marker), 'Unsupported Windows binding template');
  return result;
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
    if (windows && text.includes(marker)) {
      if (!value) continue;
      if (kind === 'hooks') check(stat(path.join(root, 'hooks/personal/session_start_audit.py'))?.isFile(), 'Missing audit script');
      text = windowsBinding(file, kind, value, marker);
      if (!text) continue;
    } else if (text.includes(marker)) {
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

export function distribute(action, opts) {
  check(['install', 'update'].includes(action), 'Unknown installation action');
  const home = windows ? process.env.USERPROFILE : process.env.HOME;
  check((windows || posixHost) && isLocalPath(home, process.platform) && fs.realpathSync(home) === home, 'Expected Linux, macOS or Windows with a physical home directory');
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-check-'));
  let lock, stage;
  try {
    const store = path.join(home, '.local/share/acm'), current = path.join(store, 'vault');
    const installed = path.join(current, '07_AI-Assets'), policyRoot = path.join(installed, 'acm');
    const link = path.join(home, '.agents/acm'), bin = path.join(home, windows ? '.local/bin/acm.cmd' : '.local/bin/acm');
    const deviceFile = defaultDevicePath(path.join(link, 'config.toml'));
    const update = action === 'update';
    let before;
    check(!process.env.ACM_CONFIG_DIR && !process.env.ACM_DEVICE_FILE, 'Use default installation paths without overrides');
    for (const dir of [store, path.dirname(deviceFile), path.dirname(link), path.dirname(bin)]) secureDir(dir, false);
    assertLink(link, policyRoot, update);
    checkCommand(bin, update);
    if (update) {
      check(stat(current)?.isDirectory() && stat(path.join(current, 'receipt.json'))?.isFile(), 'Missing installed release');
      before = JSON.parse(fs.readFileSync(path.join(current, 'receipt.json'), 'utf8'));
      check(treeHash(installed) === before.tree, 'Local assets changed. Preserve and reconcile them before updating.');
    } else check(!stat(current), 'Already installed. Use update.');
    const source = localDirectory(opts.source ?? before?.source);
    const candidate = path.join(scratch, '07_AI-Assets');
    // Recover source link identities only from a verified, local release backup.
    let references = {};
    const expanded = {};
    const parent = path.dirname(source);
    if (windows && path.dirname(parent) === store && /^release-[\w-]+-previous$/.test(path.basename(parent)) &&
        path.basename(source) === '07_AI-Assets') {
      const receipt = path.join(parent, 'receipt.json');
      check(stat(receipt)?.isFile(), 'Missing backup receipt');
      const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      check(treeHash(source) === saved.tree, 'Modified backup');
      references = saved.expanded ?? {};
    }
    const sha256 = snapshot(source, candidate, references, expanded);
    check(!opts.expect || sha256 === opts.expect, 'SHA-256 mismatch');
    const { policy, profiles, externalSkills } = verifyCandidate(candidate);
    const npx = opts.npx ?? before?.npx;
    const roots = prepareBindings(candidate, installed, npx);
    verifyLinkedSkills(home, installed, candidate);
    const existing = stat(deviceFile);
    check(!existing || existing.isFile(), 'Invalid device file');
    const device = existing ? readUserConfig(deviceFile, 'device') : { version: 1, platform: process.platform, policyRoot, roots };
    check(device.policyRoot === policyRoot && (!update || existing), 'Missing or differently pinned device configuration');
    validateDevice(device, policy, { platform: process.platform });
    if (existing) requireTrustedConfiguration(device, deviceFile);
    const unboundRoots = Object.keys(roots).filter(key => device.roots?.[key] !== roots[key]);
    for (const [key, dir] of Object.entries(device.roots ?? {})) {
      if (dir.startsWith(installed + path.sep)) check(stat(path.join(candidate, path.relative(installed, dir)))?.isDirectory(),
        `Release would remove a configured device root: ${key}`);
    }
    const tree = treeHash(candidate);
    const pendingBindings = ['hooks', 'mcp'].filter(kind => !roots[kind] && stat(path.join(candidate, kind, 'codex/config.toml')));
    const result = { source, sha256, pendingBindings, profiles, externalSkills, policyRoot, deviceFile, previous: before?.sha256, unboundRoots, executionAllowed: false };
    if (opts['dry-run']) return { ...result, status: 'preview', roots };
    for (const dir of [store, path.dirname(deviceFile), path.dirname(link), path.dirname(bin)]) secureDir(dir, true);
    const guard = path.join(store, 'install.lock');
    write(guard, String(process.pid));
    lock = guard;
    check(update ? stat(current)?.isDirectory() && treeHash(installed) === before.tree : !stat(current), 'Installation changed during review');
    assertLink(link, policyRoot, update);
    checkCommand(bin, update);
    if (update) {
      const receipt = JSON.parse(fs.readFileSync(path.join(current, 'receipt.json'), 'utf8'));
      check(JSON.stringify(before) === JSON.stringify(receipt), 'Release changed during review');
      verifyLinkedSkills(home, installed, candidate);
    }
    if (before?.sha256 === sha256 && before.tree === tree && source === before.source) return { ...result, status: 'unchanged' };
    stage = fs.mkdtempSync(path.join(store, 'release-'));
    const stagedAssets = path.join(stage, '07_AI-Assets');
    check(snapshot(source, stagedAssets, references) === sha256, 'Source changed during installation');
    prepareBindings(stagedAssets, installed, npx);
    check(treeHash(stagedAssets) === tree, 'Staging verification failed');
    write(path.join(stage, 'receipt.json'), JSON.stringify({ source, sha256, tree, npx, ...(windows && { expanded }) }));
    const created = [];
    try {
      if (!existing) { write(deviceFile, encodeToml(device)); created.push(deviceFile); }
      if (!stat(bin)) {
        if (windows) write(bin, commandText());
        else fs.symlinkSync(cli, bin);
        created.push(bin);
      }
      if (!stat(link)) { fs.symlinkSync(policyRoot, link, windows ? 'junction' : 'dir'); created.push(link); }
      if (update && windows) {
        const saved = stage + '-previous';
        fs.renameSync(current, saved);
        try { fs.renameSync(stage, current); }
        catch (error) {
          fs.renameSync(saved, current);
          throw error;
        }
        stage = saved;
      } else if (update) {
        const previous = fs.statSync(current, { bigint: true });
        const exchanged = mac ? swapMacRelease(stage, current) :
          spawnSync('/usr/bin/mv', ['--exchange', '--no-copy', '-T', '--', stage, current]);
        // A helper may exit after the swap but before reporting success.
        // Never clean up a stage that now holds the previous installation.
        if (exchanged.status !== 0) {
          const saved = fs.statSync(stage, { bigint: true, throwIfNoEntry: false });
          if (saved?.dev !== previous.dev || saved.ino !== previous.ino) {
            check(false, 'Atomic directory exchange unavailable. Previous version retained.');
          }
        }
      } else fs.renameSync(stage, current);
    } catch (error) {
      for (const file of created.reverse()) {
        if (windows && file === link) fs.rmdirSync(file);
        else fs.unlinkSync(file);
      }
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
