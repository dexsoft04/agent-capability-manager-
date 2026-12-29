import fs from 'node:fs';
import { mac, posixHost, swapMacRelease } from './host.mjs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { codexDeviceBindings } from './codex-bindings.mjs';
import { fileURLToPath } from 'node:url';
import { defaultDevicePath, encodeToml, isLocalPath, loadPolicy, readUserConfig, requireThat, validateDevice } from './config.mjs';
import { findSkills } from './native-discovery.mjs';
import { skillModes } from './assembly.mjs';
import { requireTrustedConfiguration } from './plan.mjs';
import { installThirdPartySources, readThirdPartySources, skillSourcesFile } from './third-party-skills.mjs';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const check = (condition, reason) => requireThat(condition, reason, 'DISTRIBUTION');
const stat = name => fs.lstatSync(name, { throwIfNoEntry: false });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sizeLimit = 64 * 1024 * 1024;
const write = (file, data) => fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });

const windows = process.platform === 'win32';
const posixProgramLauncherDigest = '7250e3d134c2a39b3e9168f049c1a9275a16bc60db700ce74f8e5254fb324d2f';
const rootsToCopy = ['acm', 'rules', 'instructions', 'skills/personal', 'skills/third-party',
  'skills/references', 'agents', 'hooks', 'workflows', 'mcp'];
const excluded = /^(?:auth\.json|credentials\.json|device\.toml|id_rsa|id_ed25519|cookies|memory\.md|memories)$|\.(?:pem|key|p12|db|sqlite)$/i;

// Only visit explicitly managed roots. Never follow a source directory link.
function snapshot(source, target, references = {}, expanded = {}, { existingTarget = false } = {}) {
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
  collect(skillSourcesFile);
  check(files.has('acm/config.toml'), 'Missing acm/config.toml');
  const hash = createHash('sha256');
  if (existingTarget) check(stat(target)?.isDirectory() && !fs.readdirSync(target).length, 'Unexpected files in staging directory');
  else fs.mkdirSync(target, { mode: 0o700 });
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

function programFile(file, limit, executable = false) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    check(info.isFile() && info.nlink === 1 && info.uid === process.getuid() &&
      !(info.mode & 0o022) && (!executable || info.mode & 0o100) && info.size <= limit, 'Untrusted ACM program file');
    const data = fs.readFileSync(fd);
    check(data.length === info.size, 'ACM program file changed during review');
    return data;
  } finally { fs.closeSync(fd); }
}

function officialCommand(home) {
  const root = mac ? path.join(home, 'Library', 'Application Support', 'acm-program') :
    path.join(home, '.local', 'share', 'acm-program');
  const prefix = path.join(root, 'releases') + path.sep;
  if (!cli.startsWith(prefix)) return;
  const relative = path.relative(prefix, cli).split(path.sep);
  const [revision] = relative;
  check(relative.length === 3 && relative[1] === 'bin' && relative[2] === 'acm.mjs' &&
    /^[a-f0-9]{40}$/.test(revision), 'Unrecognized ACM program layout');
  const release = path.join(root, 'releases', revision);
  const launcher = path.join(root, 'bin', 'acm');
  const implementation = fileURLToPath(import.meta.url);
  for (const dir of [path.dirname(cli), path.dirname(launcher), path.dirname(implementation)]) secureDir(dir, false);
  check(programFile(path.join(root, 'format'), 64).toString() === 'acm-program-v1\n' &&
    programFile(path.join(root, 'current'), 64).toString() === revision + '\n',
  'The active ACM program changed or has an unrecognized format');
  check(digest(programFile(launcher, 4096, true)) === posixProgramLauncherDigest, 'Unknown ACM program launcher');
  const manifest = JSON.parse(programFile(path.join(release, 'release.json'), 128 * 1024).toString());
  check(manifest.revision === revision && manifest.platform === process.platform && manifest.arches?.includes(process.arch) &&
    manifest.files?.['bin/acm.mjs'] === digest(programFile(cli, 128 * 1024)) &&
    manifest.files?.['core/distribution.mjs'] === digest(programFile(implementation, 128 * 1024)),
  'ACM program does not match its installed release manifest');
  return launcher;
}

function checkCommand(file, required, home) {
  const info = stat(file);
  if (!windows) {
    if (info?.isSymbolicLink() && fs.readlinkSync(file) === cli) return false;
    const launcher = officialCommand(home);
    if (!launcher) {
      assertLink(file, cli, required);
      return false;
    }
    if (!info || (info.isSymbolicLink() && fs.readlinkSync(file) === launcher)) return true;
    const command = info.isFile() && programFile(file, 4096, true).toString();
    const quoted = "'" + launcher.replaceAll("'", "'\\''") + "'";
    const wrapper = target => '#!/bin/sh\nexec ' + target + ' "$@"\n';
    check(command === wrapper(quoted) || (/^[/\w.-]+$/.test(launcher) && command === wrapper(launcher)),
      'Conflicting installed ACM launcher');
    return true;
  }
  check((!info && !required) || (info?.isFile() && info.nlink === 1 &&
    fs.readFileSync(file, 'utf8') === commandText()), 'Conflicting ACM command');
  return false;
}

function secureDir(dir, create) {
  if (dir === path.dirname(dir)) return;
  secureDir(path.dirname(dir), create);
  if (!stat(dir) && create) fs.mkdirSync(dir, { mode: 0o700 });
  const s = stat(dir);
  check(!s || (s.isDirectory() && (windows || [0, process.getuid()].includes(s.uid) &&
    (!(s.mode & 0o022) || (s.uid === 0 && (s.mode & 0o1000))))), 'Untrusted installation directory');
}

function treeHash(dir, { receiptInRoot = false } = {}) {
  const hash = createHash('sha256');
  function walk(relative) {
    const entry = path.join(dir, relative), s = stat(entry);
    check(s && (s.isDirectory() || s.isSymbolicLink() || (s.isFile() && s.nlink === 1)), 'Invalid installed file');
    hash.update(JSON.stringify([relative, s.mode, s.isDirectory() ? null :
      s.isSymbolicLink() ? fs.readlinkSync(entry) : digest(fs.readFileSync(entry))]));
    if (s.isDirectory()) for (const name of fs.readdirSync(entry).sort()) {
      if (!relative && receiptInRoot && name === 'receipt.json') continue;
      walk(path.join(relative, name));
    }
  }
  walk('');
  return hash.digest('hex');
}

function verifyCandidate(root) {
  const { policy, profileFiles } = loadPolicy(path.join(root, 'acm/config.toml'), { allProfiles: true });
  check(policy.version === 2, 'Expected assembly version 2');
  const referenced = new Set();
  for (const layer of [policy, ...Object.values(policy.acmProfiles ?? {})]) {
    for (const mode of skillModes) for (const id of layer.skills?.[mode] ?? []) referenced.add(id);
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
  const { roots: nativeRoots, bindings, pendingBindings } = codexDeviceBindings(root, installed, npx);
  const roots = {};
  for (const [key, folder] of Object.entries({ rules: 'rules', instructions: 'instructions',
    'skills-personal': 'skills/personal', 'skills-third-party': 'skills/third-party' })) {
    if (stat(path.join(root, folder))?.isDirectory()) roots[key] = path.join(installed, folder);
  }
  Object.assign(roots, nativeRoots);
  for (const { kind, text } of bindings) {
    const folder = path.join(root, 'bindings', kind);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    write(path.join(folder, 'config.toml'), text);
    readUserConfig(path.join(folder, 'config.toml'), kind);
    roots[kind] = path.join(installed, 'bindings', kind);
  }
  return { roots, pendingBindings };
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
  const store = path.join(home, '.local/share/acm');
  const legacyRoot = path.join(store, 'vault');
  const flatRoot = path.join(store, 'assets');
  const legacy = Boolean(stat(legacyRoot));
  check(!legacy || !stat(flatRoot), 'Conflicting ACM asset installation roots');
  const current = legacy ? legacyRoot : flatRoot;
  const installed = legacy ? path.join(current, '07_AI-Assets') : current;
  const installedTreeHash = () => treeHash(installed, { receiptInRoot: !legacy });
  const installedReceipt = stat(path.join(current, 'receipt.json'));
  if (opts['third-party-only'] || action === 'install' && installedReceipt?.isFile()) {
    if (!opts['third-party-only']) {
      assertLink(path.join(home, '.agents/acm'), path.join(installed, 'acm'), true);
      check(stat(current)?.isDirectory() && stat(installed)?.isDirectory(), 'Installed asset tree is missing.');
    }
    check(!opts.npx, 'Third-party Skill installation does not use npx.');
    const source = localDirectory(opts.source ?? installed);
    const manifest = path.join(source, skillSourcesFile);
    const info = stat(manifest);
    check(info?.isFile() && info.size <= 256 * 1024, 'Missing or oversized third-party Skill source manifest.');
    const sha256 = digest(fs.readFileSync(manifest));
    const records = readThirdPartySources(source);
    check(records.length, 'No third-party Skill sources were declared.');
    const verifySource = opts['verify-source'];
    check(!verifySource || records.some(row => row.id === verifySource), 'No declaration for the requested verification target.');
    check(digest(fs.readFileSync(manifest)) === sha256, 'Source manifest changed during review.');
    check(!opts.expect || sha256 === opts.expect, 'Source manifest SHA-256 mismatch.');
    const dryRun = opts['dry-run'];
    return { source, sha256, status: dryRun ? 'preview' : 'complete',
      thirdPartySkills: installThirdPartySources(home, records, dryRun, verifySource) };
  }
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acm-check-'));
  let lock, stage;
  try {
    const policyRoot = path.join(installed, 'acm');
    const link = path.join(home, '.agents/acm'), bin = path.join(home, windows ? '.local/bin/acm.cmd' : '.local/bin/acm');
    const deviceFile = defaultDevicePath(path.join(link, 'config.toml'));
    const update = action === 'update';
    let before;
    check(!process.env.ACM_CONFIG_DIR && !process.env.ACM_DEVICE_FILE, 'Use default installation paths without overrides');
    for (const dir of [store, path.dirname(deviceFile), path.dirname(link), path.dirname(bin)]) secureDir(dir, false);
    assertLink(link, policyRoot, update);
    const programOwnsCommand = checkCommand(bin, update, home);
    if (update) {
      check(stat(current)?.isDirectory() && stat(path.join(current, 'receipt.json'))?.isFile(), 'Missing installed release');
      before = JSON.parse(fs.readFileSync(path.join(current, 'receipt.json'), 'utf8'));
      check(installedTreeHash() === before.tree, 'Local assets changed. Preserve and reconcile them before updating.');
    } else check(!stat(current), 'Already installed. Use update.');
    const source = localDirectory(opts.source ?? before?.source);
    const candidate = path.join(scratch, '07_AI-Assets');
    // Recover source link identities only from a verified, local release backup.
    let references = {};
    const expanded = {};
    const parent = path.dirname(source);
    const rollbackRoot = path.basename(source) === '07_AI-Assets' ? parent : source;
    if (windows && path.dirname(rollbackRoot) === store && /^release-[\w-]+-previous$/.test(path.basename(rollbackRoot))) {
      const receipt = path.join(rollbackRoot, 'receipt.json');
      check(stat(receipt)?.isFile(), 'Missing backup receipt');
      const saved = JSON.parse(fs.readFileSync(receipt, 'utf8'));
      check(treeHash(source, { receiptInRoot: rollbackRoot === source }) === saved.tree, 'Modified backup');
      references = saved.expanded ?? {};
    }
    const sha256 = snapshot(source, candidate, references, expanded);
    check(!opts.expect || sha256 === opts.expect, 'SHA-256 mismatch');
    const { policy, profiles, externalSkills } = verifyCandidate(candidate);
    const thirdPartySources = readThirdPartySources(candidate);
    const verifySource = opts['verify-source'];
    check(!verifySource || thirdPartySources.some(row => row.id === verifySource), 'No declaration for the requested verification target.');
    const npx = opts.npx ?? before?.npx;
    const { roots, pendingBindings } = prepareBindings(candidate, installed, npx);
    if (thirdPartySources.length && process.platform === 'linux') {
      roots['skills-third-party'] = path.join(home, '.agents', 'skill-library', 'third-party');
    }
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
    const result = { source, sha256, pendingBindings, profiles, externalSkills, policyRoot, deviceFile,
      previous: before?.sha256, unboundRoots, executionAllowed: false,
      thirdPartySkills: installThirdPartySources(home, thirdPartySources, true) };
    if (opts['dry-run']) return { ...result, status: 'preview', roots };
    for (const dir of [store, path.dirname(deviceFile), path.dirname(link), path.dirname(bin)]) secureDir(dir, true);
    const guard = path.join(store, 'install.lock');
    write(guard, String(process.pid));
    lock = guard;
    check(update ? stat(current)?.isDirectory() && installedTreeHash() === before.tree : !stat(current), 'Installation changed during review');
    assertLink(link, policyRoot, update);
    check(checkCommand(bin, update, home) === programOwnsCommand, 'ACM launcher layout changed during review');
    if (update) {
      const receipt = JSON.parse(fs.readFileSync(path.join(current, 'receipt.json'), 'utf8'));
      check(JSON.stringify(before) === JSON.stringify(receipt), 'Release changed during review');
      verifyLinkedSkills(home, installed, candidate);
    }
    result.thirdPartySkills = installThirdPartySources(home, thirdPartySources, false, verifySource);
    if (before?.sha256 === sha256 && before.tree === tree && source === before.source) return { ...result, status: 'unchanged' };
    stage = fs.mkdtempSync(path.join(store, 'release-'));
    const stagedAssets = legacy ? path.join(stage, '07_AI-Assets') : stage;
    check(snapshot(source, stagedAssets, references, {}, { existingTarget: !legacy }) === sha256, 'Source changed during installation');
    prepareBindings(stagedAssets, installed, npx);
    check(treeHash(stagedAssets) === tree, 'Staging verification failed');
    write(path.join(stage, 'receipt.json'), JSON.stringify({ source, sha256, tree, npx, ...(windows && { expanded }) }));
    const created = [];
    try {
      if (!existing) { write(deviceFile, encodeToml(device)); created.push(deviceFile); }
      if (!programOwnsCommand && !stat(bin)) {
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
    return { ...result, backup, ...(backup && { backupAssetRoot: legacy ? path.join(backup, '07_AI-Assets') : backup }),
      status: update ? 'updated' : 'installed' };
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    if (lock) fs.unlinkSync(lock);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
