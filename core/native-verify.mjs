import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AcmError, isLocalPath, readConfig, tomlLiteral as tomlString } from './config.mjs';
import { posixHost, pythonCommand } from './host.mjs';
import { codexBundled } from './adapters.mjs';
import { inspectCodexSelection } from './codex-assembly.mjs';
import { hasAssemblyRequests } from './assembly.mjs';
import { libraryOrigin, skillIndexBytes } from './assembly-size.mjs';
import { sameSkillPackage } from './skill-identity.mjs';
import { codexOriginSkills, codexSkillRule, explicitCodex, findSkills, parentDirs, stat,
  verifyNativeSource as stop } from './native-discovery.mjs';

const windows = process.platform === 'win32';
const absolute = (value) => isLocalPath(value, process.platform) && path.resolve(value) === value;
const metadataScript = fileURLToPath(new URL('./codex-metadata.py', import.meta.url));
const emptyToml = { skills: [], hasDeveloperInstructions: false };
function codexConfig(file) {
  const st = stat(file, false);
  if (!st) return emptyToml;
  stop(st.isFile() && st.nlink === 1 && st.size <= 512 * 1024, 'Codex 默认配置必须为可读的独立普通文件；不跟读配置链接');
  const result = spawnSync(pythonCommand(), ['-IBS', metadataScript, file], { cwd: path.parse(file).root, windowsHide: true,
    env: windows ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } : { PATH: '/usr/bin:/bin' },
    encoding: 'utf8', timeout: 1500, maxBuffer: 512 * 1024 });
  stop(result.status === 0, 'Codex 配置仅支持可验证的 TOML 技能选择及 bundled 状态（需要 Python 3.11+）');
  const parsed = JSON.parse(result.stdout);
  if (windows) for (const row of parsed.skills) if (row.path) row.path = row.path.replaceAll('/', path.sep);
  stop(parsed.skills.every(row => !row.path || absolute(row.path) && path.basename(row.path) === 'SKILL.md'),
    'Codex 技能状态含不明确路径');
  return parsed;
}

function codex(root, home, dirs, addStamp, profile, assemblyOptions, entrySetsProfile) {
  // Codex on Windows uses the account profile even with a process-local USERPROFILE.
  const account = windows ? os.userInfo().homedir : home;
  stop(absolute(account), 'Invalid account profile');
  const config = path.join(root, 'config.toml');
  const base = codexConfig(config);
  addStamp(config);
  const named = profile ? path.join(root, `${profile}.config.toml`) : null;
  const namedStat = named ? stat(named, false) : null;
  // A verified wrapper supplies this profile itself. Its native engine may
  // initialize the file, but an existing non-file or redirect is never ignored.
  stop(!named || namedStat?.isFile() || !namedStat && entrySetsProfile,
    '找不到主动选择的 Codex 引擎配置文件；不退回默认入口');
  const overlay = namedStat ? codexConfig(named) : emptyToml;
  if (namedStat) addStamp(named);
  const rules = [...base.skills, ...overlay.skills];
  const bundledEnabled = overlay.bundledEnabled ?? base.bundledEnabled;
  const assembly = assemblyOptions?.assembly;
  if (hasAssemblyRequests(assembly, 'codex')) {
    const { trust, nativeSources } = assemblyOptions;
    const windowsSession = windows && assemblyOptions.namedSelection;
    const { list, scan, nameOf } = findSkills();
    const delta = [];
    const replacementDelta = [];
    const skillAdditions = [];
    if (assembly.skills.length || assembly.workflows.length) {
      scan(path.join(account, '.agents/skills'), 'personal');
      scan(path.join(root, 'skills'), 'personal');
      scan(path.join(root, 'skills/.system'), 'system');
      dirs.filter(dir => dir !== account).forEach(dir => scan(path.join(dir, '.agents/skills'), 'project'));
      scan(path.join(root, 'plugins/cache'), 'plugin');
    }
    const skills = (id, mode, asset = assemblyOptions.locateSkill(id, addStamp)) => {
      stop(!asset || nameOf(asset.file) === id, '可信技能库目录名与 SKILL.md 的名称不一致');
      let candidates = [...list.values()].filter(entry => entry.name.toLowerCase() === id);
      if (nativeSources && candidates.length > 1) {
        nativeSources.push({ kind: 'skill', id, sources: candidates.map(({ scope, file }) => ({ scope, file })) });
      }
      // A plugin can expose the same short name. Never project a rule onto it.
      // Only an independently verified personal path can be disabled alongside a plugin.
      if (mode === 'disabled' && candidates.some(entry => entry.scope === 'plugin')) {
        const personal = candidates.filter(entry => entry.scope !== 'plugin');
        if (personal.length === 1 && !candidates.some(entry => entry.scope === 'plugin' && entry.canonical === personal[0].canonical) &&
            (asset && sameSkillPackage(asset.file, personal[0].canonical) || rules.some(row => row.path === personal[0].file) &&
              codexSkillRule(rules, personal[0])?.enabled === false))
          candidates = personal;
      }
      if (!candidates.length && asset) {
        if ((process.platform === 'linux' || windowsSession) && !codexBundled.includes(id)) {
          if (mode === 'disabled') return { status: 'excluded', asset: asset.kind, origin: libraryOrigin(asset.kind) };
          stop(codexSkillRule(rules, { name: id })?.enabled !== false, 'Skill 被原生禁用，不重新启用');
          const sidecar = path.join(path.dirname(asset.file), 'agents/openai.yaml');
          addStamp(sidecar);
          if (stat(sidecar, false)) trust(sidecar);
          const explicit = explicitCodex({ file: asset.file });
          stop(!explicit || mode === 'explicit', 'Skill 原件禁止隐式调用');
          skillAdditions.push({ id, mode, file: asset.file, explicit });
          return { status: 'session-addition', asset: asset.kind, origin: libraryOrigin(asset.kind),
            ...(mode === 'visible' && { indexBytes: skillIndexBytes(asset.file, id) }) };
        }
        const error = new AcmError('NATIVE_SKILL_UNDISCOVERED', 'ID 已解析到可信技能库，请检查同名技能入口并重新启动 ACM 会话');
        error.asset = asset.kind;
        throw error;
      }
      stop(candidates.length === 1 && candidates[0].name === id && candidates[0].scope === 'personal' && !codexBundled.includes(id),
        'Skill 缺失、不是唯一可选择的个人原件或有同名原生来源');
      const skill = candidates[0];
      const matchesAsset = !asset || sameSkillPackage(asset.file, skill.canonical);
      stop(matchesAsset || windowsSession && mode !== 'disabled', '同名原生 Skill 与可信技能库原件不一致');
      stop(skill.file === path.join(account, '.agents/skills', id, 'SKILL.md') ||
        skill.file === path.join(root, 'skills', id, 'SKILL.md'), 'Skill 不在已验证的个人入口');
      addStamp(skill.file);
      const sidecar = path.join(path.dirname(skill.file), 'agents/openai.yaml');
      addStamp(sidecar);
      const nativeRule = codexSkillRule(rules, skill);
      const disabled = nativeRule?.enabled === false;
      if (mode === 'disabled') {
        stop(!nativeRule?.enabled, 'Skill 有原生启用规则，不能安全覆盖');
        if (!disabled) delta.push(skill.file);
        return { status: disabled ? 'native-disabled' : 'session-disabled', ...(asset && { asset: asset.kind }),
          nativePath: skill.file };
      }
      let nativeTrusted = true;
      try {
        trust(skill.file);
        if (stat(sidecar, false)) trust(sidecar);
      } catch (error) {
        if (!asset || process.platform !== 'linux' || !(error instanceof AcmError)) throw error;
        nativeTrusted = false;
      }
      stop(!disabled, 'Skill 被原生禁用，不重新启用');
      const explicit = explicitCodex(nativeTrusted ? skill : { file: asset.file });
      if (asset && (windowsSession && (!matchesAsset || mode === 'explicit' && !explicit) ||
          process.platform === 'linux' && (!nativeTrusted || mode === 'explicit' && !explicit))) {
        const assetSidecar = path.join(path.dirname(asset.file), 'agents/openai.yaml');
        addStamp(assetSidecar);
        if (stat(assetSidecar, false)) trust(assetSidecar);
        const assetExplicit = explicitCodex({ file: asset.file });
        stop(mode === 'explicit' || (!explicit && !assetExplicit), 'Skill 原件禁止隐式调用');
        stop(!nativeRule?.enabled, 'Skill 有原生启用规则，不能安全覆盖');
        replacementDelta.push(skill.file);
        skillAdditions.push({ id, mode, file: asset.file, explicit: assetExplicit });
        return { status: 'session-addition', asset: asset.kind, origin: libraryOrigin(asset.kind),
          ...(mode === 'visible' && { indexBytes: skillIndexBytes(asset.file, id) }) };
      }
      stop(explicit === (mode === 'explicit'), 'Skill 原生调用方式与请求不一致');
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
      nativeSkills: plugins => codexOriginSkills(root, rules, plugins,
        assembly.skills.length || assembly.workflows.length ? list : undefined, assemblyOptions.skillFiles, bundledEnabled),
      trust, bestEffort: true });
    const launchArgs = (paths, staged) => {
      const args = [...(profile ? ['--profile', profile] : []), ...selected.args];
      if (paths.length) {
        // Codex replaces the entire array and the last matching selector wins.
        const effective = [...rules, ...paths.map(file => ({ path: file, enabled: false }))];
        const override = `skills.config=[${effective.map(row =>
          `{${row.path ? `path=${tomlString(row.path)}` : `name=${tomlString(row.name)}`},enabled=${row.enabled}}`).join(',')}]`;
        stop(Buffer.byteLength(override) < 100 * 1024, 'Codex 技能状态超过单个启动参数的安全长度');
        args.push('-c', override);
      }
      if (selected.args.length || paths.length || staged) args.unshift('--no-daemon');
      return args;
    };
    const args = launchArgs([...delta, ...replacementDelta], skillAdditions.length);
    const unstagedArgs = skillAdditions.length ? launchArgs(delta, false) : undefined;
    return { args, unstagedArgs, skillAdditions, selection: selected.results, selectionIssues: selected.issues, sourceDigests: selected.fingerprints };
  }
  const args = profile ? ['--profile', profile] : [];
  const retainedRules = rules.length;
  const developerInstructions = base.hasDeveloperInstructions || overlay.hasDeveloperInstructions ? 'native-unchanged' : 'none';
  return { args, matches: [], inventory: null, retainedRules, developerInstructions };
}

function verifyPiSkillSources(root, home, dirs, id) {
  const configFiles = [path.join(root, 'settings.json'), ...dirs.map((dir) => path.join(dir, '.pi/settings.json'))];
  const { list, scan } = findSkills();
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
  stop(![...list.values()].some(f => f.name.toLowerCase() === id),
    `Pi ${id} 与原生（可能已禁用）技能同名，不能覆盖或重新启用`);
}

// The explicit --skill option can bypass native resource filters. The pilot's
// additive path is safe only when package, extension and filter sources are legible.
export function checkPiSkillAddition(root, home, workspace, id) {
  verifyPiSkillSources(root, home, parentDirs(workspace), id);
}

export function prepareCodexNative(workspace, { ambient = process.env, home = windows ? ambient.USERPROFILE : ambient.HOME,
  profile, assemblyOptions, entrySetsProfile } = {}) {
  const root = ambient.CODEX_HOME ?? (home && path.join(home, '.codex'));
  const view = { mode: 'codex-default', status: 'candidate', root,
    ...(profile ? { engineOption: { profile } } : {}) };
  try {
    const stamps = [];
    const addStamp = (file) => {
      const s = stat(file);
      stamps.push([file, s && fs.realpathSync(file), s?.ino, s?.size, s?.mtimeMs, s?.ctimeMs]);
    };
    const compiled = codex(root, home, parentDirs(workspace), addStamp, profile, assemblyOptions, entrySetsProfile);
    const fingerprint = createHash('sha256').update(JSON.stringify([root, home, workspace, stamps, compiled])).digest('hex');
    const { args, unstagedArgs, skillAdditions = [], selectionIssues, sourceDigests, ...inventory } = compiled;
    const issues = selectionIssues ?? [];
    if (entrySetsProfile) for (const argv of [args, unstagedArgs].filter(Boolean)) {
      const profileArg = argv[0] === '--no-daemon' ? 1 : 0;
      if (argv[profileArg] === '--profile') argv.splice(profileArg, 2);
    }
    return { view: { ...view, ...inventory, fingerprint }, args, unstagedArgs, skillAdditions, home, envOverrides: {}, issues };
  } catch (error) {
    const message = error instanceof AcmError ? error.message : 'Could not inspect the native Codex configuration.';
    return { view, args: [], home, envOverrides: {}, issues: [message] };
  }
}
