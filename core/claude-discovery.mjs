import fs from 'node:fs';
import path from 'node:path';
import { own, requireThat } from './config.mjs';
import { parentDirs } from './native-discovery.mjs';

export const verifiedClaudeDiscoveryVersion = '2.1.358';

const check = (condition, reason) => requireThat(condition, reason, 'CLAUDE_DISCOVERY');
const gitRedirects = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_CEILING_DIRECTORIES',
  'GIT_CONFIG', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS'];
const redirectOptions = ['--worktree', '-w', '--add-dir', '--cwd', '--resume', '-r', '--continue', '-c',
  '--from-pr', '--teleport', '--remote', '--bg', '--background', '--desktop', '--cloud'];

export function claudeHasOption(argv = [], names) {
  const end = argv.indexOf('--');
  return argv.slice(0, end < 0 ? undefined : end).some(arg =>
    names.some(name => arg === name || arg.startsWith(name + '=') || name.length === 2 && arg.startsWith(name) && !arg.startsWith('--')));
}

function linkedMain(snapshot, git, boundedFile) {
  const reason = 'Claude linked worktree metadata does not identify a reciprocal standard main checkout.';
  const pointer = file => {
    const st = snapshot.inspect(file);
    check(st?.isFile() && st.uid === process.getuid() && !(st.mode & 0o002), reason);
    const value = new TextDecoder('utf-8', { fatal: true }).decode(boundedFile(file, 4096)).replace(/\r?\n$/, '');
    check(value && !/[\r\n\0]/.test(value), reason);
    return value;
  };
  check(process.platform === 'linux', 'Claude linked worktree discovery has only been verified on Linux.');
  const header = /^gitdir: (.+)$/.exec(pointer(git));
  check(header, reason);
  const registration = path.resolve(path.dirname(git), header[1]);
  const registry = path.dirname(registration);
  const common = path.dirname(registry);
  check(path.basename(registry) === 'worktrees' && path.basename(common) === '.git', reason);
  for (const dir of [registration, registry, common]) {
    const stat = snapshot.inspect(dir);
    check(stat?.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o002), reason);
  }
  check(path.resolve(registration, pointer(path.join(registration, 'gitdir'))) === git &&
    path.resolve(registration, pointer(path.join(registration, 'commondir'))) === common, reason);
  return path.dirname(common);
}

export function claudeDiscovery(snapshot, boundedFile, root, workspace, ambient, argv = []) {
  check(!ambient.CLAUDE_CONFIG_DIR, 'Claude config-directory override has no verified discovery contract.');
  check(!snapshot.inspect('/etc/claude-code'), 'Claude managed settings may change native discovery.');
  check(!gitRedirects.some(key => own(ambient, key)) && !claudeHasOption(argv, redirectOptions),
    'Native options or Git environment may change the Claude discovery scope.');
  check(snapshot.inspect(root)?.isDirectory() !== false, 'Claude user discovery root is not a directory.');
  const dirs = parentDirs(workspace);
  let main;
  let linkedRoot;
  let checkoutDirs = dirs;
  for (const [index, dir] of dirs.entries()) {
    const git = path.join(dir, '.git');
    const st = snapshot.inspect(git);
    if (!st) continue;
    check(st.isFile() || st.isDirectory(), 'Claude Git discovery source is unsupported.');
    if (st.isFile()) {
      main = linkedMain(snapshot, git, boundedFile);
      linkedRoot = dir;
      checkoutDirs = dirs.slice(0, index + 1);
    }
    break;
  }
  const mainDirs = main ? parentDirs(path.join(main, path.relative(linkedRoot, workspace))) : [];
  const configDirs = [...new Set([...dirs, ...mainDirs])];
  for (const dir of configDirs) {
    check(snapshot.inspect(path.join(dir, '.claude'))?.isDirectory() !== false,
      'Claude project discovery root is not a directory.');
  }
  const settings = new Set([path.join(root, 'settings.json'),
    ...configDirs.flatMap(dir => ['settings.json', 'settings.local.json'].map(file => path.join(dir, '.claude', file)))]);
  return { checkoutDirs, mainDirs, main, configDirs, settings: [...settings] };
}

export function claudeMcpSources(snapshot, boundedFile, readShape, root, home, workspace, ambient, argv, version) {
  const { checkoutDirs, mainDirs, configDirs, main, settings } = claudeDiscovery(snapshot, boundedFile, root, workspace, ambient, argv);
  check(!main || version === undefined || version() === verifiedClaudeDiscoveryVersion,
    'The active Claude version has no verified linked-worktree MCP discovery contract.');
  for (const file of settings) readShape(snapshot, file);
  const ids = value => Object.keys(value ?? {});
  // Claude 2.1.358 discovers .mcp.json in the linked checkout. Main-checkout
  // project-local state uses the main checkout key, but its .mcp.json does not.
  const registryNames = folders => folders.flatMap(dir => ids(readShape(snapshot, path.join(dir, '.mcp.json')).mcpServers));
  const project = registryNames(checkoutDirs);
  const mainProject = registryNames(mainDirs.filter(dir => !checkoutDirs.includes(dir)));
  // Read names and policy shape only. Keep both paths as conservative collision candidates
  // when Claude uses the main checkout's project-local state from a linked checkout.
  const state = readShape(snapshot, path.join(home, '.claude.json'));
  const local = configDirs.flatMap(dir => ids(state.projects?.[dir]?.mcpServers));
  return { names: { project, 'project-local': local, user: ids(state.mcpServers) }, inactiveMainProject: mainProject };
}
