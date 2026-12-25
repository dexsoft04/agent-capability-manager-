import fs from 'node:fs';
import { mac, posixHost, pythonCommand } from './host.mjs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AcmError, isLocalPath, requireThat, readConfig } from './config.mjs';
import { codexBundled, instructionTargets, isCodexProfile } from './adapters.mjs';
import { inspectCodexContract } from './codex-contract.mjs';
import { inspectSkillRows } from './codex-skill-rules.mjs';
import { inspectCodexSelection } from './codex-selection.mjs';
import { hasAssemblyRequests } from './assembly.mjs';
import { linkedWorktreeBoundary } from './git-worktree.mjs';
import { libraryOrigin, skillIndexBytes } from './assembly-size.mjs';

const off = '；请保留原生入口';
const windows = process.platform === 'win32';
const absolute = (value) => isLocalPath(value, process.platform) && path.resolve(value) === value;
const stop = (condition, message) => requireThat(condition, `${message}${off}`, 'NATIVE_UNSUPPORTED');
function stat(file, follow = true) {
  try { return follow ? fs.statSync(file) : fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function real(file) { return stat(file) ? fs.realpathSync(file) : null; }
function parentDirs(cwd) {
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
      stop(fs.fstatSync(fd).isFile(), '原生 Skill 不是普通文件');
      const text = buffer.subarray(0, fs.readSync(fd, buffer)).toString('utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
      const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text)?.[1];
      const rows = front?.match(/^(?:name|["']name["'])[ \t]*:.*$/gm) ?? [];
      const name = /^(?:name|["']name["'])[ \t]*:\s*(?:"([\w.-]+)"|'([\w.-]+)'|([\w.-]+))[ \t]*(?:#.*)?$/.exec(rows[0] ?? '');
      stop(rows.length === 1 && name, '有原生 Skill 的名称不能安全核对');
      return name[1] ?? name[2] ?? name[3];
    } finally { fs.closeSync(fd); }
  };
  function scan(root, scope, markdown = false, seen = new Set(), installing = false) {
    stop(--budget >= 0, '原生技能清单超出检查预算');
    const s = stat(root);
    if (installing && stat(root, false)?.isSymbolicLink()) {
      stop(s?.isFile() && path.basename(root) !== 'SKILL.md', 'Unsafe installation link');
    }
    if (!s) {
      stop(!stat(root, false), '原生技能位置有失效链接');
      return;
    }
    const canonical = fs.realpathSync(root);
    stop(acceptSource(canonical), '原生 Skill 路径指向 linked worktree 的主检出');
    if (s.isDirectory()) {
      stop(!seen.has(canonical), '原生技能位置有循环链接');
      const next = new Set([...seen, canonical]);
      for (const p of fs.readdirSync(root)) {
        if (p.startsWith('.') || p === 'node_modules') continue;
        const child = path.join(root, p);
        scan(child, scope, markdown && !stat(child)?.isDirectory(), next, installing);
      }
    } else if (path.basename(root) === 'SKILL.md' || (markdown && root.endsWith('.md'))) {
      stop(s.isFile(), '原生技能位置含特殊文件');
      if (!list.has(root)) list.set(root, { file: root, canonical, name: names(root), scope });
    }
  }
  return { list, scan, nameOf: names };
}
const metadataScript = fileURLToPath(new URL('./codex-metadata.py', import.meta.url));
const emptyToml = { skills: [], hasDeveloperInstructions: false, mcp: {}, hookRefs: {}, hooksEnabled: null };
const tomlString = (text) => JSON.stringify(text).replaceAll('\x7f', '\\u007f');
function codexConfig(file, contract) {
  const st = stat(file, false);
  if (!st) return emptyToml;
  stop(st.isFile() && st.nlink === 1 && st.size <= 512 * 1024, 'Codex 默认配置必须为可读的独立普通文件；不跟读配置链接');
  const result = spawnSync(pythonCommand(), ['-IBS', metadataScript, file, ...(contract ? ['contract'] : [])], { cwd: path.parse(file).root, windowsHide: true,
    env: windows ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } : { PATH: '/usr/bin:/bin' },
    encoding: 'utf8', timeout: 1500, maxBuffer: 512 * 1024 });
  stop(result.status === 0, 'Codex 配置仅支持可验证的 TOML 技能路径/状态（需要 Python 3.11+）');
  const parsed = JSON.parse(result.stdout);
  requireThat(!parsed.legacyProfiles, 'Codex 默认配置仍含旧 profile/profiles 选择。先逐项迁移规则并确认普通入口，不会自动去掉旧选择；见 docs/platform-migration.md', 'CODEX_MIGRATION');
  if (windows) for (const row of parsed.skills) row.path = row.path.replaceAll('/', path.sep);
  stop(parsed.skills.every((row) => absolute(row.path) && path.basename(row.path) === 'SKILL.md') &&
    new Set(parsed.skills.map((row) => windows ? row.path.toLowerCase() : row.path)).size === parsed.skills.length, 'Codex 技能状态含不明确或重复路径');
  return parsed;
}
function implicitCodex(skill) {
  const file = path.join(path.dirname(skill.file), 'agents/openai.yaml');
  const s = stat(file);
  if (!s && !stat(file, false)) return null;
  stop(s?.isFile() && s.size <= 8192, '无法核对 Codex Skill 的显式调用元数据');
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
      stop(!keys.has(section), invalid);
      keys.add(section);
    } else if (legacyLabel) {
      stop(!keys.has(legacyLabel[1]), invalid);
      section = undefined;
      keys.add(legacyLabel[1]);
    } else if (entry && section === 'interface') {
      stop(!keys.has(`interface.${entry[1]}`) && /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^"'|>&*!\[{][^:]*?)$/.test(entry[2]), invalid);
      keys.add(`interface.${entry[1]}`);
    } else {
      stop(section === 'policy' && entry?.[1] === 'allow_implicit_invocation' && /^(?:true|false)$/.test(entry[2]) && !keys.has(entry[1]), invalid);
      keys.add(entry[1]);
      implicit = entry[2] === 'true';
    }
  }
  return implicit;
}
const explicitCodex = (skill) => implicitCodex(skill) === false;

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

function codex(root, home, dirs, items, sourceOf, guidance, addStamp, profile, contract, contractSourceOf, skillRows = [], assemblyOptions, ambient, entrySetsProfile = false) {
  // Codex on Windows uses the account profile even with a process-local USERPROFILE.
  const account = windows ? os.userInfo().homedir : home;
  stop(absolute(account), 'Invalid account profile');
  const config = path.join(root, 'config.toml');
  const base = codexConfig(config, contract);
  addStamp(config);
  const named = profile ? path.join(root, `${profile}.config.toml`) : null;
  const namedStat = named ? stat(named, false) : null;
  // A verified wrapper supplies this profile itself. Its native engine may
  // initialize the file, but an existing non-file or redirect is never ignored.
  stop(!named || namedStat?.isFile() || !namedStat && entrySetsProfile,
    '找不到主动选择的 Codex 引擎配置文件；不退回默认入口');
  const overlay = namedStat ? codexConfig(named, contract) : emptyToml;
  if (namedStat) addStamp(named);
  const assembly = assemblyOptions?.assembly;
  if (hasAssemblyRequests(assembly)) {
    const repositories = dirs.flatMap(dir => {
      const file = path.join(dir, '.git');
      const entry = stat(file, false);
      if (!entry || entry.isDirectory()) addStamp(file);
      stop(!entry || entry.isDirectory() || entry.isFile(), 'Codex Git 工作树入口不是普通文件或目录');
      return entry ? [{ file, linked: entry.isFile() }] : [];
    });
    let primary;
    let outsidePrimary = () => true;
    if (repositories.some(repo => repo.linked)) {
      stop(repositories.length === 1, 'Codex 同时发现多个 Git 根');
      primary = linkedWorktreeBoundary(dirs[0], repositories.map(repo => repo.file), ambient, addStamp);
      outsidePrimary = file => {
        const relative = path.relative(primary, file);
        return path.isAbsolute(relative) || relative.split(path.sep)[0] === '..';
      };
      stop([root, home, ...(assemblyOptions.configurationSources ?? [])].every(file => outsidePrimary(file) && outsidePrimary(real(file) ?? file)),
        'Codex linked worktree 的 ACM 配置或资产根位于主检出目录');
    }
    const trustPaths = (verify) => (file) => {
      stop(outsidePrimary(file) && outsidePrimary(real(file) ?? file), 'Codex 会话投递来源位于 linked worktree 的主检出');
      return verify(file);
    };
    const trust = trustPaths(assemblyOptions.trust);
    const { list, scan, nameOf } = findSkills(outsidePrimary);
    const delta = [];
    if (assembly.skills.length || assembly.workflows.length) {
      scan(path.join(account, '.agents/skills'), 'personal');
      scan(path.join(root, 'skills'), 'personal');
      scan(path.join(root, 'skills/.system'), 'system');
      dirs.filter(dir => dir !== account).forEach(dir => scan(path.join(dir, '.agents/skills'), 'project'));
      scan(path.join(root, 'plugins/cache'), 'plugin');
    }
    const rules = [...new Map([...base.skills, ...overlay.skills].map(row => [row.path, row])).values()];
    const skills = (id, mode, asset = assemblyOptions.locateSkill(id, addStamp)) => {
      stop(!asset || nameOf(asset.file) === id, '可信技能库目录名与 SKILL.md 的名称不一致');
      let candidates = [...list.values()].filter(entry => entry.name.toLowerCase() === id);
      // A plugin can expose the same short name. Never project a rule onto it.
      // Only an independently verified personal path can be disabled alongside a plugin.
      if (mode === 'disabled' && candidates.some(entry => entry.scope === 'plugin')) {
        const personal = candidates.filter(entry => entry.scope !== 'plugin');
        if (personal.length === 1 && !candidates.some(entry => entry.scope === 'plugin' && entry.canonical === personal[0].canonical) &&
            (asset?.file === personal[0].canonical || rules.some(row => row.path === personal[0].file && !row.enabled)))
          candidates = personal;
      }
      if (!candidates.length && asset) {
        const error = new AcmError('NATIVE_SKILL_UNDISCOVERED', 'ID 已解析到可信技能库，请检查同名技能入口并重新启动 ACM 会话');
        error.asset = asset.kind;
        throw error;
      }
      stop(candidates.length === 1 && candidates[0].name === id && candidates[0].scope === 'personal' && !codexBundled.includes(id),
        'Skill 缺失、不是唯一可选择的个人原件或有同名原生来源');
      const skill = candidates[0];
      stop(!asset || skill.canonical === asset.file, '同名原生 Skill 与可信技能库原件不一致');
      stop(skill.file === path.join(account, '.agents/skills', id, 'SKILL.md') ||
        skill.file === path.join(root, 'skills', id, 'SKILL.md'), 'Skill 不在已验证的个人入口');
      trust(skill.file);
      addStamp(skill.file);
      const sidecar = path.join(path.dirname(skill.file), 'agents/openai.yaml');
      addStamp(sidecar);
      if (stat(sidecar, false)) trust(sidecar);
      const matching = rules.filter(row => row.path === skill.file || real(row.path) === skill.canonical);
      const disabled = matching.some(row => row.path === skill.file && !row.enabled);
      if (mode === 'disabled') {
        stop(!matching.some(row => row.enabled), 'Skill 有原生启用规则，不能安全覆盖');
        if (!disabled) delta.push(skill.file);
        return { status: disabled ? 'native-disabled' : 'session-disabled', ...(asset && { asset: asset.kind }),
          nativePath: skill.file };
      }
      stop(!matching.some(row => !row.enabled), 'Skill 被原生禁用，不重新启用');
      stop(explicitCodex(skill) === (mode === 'explicit'), 'Skill 原生调用方式与请求不一致');
      const standardRoot = path.join(account, '.agents/skills');
      const directory = path.dirname(skill.file);
      const standard = windows || directory === path.join(standardRoot, id) &&
        (skill.canonical === skill.file || (posixHost && stat(directory, false)?.isSymbolicLink() &&
          assemblyOptions.approveSkillLink(path.dirname(path.dirname(skill.canonical)), standardRoot, directory)));
      return { status: 'native-skill-matched', ...(standard && { placement: 'standard-user' }), ...(asset && { asset: asset.kind }),
        origin: libraryOrigin(asset?.kind), nativePath: skill.file,
        ...(mode === 'visible' && { indexBytes: skillIndexBytes(skill.file, id) }) };
    };
    const selected = inspectCodexSelection(assembly, { ...assemblyOptions, root, dirs, config, named, addStamp, skills,
      nativeSkills: plugins => codexOriginSkills(root, rules, plugins, assembly.skills.length || assembly.workflows.length ? list : undefined),
      trust, trustDirectory: trustPaths(assemblyOptions.trustDirectory), trustExecutable: trustPaths(assemblyOptions.trustExecutable) });
    const args = ['--no-daemon', ...(profile ? ['--profile', profile] : []), ...selected.args];
    if (delta.length) {
      const override = `skills.config=[${delta.map(file => `{path=${tomlString(file)},enabled=false}`).join(',')}]`;
      stop(Buffer.byteLength(override) < 100 * 1024, 'Codex 技能状态超过单个启动参数的安全长度');
      args.push('-c', override);
    }
    return { args, selection: selected.results, selectionIssues: selected.issues, sourceDigests: selected.fingerprints,
      ...(primary && { linkedWorktree: { primary, status: 'verified-worktree' } }) };
  }
  const hasDeveloperInstructions = base.hasDeveloperInstructions || overlay.hasDeveloperInstructions;
  stop(!guidance || !hasDeveloperInstructions, 'Codex 已有 developer_instructions，不能安全追加 ACM 指令');
  const args = [...(guidance ? ['--no-daemon'] : []), ...(profile ? ['--profile', profile] : [])];
  // Codex 0.178 resolves the same skill path from the highest layer and preserves other layers' paths.
  const rules = [...new Map([...base.skills, ...overlay.skills].map((row) => [row.path, row])).values()];
  const developerInstructions = guidance ? 'acm-selected' : hasDeveloperInstructions ? 'native-unchanged' : 'none';
  if (!items.length && !contract && !skillRows.length) return { args, matches: [], inventory: null, retainedRules: rules.length, developerInstructions };
  const { list, scan } = findSkills();
  scan(path.join(account, '.agents/skills'), 'personal');
  scan(path.join(root, 'skills'), 'personal');
  scan(path.join(root, 'skills/.system'), 'system');
  // Include extra local roots for collision checks, not as candidates ACM is allowed to disable.
  dirs.filter(dir => dir !== account).forEach(dir => scan(path.join(dir, '.agents/skills'), 'project'));
  scan(path.join(root, 'plugins/cache'), 'plugin');
  const facts = [...list.values()];
  const byPath = inspectSkillRows(skillRows, { facts, rules, addStamp, contract, implicit: implicitCodex, real });
  if (contract) return { args, matches: [], inventory: facts.length, retainedRules: rules.length, developerInstructions, skillConfig: byPath.observed,
    contract: inspectCodexContract(contract, { facts, rules, sourceOf: contractSourceOf, root, addStamp, base, overlay, explicit: explicitCodex }) };
  const matches = [];
  const delta = byPath.delta;
  for (const item of items) {
    const enabled = item.mode !== 'disabled';
    const source = sourceOf(item.id, enabled);
    const candidates = facts.filter((f) => f.name.toLowerCase() === item.id);
    const owned = candidates.filter((f) => f.scope === 'personal' && f.canonical === source);
    if (!enabled && !candidates.length) continue;
    stop(!codexBundled.includes(item.id) && candidates.length === 1 && owned.length === 1 && owned[0].name === item.id,
      `Codex ${item.id} 必须是唯一、同名、已安装的个人原件；缺失或同名来源不明`);
    const f = owned[0];
    stop(f.file === path.join(account, '.agents/skills', item.id, 'SKILL.md') || f.file === path.join(root, 'skills', item.id, 'SKILL.md'),
      `Codex ${item.id} 不在已验证的一级原生位置`);
    addStamp(f.file);
    const matching = rules.filter((row) => row.path === f.file || row.path === f.canonical || real(row.path) === f.canonical);
    if (enabled) {
      stop(!matching.some((r) => !r.enabled), `Codex ${item.id} 已被原生禁用，不重新启用`);
      stop(explicitCodex(f) === (item.mode === 'explicit'), `Codex ${item.id} 的原生显式/自动模式与选择不同`);
      addStamp(path.join(path.dirname(f.file), 'agents/openai.yaml'));
    } else {
      stop(!matching.some((r) => r.enabled), `Codex ${item.id} 有原生启用规则，不能安全覆盖其路径优先级`);
      if (!matching.some((r) => r.path === f.file)) {
        delta.push(f.file);
      }
    }
    matches.push({ id: item.id, action: enabled ? 'native-reuse' : 'native-disabled' });
  }
  // A path-only delta cannot enable a user-disabled entry or rewrite any plugin, approval, hook, or model setting.
  if (delta.length) {
    if (!guidance) args.unshift('--no-daemon');
    const override = `skills.config=[${delta.map((p) => `{path=${tomlString(p)},enabled=false}`).join(',')}]`;
    stop(Buffer.byteLength(override) < 100 * 1024, 'Codex 技能状态超过单个启动参数的安全长度');
    args.push('-c', override);
  }
  return { args, matches, inventory: facts.length, retainedRules: rules.length, developerInstructions, ...(skillRows.length ? { skillConfig: byPath.observed } : {}) };
}
function pi(root, home, dirs, items, guidance, addStamp) {
  const configFiles = [path.join(root, 'settings.json'), ...dirs.map((dir) => path.join(dir, '.pi/settings.json'))];
  const { list, scan } = findSkills();
  const chosen = items.filter((item) => item.mode !== 'disabled');
  const managed = items.length > 0;
  const cli = [];
  if (managed) {
    const extensions = [path.join(root, 'extensions'), ...dirs.map((dir) => path.join(dir, '.pi/extensions'))];
    stop(extensions.every((dir) => !stat(dir, false) || (!stat(dir, false).isSymbolicLink() && stat(dir).isDirectory() && fs.readdirSync(dir).length === 0)),
      'Pi 有自定义扩展，可能动态贡献技能；不能证明追加无冲突');
    scan(path.join(root, 'skills'), 'personal', true);
    scan(path.join(home, '.agents/skills'), 'personal', true);
    for (const dir of dirs) {
      scan(path.join(dir, '.pi/skills'), 'project', true);
      scan(path.join(dir, '.agents/skills'), 'project', true);
    }
    for (const file of configFiles) {
      addStamp(file);
      if (!stat(file, false)) continue;
      stop(stat(file, false).isFile(), 'Pi 设置不是普通文件；不跟读外部配置');
      const settings = readConfig(file, 'Pi settings');
      stop(settings && typeof settings === 'object' && !Array.isArray(settings), 'Pi 设置不是资源对象');
      stop(settings.packages === undefined || (Array.isArray(settings.packages) && settings.packages.length === 0),
        'Pi 已配置包，不能证明所有技能来源');
      stop(settings.extensions === undefined || (Array.isArray(settings.extensions) && settings.extensions.every((s) =>
        typeof s === 'string' && /^[+-]?builtin:(?:mcp|llama\.cpp|codemode|tool-search)$/.test(s))), 'Pi 有未验证的扩展来源');
      stop(settings.skills === undefined || (Array.isArray(settings.skills) && settings.skills.length <= 256), 'Pi skills 不是可检查列表');
      for (const rule of settings.skills ?? []) {
        stop(typeof rule === 'string' && /^[-+]?(?:\/?[\w. /-]+|~\/[\w. /-]+)$/.test(rule) && !rule.startsWith('--'),
          'Pi 技能资源含无法验证的通配或路径规则');
        const configured = rule.replace(/^[+-]/, '').replace(/^~\//, `${home}/`);
        stop(configured && !/^https?:/i.test(configured), 'Pi 技能资源不是本地路径');
        scan(path.resolve(path.dirname(file), configured), 'configured-including-disabled', true);
      }
    }
    for (const item of items) {
      stop(![...list.values()].some((f) => f.name.toLowerCase() === item.id), `Pi ${item.id} 与原生（可能已禁用）技能同名，不能覆盖或重新启用`);
    }
  }
  if (guidance) {
    const projectAppend = path.join(dirs[0], '.pi/APPEND_SYSTEM.md');
    stop(!stat(projectAppend, false), 'Pi 项目 APPEND_SYSTEM.md 的生效取决于原生信任，不覆盖');
    const append = path.join(root, 'APPEND_SYSTEM.md');
    addStamp(append);
    if (stat(append, false)) {
      stop(stat(append)?.isFile(), '无法保留 Pi 原生 APPEND_SYSTEM.md');
      cli.push('--append-system-prompt', append);
    }
  }
  return { args: cli, matches: chosen.map(({ id }) => ({ id, action: 'private-addition' })), inventory: list.size };
}

// The explicit --skill option can bypass native resource filters. The pilot's
// additive path is safe only when package, extension and filter sources are legible.
export function checkPiSkillAddition(root, home, workspace, id) {
  pi(root, home, parentDirs(workspace), [{ id, mode: 'universal' }], false, () => {});
}

// Metadata only. Directory/file names are hints, not the full pre-dedup skill catalog.
// Do not follow settings/extension links, run the loader, or read skill bodies here.
function piReuseDiagnostic(root, home, dirs, items, sourceOf) {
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

export function nativePlan(engine, binding, workspace, items, sourceOf, guidance, ambient = process.env, home = windows ? ambient.USERPROFILE : ambient.HOME, projectOwns = () => false, profile, contract, contractSourceOf, skillRows, assemblyOptions, entrySetsProfile, entrySetsRoot = false) {
  const view = { mode: engine === 'codex' ? 'codex-default' : 'native-overlay', status: 'blocked',
    ...(profile ? { engineOption: { profile } } : {}),
    guarantee: '不迁移状态、不替换原生技能根；实机配置未启动验证' };
  let wrapperRoot;
  try {
    stop((process.platform === 'linux' || ((mac || (windows && process.arch === 'x64')) && engine === 'codex')) &&
      !ambient.WSL_DISTRO_NAME && !ambient.WSL_INTEROP && absolute(home), 'Unsupported native engine or home');
    if (windows) stop(!ambient.HOME || path.resolve(ambient.HOME) === home, 'Conflicting HOME and USERPROFILE');
    stop(!ambient.NODE_OPTIONS && !ambient.NODE_PATH, '自定义 Node 启动环境可能改变原生发现；不清除也不猜测');
    const isCodex = engine === 'codex';
    stop(profile === undefined || (isCodex && isCodexProfile(profile)), '无效的可选 Codex 引擎配置名');
    const variable = isCodex ? 'CODEX_HOME' : 'PI_CODING_AGENT_DIR';
    const defaultRoot = path.join(home, isCodex ? '.codex' : '.pi/agent');
    const routed = ambient[variable];
    const root = isCodex ? routed ?? defaultRoot : binding.root;
    stop(absolute(root) && root !== path.parse(root).root && real(home) === home && stat(home)?.isDirectory(), '原生 HOME 和状态根必须使用本机规范路径');
    if (isCodex) stop(!projectOwns(home) && !projectOwns(root), 'Codex HOME/状态根不能来自受管项目');
    if (isCodex && entrySetsRoot && assemblyOptions) {
      wrapperRoot = root;
      view.assemblyMode = 'best-effort';
    }
    // A verified wrapper owns its state root just like the engine default;
    // the native entry may create that directory on its first invocation.
    const missingRootAllowed = isCodex && (routed === undefined || entrySetsRoot);
    if (stat(root, false) || !missingRootAllowed) {
      stop(real(root) === root && stat(root)?.isDirectory(), '原生状态根必须是存在的本机实体目录，不允许重定向');
    }
    if (!isCodex) stop(routed === undefined || (absolute(routed) && [root, real(defaultRoot)].includes(real(routed)) && real(routed)),
      '当前环境已指向不同的 Pi 状态根');
    const stamps = [];
    const addStamp = (file) => {
      const s = stat(file);
      stamps.push([file, s && fs.realpathSync(file), s?.ino, s?.size, s?.mtimeMs, s?.ctimeMs]);
    };
    const dirs = parentDirs(workspace);
    if (engine === 'pi' && items.some(({ mode }) => mode !== 'disabled')) view.reuse = piReuseDiagnostic(root, home, dirs, items, sourceOf);
    const compiled = isCodex ? codex(root, home, dirs, items, sourceOf, guidance, addStamp, profile, contract, contractSourceOf,
      skillRows, wrapperRoot ? { ...assemblyOptions, bestEffort: true } : assemblyOptions, ambient, entrySetsProfile) : pi(root, home, dirs, items, guidance, addStamp);
    const envOverrides = isCodex ? {} : { [variable]: root };
    const fingerprint = createHash('sha256').update(JSON.stringify([root, home, workspace, stamps, compiled])).digest('hex');
    const { args, selectionIssues, sourceDigests, ...inventory } = compiled;
    const issues = selectionIssues ?? inventory.contract?.issues ?? [];
    if (wrapperRoot && issues.length) view.warnings = issues;
    const profileArg = args[0] === '--no-daemon' ? 1 : 0;
    if (entrySetsProfile && args[profileArg] === '--profile') args.splice(profileArg, 2);
    return { view: { ...view, ...inventory, root, fingerprint, status: 'candidate' }, args, home, envOverrides,
      issues: wrapperRoot ? [] : issues };
  } catch (error) {
    const message = error instanceof AcmError ? error.message : `原生发现源不可读或不能可靠解析${off}`;
    if (wrapperRoot) {
      return { view: { ...view, root: wrapperRoot, status: 'candidate', warnings: [message] }, args: [], home, envOverrides: {}, issues: [] };
    }
    return { view, issues: [message] };
  }
}

export function nativeLaunchArgs(session, plan, prompt, agentArgv) {
  const { view, native } = plan;
  const { engine } = view.context;
  const args = [...native.args];
  const target = view.instructions.target;
  if (engine === 'codex') {
    if (args[0] === '--no-daemon' && agentArgv?.slice(0, agentArgv.includes('--') ? agentArgv.indexOf('--') : undefined).includes('--no-daemon')) args.shift();
    if (target === instructionTargets.codex) args.push('-c', `developer_instructions=${tomlString(plan.contents.get(target).toString('utf8'))}`);
  } else {
    for (const item of view.items.filter(({ mode }) => mode !== 'disabled')) args.push('--skill', path.join(session, 'bundle/skills', item.id));
    if (target === instructionTargets.pi) args.push('--append-system-prompt', path.join(session, target));
  }
  if (agentArgv !== undefined) args.push(...agentArgv);
  else if (prompt !== undefined) args.push('--', prompt);
  return args;
}
