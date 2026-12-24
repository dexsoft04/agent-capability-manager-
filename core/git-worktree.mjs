import fs from 'node:fs';
import path from 'node:path';
import { requireThat } from './config.mjs';

const reject = (condition, reason) => requireThat(condition, `Git linked worktree ${reason}`, 'NATIVE_UNSUPPORTED');
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const cleanLine = (value) => value.length > 0 && value === value.trim() && !/[\0-\x1f\x7f]/.test(value);
const inside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
};
function physicalDirectory(dir) {
  reject(stat(dir)?.isDirectory() && fs.realpathSync(dir) === dir, 'contains a redirected or missing metadata directory');
}

function readMetadata(file, addStamp) {
  const entry = stat(file);
  reject(entry?.isFile() && fs.realpathSync(file) === file, 'contains a redirected or missing metadata file');
  addStamp(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const identity = () => {
      const current = fs.fstatSync(fd);
      return current.dev === entry.dev && current.ino === entry.ino && current.ctimeMs === entry.ctimeMs;
    };
    reject(identity(), 'metadata changed while opening');
    const buffer = Buffer.alloc(4097);
    const count = fs.readSync(fd, buffer, 0, buffer.length);
    const line = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count)).replace(/\r?\n$/, '');
    reject(identity() && count === entry.size && count < buffer.length && cleanLine(line), 'contains changed or unsupported Git pointer text');
    return line;
  } finally { fs.closeSync(fd); }
}

// Find the second project boundary for the collision checks only. Like Codex's
// filesystem discovery, this needs the registration pointers, not Git config.
// The pointers cannot authorize project code or expand ACM's trusted sources.
export function linkedWorktreeBoundary(workspace, pointers, ambient, addStamp) {
  reject(process.platform === 'linux' && pointers.length === 1, 'layout or platform is unsupported');
  const allowedGitEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' };
  reject(Object.keys(ambient).every(key => !key.startsWith('GIT_') || ambient[key] === '' || ambient[key] === allowedGitEnv[key]),
    'contains an alternate Git discovery environment');
  const [pointer] = pointers;
  const checkout = path.dirname(pointer);
  reject(inside(checkout, workspace), 'does not contain the selected working directory');
  addStamp(workspace);
  const line = readMetadata(pointer, addStamp);
  reject(line.startsWith('gitdir: ') && cleanLine(line.slice(8)), 'does not have a standard Git pointer');
  const forward = line.slice(8);
  const gitDir = path.resolve(checkout, forward);
  const worktrees = path.dirname(gitDir);
  const common = path.dirname(worktrees);
  const primary = path.dirname(common);
  reject(path.basename(common) === '.git' && path.basename(worktrees) === 'worktrees' && primary !== checkout,
    'is not a standard sibling checkout attachment');
  reject(!inside(primary, checkout) && !inside(checkout, primary), 'has overlapping primary and linked checkouts');
  physicalDirectory(gitDir);
  reject(fs.realpathSync.native(path.isAbsolute(forward) ? forward : `${checkout}/${forward}`) === gitDir,
    'redirects the linked metadata directory');
  addStamp(gitDir);
  addStamp(common);
  reject(readMetadata(path.join(gitDir, 'commondir'), addStamp) === '../..', 'redirects the shared configuration directory');
  const reverse = readMetadata(path.join(gitDir, 'gitdir'), addStamp);
  const original = path.isAbsolute(reverse) ? reverse : `${gitDir}/${reverse}`;
  reject(path.resolve(original) === pointer && fs.realpathSync.native(original) === pointer,
    'is not the reciprocal registration of this checkout');
  for (const directory of [gitDir, common]) {
    const head = readMetadata(path.join(directory, 'HEAD'), addStamp);
    reject(/^(?:ref: refs\/[^ ]+|[a-f0-9]{40}|[a-f0-9]{64})$/.test(head), 'contains an unsupported HEAD');
  }
  for (const directory of ['objects', 'refs']) physicalDirectory(path.join(common, directory));
  return primary;
}
