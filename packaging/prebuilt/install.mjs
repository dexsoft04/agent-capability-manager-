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
class InstallError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const requireThat = (condition, message, code = 'INSTALL_BLOCKED') => {
  if (!condition) throw new InstallError(code, message);
};

function installerHelp(args, { alias, helpOption, helpRequest, jsonOption, parameter, printHelp }) {
  const name = windows ? 'install.cmd' : 'install.sh';
  const entry = windows ? '.\\install.cmd' : './install.sh';
  const page = (action, summary, examples, { readOnly = false, parameters = [], aliases = [] } = {}) => ({
    name: action, summary, usage: [`${entry} ${action}${action === 'rollback' ? ' FULL_REVISION' : ''} [--help [--json]]`],
    parameters: [...parameters, helpOption, jsonOption], readOnly, requiresConfig: 'never',
    requiresKeyAuthorization: 'never', examples, aliases,
  });
  const commands = {
    install: page('install', 'Install or activate the release in this package (default action).', [entry, entry + ' install']),
    update: page('update', 'Install the new release from this package into an existing program root.', [entry + ' update']),
    status: page('status', 'Show the active and retained ACM program revisions.', [entry + ' status'], { readOnly: true }),
    rollback: page('rollback', 'Activate a retained program revision.', [entry + ' rollback ' + '0123456789abcdef'.repeat(2) + '01234567'], {
      parameters: [parameter('FULL_REVISION', 'positional', 'A previously installed 40-character source commit.', { required: true })],
    }),
    deactivate: page('deactivate', 'Remove the active revision pointer and retain the installed program.', [entry + ' deactivate']),
    uninstall: page('uninstall', 'Remove the verified user-level ACM program directory and its entry.', [entry + ' uninstall'],
      { aliases: [alias('clean'), alias('cleanup')] }),
  };
  const root = { name, summary: 'Install or manage the user-level ACM program.',
    usage: [`${entry} [install | update | status | rollback FULL_REVISION | deactivate | uninstall]`, entry + ' --help [--json]'],
    parameters: [helpOption, jsonOption], readOnly: false, requiresConfig: 'never', requiresKeyAuthorization: 'never',
    examples: [entry + ' --help --porcelain=v1', entry + ' status --help --json', entry + ' status --porcelain=v1'],
  };
  const exitCodes = [
    { code: 0, kind: 'success', description: 'Help or the operation completed.' },
    { code: 2, kind: 'usage', description: 'The action or its arguments are invalid (USAGE).' },
    { code: 2, kind: 'runtime', description: 'The package requires a compatible platform, Node.js and Python (INSTALL_RUNTIME).' },
    { code: 2, kind: 'blocked', description: 'Local state or a failed filesystem operation prevented completion.' },
  ];
  const help = helpRequest(args, root, commands, requireThat);
  if (help) printHelp(help, { root, commands, exitCodes });
}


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
  const { revision, version, files } = value;
  requireThat(typeof revision === 'string' && revisionPattern.test(revision) &&
    Object.hasOwn(files, 'bin/acm.mjs') && Object.hasOwn(files, 'package.json'),
  'Invalid ACM release manifest.');
  for (const [file, sha256] of Object.entries(files)) {
    requireThat(programFile.test(file) && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256),
      'Invalid program file in the ACM release manifest.');
  }
  if (version !== undefined) {
    requireThat(typeof version === 'string' && version.length > 0 &&
      version === JSON.parse(readFile(path.join(dir, 'package.json'))).version,
    'ACM release version does not match the packaged program.');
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
    'Package platform/architecture does not match Node.js: ' + process.platform + '/' + process.arch, 'INSTALL_RUNTIME');
  requireThat(windows || release.platform !== 'linux' || os.machine() === 'x86_64',
    'The Linux x64 package requires an x86_64 machine.', 'INSTALL_RUNTIME');
  requireThat(!windows || !process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITEW6432 === 'AMD64',
    'The Windows x64 package requires an x64 machine.', 'INSTALL_RUNTIME');
  requireThat((major > 22 || major === 22 && minor >= 15) &&
    (windows || typeof process.execve === 'function'), 'Node.js 22.15+ is required.', 'INSTALL_RUNTIME');
  const { pythonCommand } = await import('./program/core/host.mjs');
  const python = pythonCommand();
  const result = spawnSync(python, ['-IBS', '-c',
    'import sys, tomllib; assert sys.version_info >= (3, 11)'],
  { cwd: bundle, stdio: 'ignore', timeout: 10000 });
  requireThat(result.status === 0, 'ACM requires Python 3.11+ at ' + python + '.', 'INSTALL_RUNTIME');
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

function ensureDirectory(dir, writtenPaths) {
  if (missing(dir)) {
    fs.mkdirSync(dir, { mode: 0o700 });
    writtenPaths.push(dir);
  }
  trustedDirectory(dir);
}

const programPaths = (dir, files) => [
  dir, ...['bin', 'core', 'release.json', ...Object.keys(files)].sort().map(file => path.join(dir, file)),
];

function removablePaths({ root, marker, current, bin, entry, releases, lock, barrier, revision }, bundledLauncher) {
  const allowed = new Set([marker, lock, barrier]);
  for (const file of fs.readdirSync(root)) {
    const running = /^\.running-(\d+)-\d+$/.exec(file);
    if (!windows || !running) continue;
    const location = path.join(root, file);
    // A launcher that saw the cleanup barrier can remove its marker while
    // we enumerate the directory. All other markers are inspected before detaching.
    const state = fs.lstatSync(location, { throwIfNoEntry: false });
    if (!state) continue;
    requireThat(state.isFile(), 'Unexpected entry in the ACM program directory.');
    let active = true;
    try { process.kill(Number(running[1]), 0); } catch (error) { if (error.code === 'ESRCH') active = false; }
    requireThat(!active, 'ACM program instances are still running. Retry cleanup after they exit.');
    allowed.add(location);
  }
  if (revision !== null) allowed.add(current);
  if (!missing(bin)) {
    trustedDirectory(bin);
    const children = fs.readdirSync(bin);
    requireThat(children.length === 0 || children.length === 1 && children[0] === launcher,
      'Unexpected files in the ACM launcher directory.');
    allowed.add(bin);
    if (children.length) {
      requireThat(fs.lstatSync(entry).isFile() && fs.lstatSync(bundledLauncher).isFile() &&
        digest(entry) === digest(bundledLauncher), 'Existing launcher differs. It has been preserved.');
      allowed.add(entry);
    }
  }
  if (!missing(releases)) {
    trustedDirectory(releases);
    allowed.add(releases);
    for (const name of fs.readdirSync(releases)) {
      const dir = path.join(releases, name);
      requireThat(revisionPattern.test(name), 'Unexpected file in the ACM releases directory.');
      trustedDirectory(dir);
      const kept = metadata(dir);
      requireThat(kept.revision === name && kept.platform === process.platform && kept.arches.includes(process.arch),
        'Installed release does not match this device.');
      validateProgram(dir, kept.files);
      for (const file of programPaths(dir, kept.files)) allowed.add(file);
    }
  }
  requireThat(fs.readdirSync(root).every(name => allowed.has(path.join(root, name))),
    'Unexpected files in the ACM program root.');
  allowed.delete(lock);
  allowed.delete(barrier);
  return [root, ...[...allowed].sort()];
}

function checkRelease(dir, release) {
  trustedDirectory(dir);
  const installed = metadata(dir);
  requireThat(installed.revision === release.revision && installed.version === release.version && installed.platform === release.platform &&
    JSON.stringify(installed.arches) === JSON.stringify(release.arches) &&
    JSON.stringify(installed.files) === JSON.stringify(release.files), 'Existing ACM release differs from the package.');
  validateProgram(dir, installed.files);
}

async function main() {
  let args = process.argv.slice(2);
  const wantsHelp = args.includes('--help') || args.includes('-h');
  if (wantsHelp || args.some(arg => /^--porcelain(?:=|$)/.test(arg))) {
    const module = missing(path.join(bundle, 'program')) ? '../../core/cli-help.mjs' : './program/core/cli-help.mjs';
    const help = await import(module);
    args = help.normalizeOutputArgs(args, requireThat);
    if (wantsHelp) return installerHelp(args, help);
  }
  const commandArgs = args.filter(arg => arg !== '--json');
  const [requested = 'install', selected, ...extra] = commandArgs;
  const action = ['clean', 'cleanup'].includes(requested) ? 'uninstall' : requested;
  requireThat(!extra.length && args.length - commandArgs.length <= 1 &&
    ['install', 'update', 'status', 'rollback', 'deactivate', 'uninstall'].includes(action) &&
    (action === 'rollback' ? revisionPattern.test(selected ?? '') : selected === undefined),
  'Usage: install [install | update | status | rollback FULL_REVISION | deactivate | uninstall]', 'USAGE');
  const { parents, root } = installLocation();
  const current = path.join(root, 'current');
  const releases = path.join(root, 'releases');
  const bin = path.join(root, 'bin');
  const entry = path.join(bin, launcher);
  const marker = path.join(root, 'format');
  const bundledLauncher = path.join(bundle, launcher);
  const writtenPaths = [], removedPaths = [];
  const installing = action === 'install' || action === 'update';
  let release;
  if (installing) {
    requireThat(action !== 'update' || !missing(root), 'There is no ACM program installation to update.', 'INSTALL_NOT_FOUND');
    const source = path.join(bundle, 'program');
    release = metadata(source);
    validateProgram(source, release.files);
    await checkRuntime(release);
    for (const dir of parents) ensureDirectory(dir, writtenPaths);
    if (missing(root)) {
      ensureDirectory(root, writtenPaths);
      fs.writeFileSync(marker, 'acm-program-v1\n', { flag: 'wx', mode: 0o600 });
      writtenPaths.push(marker);
    }
  }
  const receipt = (active, previous, detached = false) => {
    let installed = [];
    if (!detached && !missing(releases)) {
      trustedDirectory(releases);
      installed = fs.readdirSync(releases).filter(name => revisionPattern.test(name)).sort();
    }
    let version;
    if (active) {
      const dir = path.join(releases, active);
      trustedDirectory(dir);
      version = metadata(dir).version ?? JSON.parse(readFile(path.join(dir, 'package.json'))).version;
    }
    return { action, active, version, previous, entry, releases: installed, writtenPaths, removedPaths,
      written: writtenPaths, removed: removedPaths };
  };
  const report = result => console.log(JSON.stringify(result, null, 2));
  const detached = root + '.cleanup';
  if (action === 'uninstall') requireThat(missing(detached),
    'An earlier cleanup is pending at ' + detached + '. Inspect that program directory before retrying.', 'INSTALL_IO');
  if (missing(root)) {
    requireThat(action !== 'rollback', 'There is no installed ACM release.', 'INSTALL_NOT_FOUND');
    return report(receipt(null, action === 'status' ? undefined : null));
  }
  for (const dir of [...parents, root]) trustedDirectory(dir);
  requireThat(readFile(marker) === 'acm-program-v1\n', 'The ACM program directory belongs to another installer.');
  const activeRevision = () => {
    if (missing(current)) return null;
    const active = readFile(current);
    requireThat(active.endsWith('\n') && revisionPattern.test(active.slice(0, -1)), 'Invalid active ACM revision.');
    return active.slice(0, -1);
  };
  if (action === 'status') return report(receipt(activeRevision()));

  const lock = path.join(root, '.install-lock');
  requireThat(missing(lock), 'An ACM program install is already in progress.');
  fs.mkdirSync(lock, { mode: 0o700 });
  let stage;
  let pending;
  let pendingEntry;
  let retired = false;
  const barrier = path.join(root, '.cleanup-lock');
  let guarded = false;
  let active;
  let previous;
  let result;
  try {
    previous = activeRevision();
    if (action === 'deactivate') {
      if (previous) {
        fs.unlinkSync(current);
        removedPaths.push(current);
      }
      active = null;
    } else if (action === 'uninstall') {
      fs.mkdirSync(barrier, { mode: 0o700 });
      guarded = true;
      const paths = removablePaths({ root, marker, current, bin, entry, releases, lock, barrier, revision: previous }, bundledLauncher);
      // Move the verified tree with its lock before removing it. A concurrent
      // installer may then use the original path without being deleted here.
      fs.renameSync(root, detached);
      retired = true;
      try {
        fs.rmSync(detached, { recursive: true });
      } catch {
        throw new InstallError('INSTALL_IO', 'Could not fully remove the detached program directory: ' + detached);
      }
      removedPaths.push(...paths);
      active = null;
    } else {
      if (installing) {
        ensureDirectory(releases, writtenPaths);
        ensureDirectory(bin, writtenPaths);
      }
      const target = path.join(releases, release?.revision ?? selected);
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
          if (!windows) for (const directory of ['bin', 'core']) fs.chmodSync(path.join(stage, directory), 0o700);
          fs.renameSync(stage, target);
          stage = undefined;
          writtenPaths.push(...programPaths(target, release.files));
        } else {
          checkRelease(target, release);
        }
        if (!hasEntry) {
          pendingEntry = path.join(bin, '.launcher-' + randomUUID());
          fs.copyFileSync(bundledLauncher, pendingEntry, fs.constants.COPYFILE_EXCL);
          requireThat(digest(pendingEntry) === launcherDigest, 'Package launcher changed during installation.');
          if (!windows) fs.chmodSync(pendingEntry, 0o755);
          fs.linkSync(pendingEntry, entry);
          writtenPaths.push(entry);
        }
      } else {
        requireThat(!missing(target), 'Requested rollback revision is not installed.', 'INSTALL_NOT_FOUND');
        trustedDirectory(target);
        const kept = metadata(target);
        requireThat(kept.revision === selected && kept.platform === process.platform &&
          kept.arches.includes(process.arch), 'Requested rollback revision does not match this device.');
        validateProgram(target, kept.files);
        requireThat(hasEntry, 'Installed launcher is missing.');
      }
      active = path.basename(target);
      if (previous !== active) {
        pending = path.join(root, '.active-' + randomUUID());
        fs.writeFileSync(pending, active + '\n', { flag: 'wx', mode: 0o600 });
        fs.renameSync(pending, current);
        pending = undefined;
        writtenPaths.push(current);
      }
    }
    // A new install at the original location after a detach is another operation.
    result = receipt(active, previous, retired);
  } finally {
    if (pendingEntry) fs.rmSync(pendingEntry, { force: true });
    if (pending) fs.rmSync(pending, { force: true });
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    if (!retired) {
      if (guarded) fs.rmdirSync(barrier);
      fs.rmdirSync(lock);
    }
  }
  report(result);
}

try {
  await main();
} catch (error) {
  const safe = error instanceof InstallError ? error :
    new InstallError('INSTALL_IO', 'Local installer I/O or package verification failed.');
  console.error(JSON.stringify({ error: { code: safe.code, message: safe.message } }));
  process.exitCode = 2;
}
