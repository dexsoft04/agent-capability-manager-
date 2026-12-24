import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const bundle = path.dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
const launcher = windows ? 'acm.exe' : 'acm';
const revisionPattern = /^[a-f0-9]{40}$/;
const programFile = /^(?:bin\/acm\.mjs|core\/[\w-]+\.(?:mjs|py)|package\.json)$/;
const missing = file => !fs.lstatSync(file, { throwIfNoEntry: false });
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const requireThat = (condition, message) => {
  if (!condition) throw new Error(message);
};

function trustedDirectory(dir) {
  const entry = fs.lstatSync(dir);
  requireThat(entry.isDirectory() &&
    (windows || (entry.uid === process.getuid() && !(entry.mode & 0o022))),
  'An install directory is linked, owned by another user or writable by others: ' + dir);
}

function readFile(file) {
  requireThat(fs.lstatSync(file).isFile(), 'Expected a regular file: ' + file);
  return fs.readFileSync(file, 'utf8');
}

function metadata(dir) {
  const value = JSON.parse(readFile(path.join(dir, 'release.json')));
  const { revision, files } = value;
  requireThat(typeof revision === 'string' && revisionPattern.test(revision) &&
    Object.hasOwn(files, 'bin/acm.mjs') && Object.hasOwn(files, 'package.json'),
  'Invalid ACM release manifest.');
  for (const [file, sha256] of Object.entries(files)) {
    requireThat(programFile.test(file) && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256),
      'Invalid program file in the ACM release manifest.');
  }
  return value;
}

function validateProgram(dir, files) {
  for (const folder of ['bin', 'core']) {
    requireThat(fs.lstatSync(path.join(dir, folder)).isDirectory(), 'Invalid release directory: ' + folder);
  }
  for (const [name, sha256] of Object.entries(files)) {
    const file = path.join(dir, name);
    requireThat(fs.lstatSync(file).isFile() && digest(file) === sha256, 'Program file failed verification: ' + name);
  }
  const contents = fs.readdirSync(dir, { recursive: true }).map(file => file.split(path.sep).join('/'));
  const expected = new Set(['bin', 'core', 'release.json', ...Object.keys(files)]);
  requireThat(contents.length === expected.size && contents.every(file => expected.has(file)),
    'Unexpected files in the ACM program directory.');
}

async function checkRuntime(release) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  requireThat(release.platform === process.platform && release.arches.includes(process.arch),
    'Package platform/architecture does not match Node.js: ' + process.platform + '/' + process.arch);
  requireThat(windows || release.platform !== 'linux' || os.machine() === 'x86_64',
    'The Linux x64 package requires an x86_64 machine.');
  requireThat(!windows || !process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITEW6432 === 'AMD64',
    'The Windows x64 package requires an x64 machine.');
  requireThat((major > 22 || major === 22 && minor >= 15) &&
    (windows || typeof process.execve === 'function'), 'Node.js 22.15+ is required.');
  const { pythonCommand } = await import('./program/core/host.mjs');
  const python = pythonCommand();
  const result = spawnSync(python, ['-IBS', '-c',
    'import sys, tomllib; assert sys.version_info >= (3, 11)'],
  { cwd: bundle, stdio: 'ignore', timeout: 10000 });
  requireThat(result.status === 0, 'ACM requires Python 3.11+ at ' + python + '.');
}

function installLocation() {
  const base = windows ? process.env.LOCALAPPDATA : os.homedir();
  requireThat(typeof base === 'string' && path.isAbsolute(base) &&
    (!windows || /^[A-Za-z]:\\$/.test(path.parse(base).root)), 'ACM requires a local user install directory.');
  const relative = windows ? [] : process.platform === 'darwin' ? ['Library', 'Application Support'] : ['.local', 'share'];
  const parents = [fs.realpathSync(base)];
  for (const segment of relative) parents.push(path.join(parents.at(-1), segment));
  return { parents, root: path.join(parents.at(-1), 'acm-program') };
}

function ensureDirectory(dir) {
  if (missing(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  trustedDirectory(dir);
}

function checkRelease(dir, release) {
  trustedDirectory(dir);
  const installed = metadata(dir);
  requireThat(installed.revision === release.revision && installed.platform === release.platform &&
    JSON.stringify(installed.arches) === JSON.stringify(release.arches) &&
    JSON.stringify(installed.files) === JSON.stringify(release.files), 'Existing ACM release differs from the package.');
  validateProgram(dir, installed.files);
}

async function main() {
  const [action = 'install', selected, ...extra] = process.argv.slice(2);
  const actions = ['install', 'update', 'status', 'rollback', 'deactivate', ...(windows ? ['clean'] : [])];
  const usage = `Usage: install [${actions.map(name => name === 'rollback' ? 'rollback FULL_REVISION' : name).join(' | ')}]`;
  if ((action === '--help' || action === '-h') && selected === undefined) {
    return console.log(JSON.stringify({ usage, install: 'Creates the dedicated user program root, release, entry and current pointer.',
      update: 'Adds a version and updates current in the same program root.', rollback: 'Updates current only.',
      ...(windows && { clean: 'Removes the dedicated program root after active program instances exit.' }),
      root: windows ? '%LOCALAPPDATA%\\acm-program' : 'See the platform program root in the package guide.',
      entry: windows ? 'bin\\acm.exe' : 'bin/acm', revisions: 'releases/<revision>', pointer: 'current' }, null, 2));
  }
  requireThat(!extra.length && actions.includes(action) &&
    (action === 'rollback' ? revisionPattern.test(selected ?? '') : selected === undefined), usage);
  const { parents, root } = installLocation();
  const current = path.join(root, 'current');
  const releases = path.join(root, 'releases');
  const bin = path.join(root, 'bin');
  const entry = path.join(bin, launcher);
  const marker = path.join(root, 'format');
  const installing = action === 'install' || action === 'update';
  const written = [], removed = [];
  let release;
  if (installing) {
    const source = path.join(bundle, 'program');
    release = metadata(source);
    validateProgram(source, release.files);
    await checkRuntime(release);
    for (const dir of parents) {
      if (missing(dir)) written.push(dir);
      ensureDirectory(dir);
    }
    if (missing(root)) {
      requireThat(action !== 'update', 'There is no ACM program installation to update.');
      fs.mkdirSync(root, { mode: 0o700 });
      fs.writeFileSync(marker, 'acm-program-v1\n', { flag: 'wx', mode: 0o600 });
      written.push(root, marker);
    }
  }
  const report = (active, previous) => {
    let installed = [];
    if (!missing(releases)) {
      trustedDirectory(releases);
      installed = fs.readdirSync(releases).filter(name => revisionPattern.test(name)).sort();
    }
    console.log(JSON.stringify({ action, active, previous, entry, releases: installed, written, removed }, null, 2));
  };
  if (action === 'clean') return cleanProgram(root, report, removed);
  if (missing(root)) {
    requireThat(action !== 'rollback', 'There is no installed ACM release.');
    return report(null);
  }
  for (const dir of [...parents, root]) trustedDirectory(dir);
  requireThat(readFile(marker) === 'acm-program-v1\n', 'The ACM program directory belongs to another installer.');
  const activeRevision = () => {
    if (missing(current)) return null;
    const active = readFile(current);
    requireThat(active.endsWith('\n') && revisionPattern.test(active.slice(0, -1)), 'Invalid active ACM revision.');
    return active.slice(0, -1);
  };
  if (action === 'status') return report(activeRevision());

  const lock = path.join(root, '.install-lock');
  requireThat(missing(lock), 'An ACM program install is already in progress.');
  fs.mkdirSync(lock, { mode: 0o700 });
  let stage;
  let pending;
  let pendingEntry;
  try {
    const previous = activeRevision();
    if (action === 'deactivate') {
      if (previous) {
        fs.unlinkSync(current);
        removed.push(current);
      }
      return report(null, previous);
    }
    for (const dir of [releases, bin]) if (missing(dir)) written.push(dir);
    ensureDirectory(releases);
    ensureDirectory(bin);
    const target = path.join(releases, release?.revision ?? selected);
    const bundledLauncher = path.join(bundle, launcher);
    requireThat(fs.lstatSync(bundledLauncher).isFile(), 'Package launcher is missing or linked.');
    const launcherDigest = digest(bundledLauncher);
    const hasEntry = !missing(entry);
    if (hasEntry) {
      requireThat(fs.lstatSync(entry).isFile() && digest(entry) === launcherDigest,
        'Existing launcher differs. It has been preserved.');
    }
    if (installing) {
      if (missing(target)) {
        stage = fs.mkdtempSync(path.join(releases, '.stage-'));
        fs.cpSync(path.join(bundle, 'program'), stage, { recursive: true, force: false, errorOnExist: true });
        checkRelease(stage, release);
        fs.renameSync(stage, target);
        stage = undefined;
        written.push(target, ...fs.readdirSync(target, { recursive: true }).map(file => path.join(target, file)));
      } else {
        checkRelease(target, release);
      }
      if (!hasEntry) {
        pendingEntry = path.join(bin, '.launcher-' + randomUUID());
        fs.copyFileSync(bundledLauncher, pendingEntry, fs.constants.COPYFILE_EXCL);
        requireThat(digest(pendingEntry) === launcherDigest, 'Package launcher changed during installation.');
        if (!windows) fs.chmodSync(pendingEntry, 0o755);
        fs.linkSync(pendingEntry, entry);
        written.push(entry);
      }
    } else {
      requireThat(!missing(target), 'Requested rollback revision is not installed.');
      trustedDirectory(target);
      const kept = metadata(target);
      requireThat(kept.revision === selected && kept.platform === process.platform &&
        kept.arches.includes(process.arch), 'Requested rollback revision does not match this device.');
      validateProgram(target, kept.files);
      requireThat(hasEntry, 'Installed launcher is missing.');
    }
    const active = path.basename(target);
    if (previous !== active) {
      pending = path.join(root, '.active-' + randomUUID());
      fs.writeFileSync(pending, active + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(pending, current);
      pending = undefined;
      written.push(current);
    }
    report(active, previous);
  } finally {
    if (pendingEntry) fs.rmSync(pendingEntry, { force: true });
    if (pending) fs.rmSync(pending, { force: true });
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    fs.rmdirSync(lock);
  }
}

function cleanProgram(root, report, removed) {
  const detached = root + '.cleanup';
  const marker = location => path.join(location, 'format');
  const verifyOwnership = location => {
    trustedDirectory(location);
    requireThat(readFile(marker(location)) === 'acm-program-v1\n', 'The ACM program directory belongs to another installer.');
  };
  requireThat(missing(detached), `An earlier cleanup is pending at ${detached}; inspect that program directory before retrying.`);
  if (missing(root)) return report(null);
  verifyOwnership(root);
  const lock = path.join(root, '.install-lock');
  const barrier = path.join(root, '.cleanup-lock');
  fs.mkdirSync(lock);
  let guarded = false, moved = false;
  try {
    fs.mkdirSync(barrier);
    guarded = true;
    const files = fs.readdirSync(root);
    for (const file of files) {
      if (['format', 'current', 'bin', 'releases', '.install-lock', '.cleanup-lock'].includes(file)) continue;
      const running = /^\.running-(\d+)-\d+$/.exec(file);
      requireThat(running && fs.lstatSync(path.join(root, file)).isFile(), `Unexpected entry in the ACM program directory: ${file}`);
      let active = true;
      try { process.kill(Number(running[1]), 0); } catch (error) { if (error.code === 'ESRCH') active = false; }
      requireThat(!active, 'ACM program instances are still running. Retry cleanup after they exit.');
    }
    const bin = path.join(root, 'bin');
    if (!missing(bin)) {
      trustedDirectory(bin);
      const entries = fs.readdirSync(bin);
      requireThat(!entries.length || entries.length === 1 && entries[0] === launcher &&
        fs.lstatSync(path.join(bin, launcher)).isFile() && digest(path.join(bin, launcher)) === digest(path.join(bundle, launcher)),
      'The ACM launcher is not owned by this installer.');
    }
    const releases = path.join(root, 'releases');
    if (!missing(releases)) {
      trustedDirectory(releases);
      for (const revision of fs.readdirSync(releases)) {
        requireThat(revisionPattern.test(revision), 'An unknown entry exists in the ACM release directory.');
        const release = path.join(releases, revision);
        trustedDirectory(release);
        const manifest = metadata(release);
        requireThat(manifest.revision === revision, 'The ACM release directory has an inconsistent identity.');
        validateProgram(release, manifest.files);
      }
    }
    const pointer = path.join(root, 'current');
    const previous = missing(pointer) ? null : readFile(pointer).trim();
    requireThat(previous === null || revisionPattern.test(previous), 'The active ACM revision is invalid.');
    const paths = fs.readdirSync(root, { recursive: true }).filter(file => !['.install-lock', '.cleanup-lock'].includes(file));
    fs.renameSync(root, detached);
    moved = true;
    fs.rmSync(detached, { recursive: true });
    removed.push(root, ...paths.map(file => path.join(root, file)));
    return report(null, previous);
  } finally {
    if (!moved) {
      if (guarded) fs.rmdirSync(barrier);
      fs.rmdirSync(lock);
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(JSON.stringify({ error: { message: error.message } }));
  process.exitCode = 2;
}
