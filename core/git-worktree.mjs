import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { requireThat } from './config.mjs';

const reject = (condition, reason) => requireThat(condition, `Git linked worktree ${reason}`, 'NATIVE_UNSUPPORTED');
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const cleanLine = (value) => typeof value === 'string' && value.length > 0 && !/[\0-\x1f\x7f]/.test(value);
const inside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
};
const gitEnv = { PATH: '/usr/bin:/bin', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' };

function owned(file, directory) {
  for (let current = file; ; current = path.dirname(current)) {
    const entry = stat(current);
    const subject = current === file;
    const sticky = !subject && entry?.isDirectory() && (entry.mode & 0o1000);
    reject(entry && (subject && !directory ? entry.isFile() && entry.nlink === 1 : entry.isDirectory()) &&
      (entry.uid === 0 || entry.uid === process.getuid()), 'contains a redirected, missing, or unsupported metadata path');
    reject(!(entry.mode & 0o022) || sticky,
      `has a shared-writable metadata path (${JSON.stringify(current)}, mode ${(entry.mode & 0o777).toString(8)})`);
    if (current === path.dirname(current)) break;
  }
}

function readMetadata(file, addStamp) {
  owned(file, false);
  addStamp(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const buffer = Buffer.alloc(4097);
    const count = fs.readSync(fd, buffer, 0, buffer.length);
    const line = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count)).replace(/\r?\n$/, '');
    reject(count < buffer.length && cleanLine(line), 'contains unsupported Git pointer text');
    return line;
  } finally { fs.closeSync(fd); }
}

function gitRead(args, cwd) {
  const result = spawnSync('/usr/bin/git', args, { cwd, env: gitEnv, encoding: 'utf8', timeout: 1500, maxBuffer: 64 * 1024 });
  reject(result.status === 0, 'could not be verified using Git read-only commands');
  return result.stdout;
}

export function verifyLinkedWorktree(workspace, pointers, ambient, addStamp) {
  reject(process.platform === 'linux' && pointers.length === 1, 'layout or platform is unsupported');
  const allowedGitEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' };
  reject(Object.keys(ambient).every(key => !key.startsWith('GIT_') || ambient[key] === '' || ambient[key] === allowedGitEnv[key]),
    'contains an alternate Git discovery environment');
  const [pointer] = pointers;
  const checkout = path.dirname(pointer);
  const line = readMetadata(pointer, addStamp);
  reject(line.startsWith('gitdir: ') && cleanLine(line.slice(8)), 'does not have a standard Git pointer');
  const gitDir = path.resolve(checkout, line.slice(8));
  const worktrees = path.dirname(gitDir);
  const common = path.dirname(worktrees);
  const primary = path.dirname(common);
  reject(path.basename(common) === '.git' && path.basename(worktrees) === 'worktrees' && primary !== checkout,
    'is not a standard sibling checkout attachment');
  reject(!inside(primary, checkout) && !inside(checkout, primary), 'has overlapping primary and linked checkouts');
  owned(gitDir, true);
  addStamp(gitDir);
  addStamp(common);
  reject(readMetadata(path.join(gitDir, 'commondir'), addStamp) === '../..', 'redirects the shared configuration directory');
  const reverse = readMetadata(path.join(gitDir, 'gitdir'), addStamp);
  reject(path.resolve(gitDir, reverse) === pointer, 'is not the reciprocal registration of this checkout');
  for (const directory of [gitDir, common]) {
    const head = readMetadata(path.join(directory, 'HEAD'), addStamp);
    reject(/^(?:ref: refs\/[^ ]+|[a-f0-9]{40}|[a-f0-9]{64})$/.test(head), 'contains an unsupported HEAD');
  }
  for (const directory of ['objects', 'refs']) owned(path.join(common, directory), true);
  const config = path.join(common, 'config');
  owned(config, false);
  addStamp(config);
  const localConfig = path.join(gitDir, 'config.worktree');
  reject(!stat(localConfig), 'has unsupported worktree-local Git configuration');
  addStamp(localConfig);
  const keys = gitRead(['config', '--no-includes', '--file', config, '--name-only', '--null', '--list'], checkout).split('\0');
  reject(!keys.some(key => /^(?:include\.|includeif\.|core\.worktree$|extensions\.(?:worktreeconfig|refstorage)$)/i.test(key)),
    'has an alternate or included repository configuration');
  const resolved = gitRead(['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir',
    '--is-inside-work-tree'], workspace).trimEnd().split('\n');
  reject(resolved.length === 4 && resolved[0] === checkout && resolved[1] === gitDir && resolved[2] === common && resolved[3] === 'true',
    'does not match the checkout and configuration reported by Git');
  return primary;
}
