import fs from 'node:fs';
import path from 'node:path';
import { AcmError, requireThat } from './config.mjs';
import { envKey } from './project-env.mjs';
import { skillIndexBytes } from './assembly-size.mjs';

const windows = process.platform === 'win32';
const executableExtensions = ['.com', '.exe'];
const off = '；请保留原生入口';
export const verifyNativeSource = (condition, message) => requireThat(condition, `${message}${off}`, 'NATIVE_UNSUPPORTED');
export function stat(file, follow = true) {
  try { return follow ? fs.statSync(file) : fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
export function real(file) { return stat(file) ? fs.realpathSync(file) : null; }
export function parentDirs(cwd) {
  const dirs = [cwd];
  while (dirs.at(-1) !== path.dirname(dirs.at(-1))) dirs.push(path.dirname(dirs.at(-1)));
  return dirs;
}
export function findSkills(acceptSource = () => true) {
  const list = new Map();
  let budget = 24000;
  const names = (file) => {
    // Do not read bodies, support files, or settings while inventorying a skill's name.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      const buffer = Buffer.alloc(8192);
      verifyNativeSource(fs.fstatSync(fd).isFile(), '原生 Skill 不是普通文件');
      const text = buffer.subarray(0, fs.readSync(fd, buffer)).toString('utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
      const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)?.[1];
      const rows = front?.match(/^(?:name|["']name["'])[ \t]*:.*$/gm) ?? [];
      const name = /^(?:name|["']name["'])[ \t]*:\s*(?:"([\w.-]+)"|'([\w.-]+)'|([\w.-]+))[ \t]*(?:#.*)?$/.exec(rows[0] ?? '');
      verifyNativeSource(rows.length === 1 && name, '有原生 Skill 的名称不能安全核对');
      return name[1] ?? name[2] ?? name[3];
    } finally { fs.closeSync(fd); }
  };
  function scan(root, scope, markdown = false, seen = new Set(), installing = false) {
    verifyNativeSource(--budget >= 0, '原生技能清单超出检查预算');
    const s = stat(root);
    if (installing && stat(root, false)?.isSymbolicLink()) {
      verifyNativeSource(s?.isFile() && path.basename(root) !== 'SKILL.md', 'Unsafe installation link');
    }
    if (!s) {
      verifyNativeSource(!stat(root, false), '原生技能位置有失效链接');
      return;
    }
    const canonical = fs.realpathSync(root);
    verifyNativeSource(acceptSource(canonical), '原生 Skill 路径指向 linked worktree 的主检出');
    if (s.isDirectory()) {
      verifyNativeSource(!seen.has(canonical), '原生技能位置有循环链接');
      const next = new Set([...seen, canonical]);
      for (const p of fs.readdirSync(root)) {
        if (p.startsWith('.') || p === 'node_modules') continue;
        const child = path.join(root, p);
        scan(child, scope, markdown && !stat(child)?.isDirectory(), next, installing);
      }
    } else if (path.basename(root) === 'SKILL.md' || (markdown && root.endsWith('.md'))) {
      verifyNativeSource(s.isFile(), '原生技能位置含特殊文件');
      if (!list.has(root)) list.set(root, { file: root, canonical, name: names(root), scope });
    }
  }
  return { list, scan, nameOf: names };
}

function implicitCodex(skill) {
  const file = path.join(path.dirname(skill.file), 'agents/openai.yaml');
  const s = stat(file);
  if (!s && !stat(file, false)) return null;
  verifyNativeSource(s?.isFile() && s.size <= 8192, '无法核对 Codex Skill 的显式调用元数据');
  // The installed personal assets commonly use presentation metadata. Accept that simple
  // subset plus one Boolean policy; refuse flow YAML, merges, aliases and unknown layouts.
  const keys = new Set();
  const invalid = 'Codex Skill 的 agents/openai.yaml 不是已验证的简单策略';
  let section, implicit = null;
  for (const line of fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n').split('\n')) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const heading = /^(interface|policy): *$/.exec(line);
    const version = /^version: +[0-9]+ *$/.test(line);
    // Older installed sidecars may use presentation scalars at the root, without a policy.
    const legacyLabel = /^(display_name|short_description|default_prompt): +(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^"'|>&*!\[{][^:]*?) *$/.exec(line);
    const entry = /^  ([a-z_]+): +(.+?) *$/.exec(line);
    if (heading || version) {
      section = heading?.[1] ?? 'version';
      verifyNativeSource(!keys.has(section), invalid);
      keys.add(section);
    } else if (legacyLabel) {
      verifyNativeSource(!keys.has(legacyLabel[1]), invalid);
      section = undefined;
      keys.add(legacyLabel[1]);
    } else if (entry && section === 'interface') {
      verifyNativeSource(!keys.has(`interface.${entry[1]}`) && /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^"'|>&*!\[{][^:]*?)$/.test(entry[2]), invalid);
      keys.add(`interface.${entry[1]}`);
    } else {
      verifyNativeSource(section === 'policy' && entry?.[1] === 'allow_implicit_invocation' && /^(?:true|false)$/.test(entry[2]) && !keys.has(entry[1]), invalid);
      keys.add(entry[1]);
      implicit = entry[2] === 'true';
    }
  }
  return implicit;
}
export const explicitCodex = (skill) => implicitCodex(skill) === false;

export function codexOriginSkills(root, rules = [], plugins = {}, list) {
  if (!root || !path.isAbsolute(root)) return [];
  if (!list) {
    const inventory = findSkills();
    for (const [folder, scope] of [[path.join(root, 'skills/.system'), 'system'], [path.join(root, 'plugins/cache'), 'plugin']]) {
      try { inventory.scan(folder, scope); } catch { /* An incomplete optional inventory must not block launch. */ }
    }
    list = inventory.list;
  }
  const cache = path.join(root, 'plugins/cache');
  const chosenPlugins = new Map();
  for (const [id, settings] of Object.entries(plugins)) {
    const match = /^([\w.-]+)@([\w.-]+)$/.exec(id);
    if (!match || settings?.enabled !== true || match.slice(1).some(value => value === '.' || value === '..')) continue;
    const [, name, marketplace] = match;
    try {
      const entry = path.join(cache, marketplace, name);
      const versions = fs.readdirSync(entry, { withFileTypes: true }).filter(row => row.isDirectory() && !row.name.startsWith('.'));
      if (versions.length !== 1) continue;
      const install = path.join(entry, versions[0].name);
      const manifest = path.join(install, '.codex-plugin/plugin.json');
      const meta = stat(manifest, false);
      if (!meta?.isFile() || meta.size > 32768) continue;
      const definition = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      if (definition.name === name && [undefined, './skills', './skills/', 'skills'].includes(definition.skills)) {
        chosenPlugins.set(path.join(install, 'skills'), { name, id });
      }
    } catch { /* A stale cache or unsupported manifest cannot prove a loaded Skill. */ }
  }
  const rows = new Map();
  for (const skill of list.values()) {
    const plugin = skill.scope === 'plugin' && [...chosenPlugins].find(([dir]) => skill.file.startsWith(dir + path.sep))?.[1];
    if (skill.scope !== 'system' && !plugin) continue;
    try {
      const mode = rules.some(row => row.path === skill.file && row.enabled === false) ? 'disabled' : explicitCodex(skill) ? 'explicit' : 'visible';
      const id = plugin ? `${plugin.name}:${skill.name}` : skill.name;
      if (!rows.has(id)) rows.set(id, { id, mode, origin: plugin ? 'plugin' : 'official', status: 'native-skill-matched',
        ...(mode === 'visible' && { indexBytes: skillIndexBytes(skill.file, skill.name) }) });
    } catch { /* An opaque invocation policy cannot establish visibility. */ }
  }
  return [...rows.values()];
}

// Metadata only. Directory/file names are hints, not the full pre-dedup skill catalog.
// Do not follow settings/extension links, run the loader, or read skill bodies here.
export function piReuseDiagnostic(root, home, dirs, items, sourceOf) {
  const kind = (file) => {
    try {
      const st = stat(file, false);
      return !st ? 'absent' : st.isSymbolicLink() ? 'link-not-read' : st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other';
    } catch { return 'unreadable'; }
  };
  const scopedDirs = dirs.slice(0, 32);
  const selected = items.filter(({ mode }) => mode !== 'disabled');
  const project = (name) => scopedDirs.map((dir) => kind(path.join(dir, '.pi', name))).filter((k) => k !== 'absent');
  const skillRoots = [...new Set([path.join(root, 'skills'), path.join(home, '.agents/skills'),
    ...scopedDirs.flatMap((dir) => [path.join(dir, '.pi/skills'), path.join(dir, '.agents/skills')])])];
  const requests = selected.slice(0, 32).map(({ id, mode }) => {
    const candidates = skillRoots.flatMap((dir) => [path.join(dir, id, 'SKILL.md'), path.join(dir, `${id}.md`)]).filter((file) => kind(file) !== 'absent');
    const sources = new Set(candidates.flatMap((file) => {
      try { return real(file) ?? []; } catch { return []; }
    }));
    let registered;
    try { registered = sourceOf(id, true, true); } catch { /* Not a canonical, bound personal source. */ }
    return { id, requested: mode, literalPaths: candidates.length, distinctResolvedSources: sources.size,
      registeredPathSeen: registered ? sources.has(registered) : null, enabled: 'unknown', effectiveInvocation: 'unknown' };
  });
  return { status: 'not-certified', userSettings: kind(path.join(root, 'settings.json')), userExtensions: kind(path.join(root, 'extensions')),
    projectSettings: project('settings.json'), projectExtensions: project('extensions'), coverage: 'literal-paths-only-not-a-native-catalog',
    truncated: dirs.length > scopedDirs.length || selected.length > requests.length, requests };
}

function findProgram(program, searchPath) {
  const explicit = (windows ? /[\\/:]/ : /\//).test(program);
  const extension = path.extname(program).toLowerCase();
  if (windows && ['.bat', '.cmd', '.ps1'].includes(extension)) {
    throw new AcmError('PROGRAM_EXEC', 'Select cmd.exe or PowerShell explicitly to run a shell script.');
  }
  const suffixes = windows && !extension ? executableExtensions : [''];
  const directories = explicit ? [''] : searchPath.split(path.delimiter);
  let unusable = false;
  for (const dir of directories) {
    const folder = windows ? dir.replace(/^"(.*)"$/, '$1') : dir;
    for (const suffix of suffixes) {
      const candidate = explicit ? path.resolve(program + suffix) : path.resolve(folder, program + suffix);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) unusable = true;
      }
    }
  }
  throw unusable
    ? new AcmError('PROGRAM_EXEC', 'The requested program is not executable.')
    : new AcmError('PROGRAM_NOT_FOUND', 'The requested program was not found in the launch environment.');
}

export function programEntry(program, env) {
  const launchPath = Object.keys(env).find(key => envKey(key) === 'PATH');
  return { file: findProgram(program, launchPath ? env[launchPath] : windows ? '' : '/usr/bin:/bin'), prefix: [] };
}
