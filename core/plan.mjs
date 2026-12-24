import fs from 'node:fs';
import { posixHost } from './host.mjs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { AcmError, isId, isLocalPath, own, requireThat, resolveSelection } from './config.mjs';
import { adapters, adapterInfo, codexBundled, contamination, generatedConfig, instructionPreview, instructionTargets, probeVersion } from './adapters.mjs';
import { findSkills, nativePlan } from './native.mjs';
import { assembleCodex } from './codex-assembly.mjs';
import { compareAssembly, hasAssemblyRequests, mergeLaunchVariableLayers, selectedEnvLayers } from './assembly.mjs';

export const hash = (data) => createHash('sha256').update(data).digest('hex');
const maxFile = 1024 * 1024;
const maxBundle = 16 * maxFile;
const secretFile = /(?:^|\/)(?:\.|auth(?:entication)?(?:\.|$)|credentials?(?:\.|$)|secrets?(?:\.|$)|id_(?:rsa|ed25519)(?:\.|$))|\.(?:key|pem|pfx|p12|kdbx)$/i;
const secretText = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{24,}|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|AKIA[A-Z0-9]{16})\b|\b(?:api[-_]?key|access[-_]?token|password|client[-_]?secret)\s*[:=]\s*['"][A-Za-z0-9_./+-]{16,}/i;
export const overlaps = (a, b) => {
  const relative = (from, to) => path.relative(from, to);
  const inside = (rel) => rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
  return inside(relative(a, b)) || inside(relative(b, a));
};

export function canonicalDirectory(p, where) {
  requireThat(isLocalPath(p, process.platform), `${where} 必须是本机绝对路径`);
  try {
    const final = fs.realpathSync(p);
    requireThat(isLocalPath(final, process.platform) && fs.statSync(final).isDirectory(), `${where} 不是可验证的本机目录`);
    return final;
  } catch (error) {
    if (error instanceof AcmError) throw error;
    throw new AcmError('PATH', `${where} 不存在或不可读`);
  }
}
export function bindWorkspace(device, project, workspace) {
  requireThat(device.platform === process.platform, '不能在非本机平台使用设备配置', 'PLATFORM');
  const cwd = canonicalDirectory(workspace, '工作区');
  const matched = (device.workspaces?.[project] ?? []).some((entry) => {
    try { return path.relative(canonicalDirectory(entry, '已登记工作区'), cwd) === ''; } catch { return false; }
  });
  requireThat(matched, '工作区的真实路径未在所选项目登记（不接受父子路径推断）', 'WORKSPACE_MISMATCH');
  // The same canonical directory must not be assigned to two different project policies.
  for (const [other, entries] of Object.entries(device.workspaces ?? {})) {
    if (other === project) continue;
    for (const entry of entries) {
      let resolved;
      try { resolved = canonicalDirectory(entry, '已登记工作区'); } catch { continue; }
      requireThat(path.relative(resolved, cwd) !== '', '同一工作区对应多个项目策略', 'WORKSPACE_AMBIGUOUS');
    }
  }
  return cwd;
}

export function workspaceForSelection(device, { project, acmProfile, workspace }, policy) {
  if (acmProfile === undefined && project !== undefined) return bindWorkspace(device, project, workspace);
  requireThat(device.platform === process.platform, '不能在非本机平台使用设备配置', 'PLATFORM');
  const cwd = canonicalDirectory(workspace, '工作区');
  const audit = own(policy, 'codexContracts');
  if (policy?.version === 2 || device[workspaceTrustRoot] && !audit) return cwd;
  const exact = (candidate) => {
    try { return path.relative(canonicalDirectory(candidate, '已登记工作区'), cwd) === ''; } catch { return false; }
  };
  if (acmProfile !== undefined && (audit || own(device.acmProfiles, acmProfile))) {
    requireThat(device.acmProfiles?.[acmProfile]?.some(exact), '当前工作区未获准启动此 ACM env', 'ACM_PROFILE_WORKSPACE');
  } else {
    requireThat(device.allowedWorkspaces?.some(exact), '当前工作区未获准启动普通共享基线或 Profile', 'WORKSPACE_MISMATCH');
  }
  if (audit) {
    const auditProject = policy.acmProfiles?.[acmProfile]?.project;
    requireThat(own(policy.projects, auditProject), '迁移 Profile 必须指向已登记的审计项目', 'ACM_PROFILE_WORKSPACE');
    return bindWorkspace(device, auditProject, cwd);
  }
  requireThat(!inProjects(projectBoundaries({ workspaces: device.workspaces }), cwd),
    '工作区位于项目专属策略范围，不能使用无项目的设备授权取代', 'WORKSPACE_MISMATCH');
  return cwd;
}

export function availableAcmProfiles(policy, device, workspace) {
  return Object.entries(policy.acmProfiles ?? {}).flatMap(([id, profile]) => {
    try { workspaceForSelection(device, { acmProfile: id, workspace }, policy); } catch { return []; }
    const roles = profile.roles ?? (policy.roles?.length ? ['default', ...policy.roles] : []);
    return [{ id, roles, ...(roles.length ? { defaultRole: profile.defaultRole ?? 'default' } : {}) }];
  });
}

function readAsset(base, relative) {
  const segments = relative.split('/');
  let current = base;
  for (const [index, part] of segments.entries()) {
    current = path.join(current, part);
    const st = fs.lstatSync(current);
    requireThat(!st.isSymbolicLink() && path.relative(current, fs.realpathSync(current)) === '', '资产不能经由符号链接或重解析点');
    requireThat(index + 1 === segments.length ? st.isFile() && st.nlink === 1 : st.isDirectory(), '资产必须是普通文件或目录；禁止硬链接');
  }
  const fd = fs.openSync(current, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const st = fs.fstatSync(fd);
    requireThat(st.isFile() && st.size <= maxFile && st.nlink === 1, '资产过大或并非独立普通文件');
    const data = Buffer.alloc(st.size + 1);
    let length = 0;
    while (length < data.length) {
      const n = fs.readSync(fd, data, length, data.length - length);
      if (!n) break;
      length += n;
    }
    requireThat(length === st.size, '资产在读取时发生变动');
    return data.subarray(0, length);
  } finally { fs.closeSync(fd); }
}

function safeBody(bytes, nativeItem = null) {
  const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n');
  const metadata = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/.exec(content);
  requireThat(metadata, 'SKILL.md 需要完整的 YAML frontmatter');
  requireThat(!secretText.test(content) && !content.includes('\0'), '检测到疑似密钥或二进制内容');
  if (nativeItem?.mode === 'universal') {
    const controls = metadata[0].match(/^.*disable-model-invocation.*$/gmi) ?? [];
    requireThat(controls.length === 0 || (controls.length === 1 && /^disable-model-invocation: false[ \t]*$/.test(controls[0])),
      'Pi 原件限制隐式调用或元数据不明确，不能改成自动调用');
  }
  return content.slice(metadata[0].length);
}

// This is an allowlisted export, not a recursive package copy. Rebuild invocation metadata per engine.
function filesFor(policy, device, selection, native) {
  const engine = selection.context.engine;
  const adapter = adapters[engine];
  const contents = new Map(Object.entries(native ? {} : generatedConfig(engine)).map(([p, s]) => [p, Buffer.from(s)]));
  const roots = new Set();
  const locations = new Map();
  const reserved = (id) => engine === 'codex' && codexBundled.includes(id);
  const issues = selection.items.filter(({ id }) => reserved(id)).map(({ id }) => `${id}：能力稳定 ID 与实测 Codex 内置官方技能同名；ACM 不遮蔽或重新解释原生禁用规则`);
  let totalBytes = 0;
  // Codex has no verified extra skill root. It only reuses exact already-installed personal sources.
  if (native && engine === 'codex') return { contents, roots: [], issues };
  for (const item of selection.items.filter((x) => x.mode !== 'disabled' && !reserved(x.id))) {
    const { source, files } = policy.registry[item.id];
    try {
      requireThat(own(device.roots, source.root), `设备未配置资产根 ${source.root}`);
      const base = canonicalDirectory(device.roots[source.root], '资产根');
      roots.add(base);
      const folder = `${adapter.skills}/${item.id}`;
      const localContents = new Map();
      const sourceDirectory = path.join(base, source.path);
      if (native) {
        const containsSource = Object.values(device.workspaces ?? {}).flat().some((dir) => {
          let registered;
          try { registered = canonicalDirectory(dir, '已登记工作区'); } catch { return false; }
          return overlaps(registered, sourceDirectory);
        });
        requireThat(!containsSource, 'Pi 追加技能原件不能来自登记的业务工作区；不绕过原生项目信任');
      }
      const body = safeBody(readAsset(base, `${source.path}/SKILL.md`), native ? item : null);
      const asset = fs.realpathSync(path.join(base, source.path, 'SKILL.md'));
      const key = process.platform === 'linux' ? asset : asset.toLowerCase();
      requireThat(!locations.has(key), `来源冲突：${item.id} 和 ${locations.get(key)} 指向同一原件`, 'SOURCE_CONFLICT');
      locations.set(key, item.id);
      const explicit = item.mode === 'explicit';
      localContents.set(`${folder}/SKILL.md`, Buffer.from(`---\nname: ${item.id}\ndescription: ${JSON.stringify(item.description)}\n${explicit && engine !== 'codex' ? 'disable-model-invocation: true\n' : ''}---\n${body}`));
      if (explicit && engine === 'codex') localContents.set(`${folder}/agents/openai.yaml`, Buffer.from('policy:\n  allow_implicit_invocation: false\n'));
      for (const f of files ?? []) {
        requireThat(!secretFile.test(f) && !/(?:^|\/)SKILL\.md(?:\/|$)|(?:^|\/)openai\.ya?ml(?:\/|$)/i.test(f), '支持文件使用了私密、隐藏或保留的文件名');
        const bytes = readAsset(base, `${source.path}/${f}`);
        // For phase one intentionally reject binary assets; do not treat regex as a secret guarantee.
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        requireThat(!decoded.includes('\0') && !secretText.test(decoded), '支持文件含二进制内容或疑似密钥');
        localContents.set(`${folder}/${f}`, bytes);
      }
      const size = [...localContents.values()].reduce((sum, data) => sum + data.length, 0);
      requireThat(totalBytes + size <= maxBundle, '装配内容超过 16 MiB');
      totalBytes += size;
      for (const entry of localContents) contents.set(...entry);
    } catch (error) { issues.push(`${item.id}：${error instanceof AcmError ? error.message : '资产文件缺失、非 UTF-8 或不可读'}`); }
  }
  return { contents, roots: [...roots], issues };
}

function workspaceAlias(device, cwd) {
  const matches = [];
  for (const [id, p] of Object.entries(device.aliases ?? {})) {
    let local;
    try { local = canonicalDirectory(p, '工作区别名'); } catch { continue; }
    if (path.relative(local, cwd) === '') matches.push(id);
  }
  requireThat(matches.length < 2, '工作区有多个别名，无法确定指令选择', 'WORKSPACE_AMBIGUOUS');
  return matches[0] ?? null;
}

// Include the enclosing Git checkout for registered subdirectories/worktrees. No Git commands
// or project configuration are evaluated. Trust the explicitly supplied files, not the launch cwd.
const workspaceTrustRoot = Symbol('workspaceTrustRoot');
const win32DailyScope = Symbol('win32DailyScope');
export function withWin32DailyScope(device) { return { ...device, [win32DailyScope]: true }; }
export function withWorkspaceTrust(device, { engine, workspace }) {
  if (!['codex', 'pi', 'claude'].includes(engine)) return device;
  const cwd = canonicalDirectory(workspace, '工作区');
  for (let dir = cwd; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })) return { ...device, [workspaceTrustRoot]: dir };
  }
  return device;
}

function projectBoundaries(device) {
  const roots = new Set();
  const paths = [...Object.values(device.workspaces ?? {}).flat(), ...(device.allowedWorkspaces ?? []), ...Object.values(device.acmProfiles ?? {}).flat()];
  if (device[workspaceTrustRoot]) paths.push(device[workspaceTrustRoot]);
  for (const dir of paths) {
    let local;
    try { local = fs.realpathSync(dir); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    roots.add(local);
    for (let p = local;; p = path.dirname(p)) {
      try { fs.lstatSync(path.join(p, '.git')); roots.add(p); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (p === path.dirname(p)) break;
    }
  }
  return [...roots];
}
const inProjects = (roots, file) => roots.some((root) => {
  const rel = path.relative(root, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
});
function requireTrustedPath(device, directories, ...files) {
  const roots = projectBoundaries(device);
  for (const file of files) {
    const canonical = fs.realpathSync(file);
    const st = fs.lstatSync(file);
    requireThat((directories ? st.isDirectory() && file === canonical : st.isFile() && st.nlink === 1) &&
      !inProjects(roots, file) && !inProjects(roots, canonical),
      'ACM 策略与设备文件必须由操作者在受管工作区及其 Git 根之外明确指定；不能使用项目配置或文件链接', 'CONFIG_TRUST');
    if (posixHost) {
      for (const origin of new Set([file, canonical])) {
        for (let p = origin;; p = path.dirname(p)) {
          const entry = fs.statSync(p);
          const stickyParent = p !== origin && entry.isDirectory() && (entry.mode & 0o1000) !== 0;
          requireThat((entry.uid === process.getuid() || entry.uid === 0) && (!(entry.mode & 0o022) || stickyParent),
            'ACM 策略、设备文件及其父目录不得由其他用户写入（系统粘滞目录除外）', 'CONFIG_TRUST');
          if (path.dirname(p) === p) break;
        }
      }
    }
  }
}

export function requireTrustedConfiguration(device, ...files) {
  requireTrustedPath(device, false, ...files);
}

function approvedSkillLink(device, root, directory, candidate) {
  const id = path.basename(candidate);
  if (!directory || path.dirname(candidate) !== directory || !isId(id)) return false;
  const target = path.join(root, id);
  if (path.resolve(directory, fs.readlinkSync(candidate)) !== target ||
      !fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) return false;
  if (fs.realpathSync(candidate) !== target) return false;
  requireTrustedPath(device, true, directory, target);
  const file = path.join(target, 'SKILL.md');
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  requireTrustedConfiguration(device, file);
  return findSkills().nameOf(file) === id;
}

function overlapsDiscovery(device, root, directories, agentSkills, codexSkills, id) {
  const pending = [...directories], seen = new Set(), links = new Set();
  let budget = 24000;
  while (pending.length) {
    requireThat(--budget >= 0, '无法在预算内核对原生技能发现目录的链接', 'ASSET_ROOT');
    const candidate = pending.pop();
    if (overlaps(root, candidate)) return true;
    const entry = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink() && !links.has(candidate)) {
      // Keep verified legacy Codex entries usable without creating a second
      // discovery entry when the caller requests the same skill.
      if (approvedSkillLink(device, root, agentSkills, candidate) ||
          (path.basename(candidate).toLowerCase() !== id && approvedSkillLink(device, root, codexSkills, candidate))) continue;
      links.add(candidate);
      const target = path.resolve(path.dirname(candidate), fs.readlinkSync(candidate));
      let parent = target;
      while (!fs.existsSync(parent)) {
        requireThat(parent !== path.dirname(parent), 'Unreachable discovery volume', 'ASSET_ROOT');
        parent = path.dirname(parent);
      }
      if (overlaps(root, path.join(fs.realpathSync(parent), path.relative(parent, target)))) return true;
      pending.push(target);
    }
    if (!fs.existsSync(candidate)) continue;
    const real = fs.realpathSync(candidate);
    if (overlaps(root, real)) return true;
    if (seen.has(real) || !fs.statSync(real).isDirectory()) continue;
    seen.add(real);
    for (const entry of fs.readdirSync(real, { withFileTypes: true })) {
      if (entry.isDirectory() || entry.isSymbolicLink()) pending.push(path.join(real, entry.name));
    }
  }
  return false;
}

export function skillDestination(device, kind, id, ambient = process.env) {
  if (process.platform === 'win32') ambient = { ...ambient, HOME: ambient.USERPROFILE };
  requireThat(['personal', 'third-party'].includes(kind), '技能来源需选择 personal 或 third-party');
  requireThat(isId(id), '技能 ID 需要安全的目录名');
  const root = device.roots?.[`skills-${kind}`];
  const opposite = device.roots?.[kind === 'personal' ? 'skills-third-party' : 'skills-personal'];
  requireThat(root && canonicalDirectory(root, '既有技能库') === root, '技能库须由设备明确指向既有本机实体目录', 'ASSET_ROOT');
  requireTrustedPath(device, true, root);
  fs.accessSync(root, fs.constants.W_OK | fs.constants.X_OK);
  if (opposite) requireThat(!overlaps(root, canonicalDirectory(opposite, '另一技能库')), '自研与第三方技能库不能重叠', 'ASSET_ROOT');
  const discovered = [ambient.CODEX_HOME, ambient.PI_CODING_AGENT_DIR, ambient.CLAUDE_CONFIG_DIR, ambient.DSH_HOME]
    .filter(value => path.isAbsolute(value ?? '')).map(value => path.join(value, 'skills'));
  if (path.isAbsolute(ambient.HOME ?? '')) {
    discovered.push(...['.agents/skills', '.codex/skills', '.claude/skills', '.pi/agent/skills', '.dsh/skills']
      .map(value => path.join(ambient.HOME, value)));
  }
  const codexRoot = ambient.CODEX_HOME ?? (path.isAbsolute(ambient.HOME ?? '') ? path.join(ambient.HOME, '.codex') : undefined);
  const codexSkills = path.isAbsolute(codexRoot ?? '') ? path.join(codexRoot, 'skills') : undefined;
  if (path.isAbsolute(codexRoot ?? '')) discovered.push(path.join(codexRoot, 'plugins/cache'));
  if (posixHost) discovered.push('/etc/codex/skills');
  for (const workspace of projectBoundaries(device)) {
    for (let dir = workspace; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      discovered.push(path.join(dir, '.agents/skills'), path.join(dir, '.codex/skills'));
    }
  }
  requireThat(!/(?:^|\/)(?:\.agents|\.codex|\.claude|\.dsh|\.pi(?:\/agent)?)\/skills(?:\/|$)/i.test(root.split(path.sep).join('/')) &&
    !overlapsDiscovery(device, root, new Set(discovered), ambient.HOME && path.join(ambient.HOME, '.agents/skills'), codexSkills, id),
    '资产库必须独立于引擎自动发现目录', 'ASSET_ROOT');
  const destination = path.join(root, id);
  const collisions = fs.readdirSync(root).filter(name => name.toLowerCase() === id.toLowerCase());
  requireThat(!collisions.length || (collisions.length === 1 && collisions[0] === id), '技能目标含大小写冲突', 'ASSET_CONFLICT');
  const current = fs.lstatSync(destination, { throwIfNoEntry: false });
  if (current) requireTrustedPath(device, true, destination);
  return { kind, id, root, destination, exists: Boolean(current) };
}

// Explicit installation only. Resolving or launching a Profile never writes HOME.
export function linkSkill(device, kind, id, ambient = process.env) {
  if (process.platform === 'win32') ambient = { ...ambient, HOME: ambient.USERPROFILE };
  requireThat((posixHost || process.platform === 'win32') && isLocalPath(ambient.HOME, process.platform), 'Expected a local home directory', 'ASSET_ROOT');
  const { destination, exists } = skillDestination(device, kind, id, ambient);
  requireThat(exists && !codexBundled.includes(id), 'Missing or reserved skill', 'ASSET_CONFLICT');
  const other = device.roots[kind === 'personal' ? 'skills-third-party' : 'skills-personal'];
  if (other) {
    requireTrustedPath(device, true, other);
    requireThat(!fs.readdirSync(other).some(name => name.toLowerCase() === id), 'Duplicate skill ID', 'ASSET_CONFLICT');
  }
  const file = path.join(destination, 'SKILL.md');
  requireTrustedConfiguration(device, file);
  const inventory = findSkills();
  inventory.scan(destination, 'personal', false, new Set(), true);
  requireThat(inventory.list.size === 1 && inventory.list.get(file)?.name === id, 'Expected one matching SKILL.md', 'ASSET_CONFLICT');
  const directory = path.join(ambient.HOME, '.agents/skills');
  requireTrustedPath(device, true, ambient.HOME);
  for (const dir of [path.dirname(directory), directory]) {
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { mode: 0o700 });
    requireTrustedPath(device, true, dir);
  }
  const entry = path.join(directory, id);
  const matches = fs.readdirSync(directory).filter(name => name.toLowerCase() === id);
  if (matches.length) {
    requireThat(matches.length === 1 && matches[0] === id && fs.lstatSync(entry).isSymbolicLink() &&
      fs.realpathSync(entry) === destination, 'Existing discovery entry differs', 'ASSET_CONFLICT');
    return { entry, destination, created: false };
  }
  fs.symlinkSync(destination, entry, process.platform === 'win32' ? 'junction' : 'dir');
  return { entry, destination, created: true };
}

export function verifyPolicyRoot(file, devicePath, device, { allowMissingCommon = false } = {}) {
  const root = path.dirname(file);
  const target = fs.realpathSync(root);
  if (root !== target) {
    const stat = fs.lstatSync(root);
    requireThat(stat.isSymbolicLink() && fs.realpathSync(path.dirname(root)) === path.dirname(root) &&
      ((posixHost && [process.getuid(), 0].includes(stat.uid)) ||
        (process.platform === 'win32' && isLocalPath(target, 'win32') &&
          target === path.join(process.env.USERPROFILE, '.local/share/acm/vault/07_AI-Assets/acm') &&
          root === path.join(process.env.USERPROFILE, '.agents/acm'))) &&
      device?.policyRoot === target && fs.readlinkSync(root) === target,
      'ACM HOME 整体软链必须指向设备 policyRoot 固定的绝对实体目录', 'CONFIG_TRUST');
  }
  if (root !== target || device?.policyRoot === target) {
    const lexicalDevice = path.resolve(devicePath);
    requireThat(!inProjects([root, target], lexicalDevice) && !inProjects([root, target], fs.realpathSync(lexicalDevice)),
      '共享 ACM HOME 必须使用外置设备 TOML', 'CONFIG_TRUST');
    requireTrustedConfiguration(device, lexicalDevice);
  }
  // Reject interior redirects even when the shared root itself was approved.
  const physicalFile = path.join(target, path.basename(file));
  const state = fs.lstatSync(physicalFile, { throwIfNoEntry: false });
  if (allowMissingCommon && !state) return physicalFile;
  requireThat(state?.isFile(),
    'ACM config.toml 必须是独立的实体文件', 'CONFIG_TRUST');
  if (root !== target) requireTrustedConfiguration(device, file, physicalFile);
  return physicalFile;
}

export function requireExecutableOutsideWorkspace(device, ...files) {
  const roots = projectBoundaries(device);
  requireThat(files.every(file => !inProjects(roots, file)), '引擎入口不能来自受管工作区；请使用操作者信任的 PATH 或设备入口', 'CONFIG_TRUST');
}

export function normalizedInstruction(bytes, limit = 8192) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n').trim();
  requireThat(text && Buffer.byteLength(text) <= limit && !text.includes('\0') && !secretText.test(text), '指令为空、过大或含疑似密钥');
  return text;
}

function nativeCatalog(engine, workspace, combinedSize, codexRoot) {
  if (engine !== 'codex') return true;
  // Conservative size bound; Codex still owns the native discovery order and budget.
  let size = combinedSize;
  const dirs = new Set([codexRoot]);
  for (let p = workspace;; p = path.dirname(p)) {
    dirs.add(p);
    if (p === path.dirname(p)) break;
  }
  for (const p of dirs) {
    for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
      try {
        const st = fs.statSync(path.join(p, name));
        if (!st.isFile()) return false;
        size += st.size + 2;
      } catch (error) { if (error.code !== 'ENOENT') return false; }
    }
  }
  return size <= 30 * 1024;
}

function composeInstructions(selection, device, workspace, projectRoots, nativeHome) {
  const result = { fragments: [], issues: [], limitations: [], roots: [], target: null, bytes: null };
  if (!selection.instructions.length) return result;
  const nativeTarget = instructionTargets[selection.context.engine];
  const digestIds = new Map(), blocks = [];
  for (const { id, source, layer, requiresNative } of selection.instructions) {
    try {
      requireThat(own(device.roots, source.root), '设备未配置指令资产根');
      const base = canonicalDirectory(device.roots[source.root], '指令资产根');
      requireThat(!inProjects(projectRoots, path.resolve(device.roots[source.root], source.path)) &&
        !inProjects(projectRoots, path.join(base, source.path)), '指令原件不能来自已登记的业务工作区或其 Git 根');
      const text = normalizedInstruction(readAsset(base, source.path));
      const sha256 = hash(text);
      requireThat(!digestIds.has(sha256), `指令内容重复：${id} / ${digestIds.get(sha256)}`);
      digestIds.set(sha256, id);
      const approved = own(device.instructionApprovals, id) && device.instructionApprovals[id] === sha256;
      blocks.push(`## ${id}\n\n${text}`);
      result.roots.push(base);
      result.fragments.push({ id, source, layer, sha256, approved, requiresNative: requiresNative === true });
    } catch (error) { result.issues.push(`指令 ${id}：${error instanceof AcmError ? error.message : '原件缺失、非 UTF-8 或不可读'}`); }
  }
  if (!blocks.length) return result;
  const text = `# ACM 已选工作约定\n\n这些片段不覆盖安全政策或仓库原生指令。\n\n${blocks.join('\n\n')}\n`;
  const size = Buffer.byteLength(text);
  if (size > 8192) { result.issues.push('合成指令超过 8 KiB，不截断或覆盖仓库原生指令'); return result; }
  const reasons = [];
  if (nativeTarget === instructionPreview) reasons.push('当前引擎没有保留原生发现的可靠注入方式');
  if (result.fragments.some((f) => !f.approved)) reasons.push('有片段未获本设备逐内容批准');
  if (!nativeCatalog(selection.context.engine, workspace, size, nativeHome)) reasons.push('无法保证 Codex 原生指令预算');
  if (reasons.length) {
    const message = `合成指令仅供预览：${reasons.join('；')}`;
    result.limitations.push(message);
    if (result.fragments.some((f) => f.requiresNative)) result.issues.push(`存在必需原生指令。${message}`);
  }
  result.target = reasons.length ? instructionPreview : nativeTarget;
  result.bytes = Buffer.from(text);
  return result;
}

function skillPaths(config, device, projectOwns, engine, items, acmProfile, configRoot) {
  if (!config.shared.length && !config.profile.length) return [];
  requireThat(engine === 'codex' && !items.length, 'Codex skills.config 不与旧 registry 选择模式同时使用', 'SKILL_CONFIG');
  const composed = new Map();
  for (const [rows, origin] of [[config.shared, 'config.toml'], [config.profile, `profiles/${acmProfile}.toml`]]) {
    const layer = new Set();
    for (const row of rows) {
      let file, anchor;
      if (path.isAbsolute(row.path)) file = path.normalize(row.path);
      else if (row.path.startsWith('@')) {
        const [root, ...relative] = row.path.slice(1).split('/');
        requireThat(relative.length > 0 && own(device.roots, root), 'skills.config 的 @根 ID 必须引用已登记设备资产根', 'SKILL_CONFIG');
        anchor = canonicalDirectory(device.roots[root], '技能资产根');
        file = path.join(anchor, ...relative);
        requireThat(!projectOwns(path.resolve(device.roots[root], ...relative)), 'skills.config 不得来自项目', 'SKILL_CONFIG');
      } else {
        anchor = canonicalDirectory(configRoot, 'ACM 共用配置根');
        file = path.join(anchor, row.path);
      }
      let canonical;
      try {
        canonical = fs.realpathSync(file);
        const info = fs.statSync(canonical);
        requireThat(info.isFile() && info.size <= maxFile, 'skills.config 不是可核验的 SKILL.md', 'SKILL_CONFIG');
      } catch (error) {
        if (error instanceof AcmError) throw error;
        throw new AcmError('SKILL_CONFIG', 'skills.config 路径缺失或不可读取；不会新装技能');
      }
      requireThat(!anchor || inProjects([anchor], canonical), 'skills.config 链接越出可信根；外部原件用独立设备映射', 'SKILL_CONFIG');
      requireThat(!projectOwns(file) && !projectOwns(canonical), 'skills.config 不得来自项目', 'SKILL_CONFIG');
      requireThat(!layer.has(canonical), `skills.config 在 ${origin} 重复指向同一规范化原件`, 'SKILL_CONFIG_DUPLICATE');
      layer.add(canonical);
      composed.set(canonical, { path: file, canonical, enabled: row.enabled, origin });
    }
  }
  return [...composed.values()];
}

export function assemblyAssets(device) {
  const trust = file => requireTrustedConfiguration(device, file);
  const readReference = (kind, relative) => {
    requireThat(own(device.roots, kind), `设备未指向既有 ${kind} 来源`, 'ASSEMBLY_REFERENCE');
    const root = device.roots[kind];
    requireTrustedPath(device, true, root);
    const canonical = path.join(root, relative);
    trust(canonical);
    const bytes = readAsset(root, relative);
    if (kind === 'instructions') normalizedInstruction(bytes); // Validate only. Launch keeps the original text.
    return { canonical, body: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      approval: own(device.instructionApprovals, relative) ? device.instructionApprovals[relative] : undefined };
  };
  const locateSkill = (id, addStamp) => {
    const matches = [];
    for (const kind of ['personal', 'third-party']) {
      const dir = device.roots?.[`skills-${kind}`];
      if (!dir) continue;
      requireTrustedPath(device, true, dir);
      const names = fs.readdirSync(dir).filter(name => name.toLowerCase() === id);
      requireThat(!names.length || (names.length === 1 && names[0] === id), '可信技能库含同名目录冲突', 'ASSET_CONFLICT');
      const folder = path.join(dir, id), file = path.join(folder, 'SKILL.md');
      addStamp(folder);
      if (!names.length) continue;
      requireTrustedPath(device, true, folder);
      requireThat(fs.lstatSync(file, { throwIfNoEntry: false })?.isFile(), '可信技能库条目缺少 SKILL.md', 'ASSEMBLY_REFERENCE');
      trust(file);
      addStamp(file);
      matches.push({ kind, file });
    }
    requireThat(matches.length < 2, '自研与第三方技能库中存在同一 ID', 'ASSET_CONFLICT');
    return matches[0];
  };
  const sourceRoot = key => {
    if (!own(device.roots, key)) return null;
    const dir = device.roots[key];
    requireTrustedPath(device, true, dir);
    return dir;
  };
  return { trust, readReference, locateSkill, sourceRoot };
}

export function prepare(policy, device, context, { ambient, home, configRoot, configurationSources = [], inspectNativeSources = true } = {}) {
  // Validate the device before interpreting local path data.
  resolveSelection(policy, device, { ...context, alias: null, platform: process.platform });
  requireThat(context.engine, '装配需要明确 --engine', 'ENGINE_REQUIRED');
  const workspace = workspaceForSelection(device, context, policy);
  const alias = policy.version === 2 || device[workspaceTrustRoot] && context.project === undefined && !own(policy, 'codexContracts')
    ? null : workspaceAlias(device, workspace);
  const selection = resolveSelection(policy, device, { ...context, alias, platform: process.platform });
  const binding = device.native?.[selection.context.project]?.[context.engine];
  const isCodex = context.engine === 'codex';
  const preserving = isCodex || Boolean(binding);
  const projectRoots = projectBoundaries(device);
  const projectOwns = (file) => inProjects(projectRoots, file);
  const skillRows = skillPaths(selection.skillConfig, device, projectOwns, context.engine, selection.items, context.acmProfile, configRoot);
  const { contents, roots, issues } = filesFor(policy, device, selection, preserving);
  const environment = ambient ?? process.env;
  const codexRoot = environment.CODEX_HOME ?? path.join(home ?? (process.platform === 'win32' ? environment.USERPROFILE : environment.HOME) ?? '/', '.codex');
  const instruction = composeInstructions(selection, device, workspace, projectRoots, codexRoot);
  if (instruction.bytes) contents.set(instruction.target, instruction.bytes);
  const sourceOf = (id, enabled, metadataOnly = false) => {
    const { source } = policy.registry[id];
    if (!['personal', 'legacy'].includes(source.kind) || !own(device.roots, source.root)) {
      requireThat(!enabled, `Codex ${id} 未登记可复用的个人来源`);
      return null;
    }
    const base = canonicalDirectory(device.roots[source.root], '资产根');
    const file = `${source.path}/SKILL.md`;
    const full = path.join(base, file);
    if (isCodex) requireThat(!projectOwns(full) && !projectOwns(path.resolve(device.roots[source.root], file)), 'Codex 个人技能不能来自受管项目');
    try {
      if (metadataOnly) {
        const st = fs.lstatSync(full);
        requireThat(st.isFile() && st.nlink === 1 && fs.realpathSync(full) === full, '不能核对原件身份');
      } else readAsset(base, file);
    } catch (error) { if (!enabled && error.code === 'ENOENT') return null; throw error; }
    return full;
  };
  let contractRoot;
  const contractSourceOf = (id) => {
    const root = selection.codexContract.sourceRoot;
    requireThat(own(device.roots, root), '缺少旧选择集的可信原件根');
    contractRoot ??= canonicalDirectory(device.roots[root], '合同技能资产根');
    const relative = `${id}/SKILL.md`, file = path.join(contractRoot, relative);
    requireThat(!projectOwns(file) && !projectOwns(path.resolve(device.roots[root], relative)), '合同技能不能来自受管项目');
    readAsset(contractRoot, relative);
    return file;
  };
  const assemblyOptions = selection.assembly ? { assembly: selection.assembly, ...assemblyAssets(device),
    win32Daily: device[win32DailyScope] === true,
    configurationSources: [...configurationSources, ...Object.values(device.roots ?? {}), ...(configRoot ? [configRoot] : [])],
    approveSkillLink: (root, directory, candidate) => approvedSkillLink(device, root, directory, candidate),
    trustDirectory: dir => requireTrustedPath(device, true, dir),
    trustExecutable: file => requireExecutableOutsideWorkspace(device, file, fs.realpathSync(file)) } : undefined;
  const native = preserving ? nativePlan(context.engine, binding, workspace, selection.items, sourceOf,
    instruction.target && instruction.target !== instructionPreview, ambient, home, projectOwns, context.codexProfile, selection.codexContract, contractSourceOf, skillRows, assemblyOptions) : null;
  const pollution = policy.version === 2
    ? (inspectNativeSources ? contamination(context.engine, workspace, ambient, home, { blocked: false }) : [])
    : native ? [] : contamination(context.engine, workspace, ambient, home);
  const { version, explicit, limitations } = adapterInfo(context.engine);
  const files = [...contents].map(([name, bytes]) => ({ name, sha256: hash(bytes), bytes: bytes.length })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const blocks = [...selection.issues, ...issues, ...instruction.issues, ...(native?.issues ?? [])];
  if (!isCodex && hasAssemblyRequests(selection.assembly)) {
    for (const [kind, rows] of [['MCP', selection.assembly.mcp], ['Hook', selection.assembly.hooks.selection ?? []]]) {
      for (const row of rows.filter(item => item.required)) blocks.push(`${process.platform}/${context.engine} 缺少必需 ${kind} ${row.id} 的原生会话适配`);
    }
    blocks.push(`${context.engine} 暂无 version = 2 装配适配，不能忽略请求`);
  }
  if (selection.codex) {
    selection.codexAssembly = assembleCodex(selection.codex).summary;
    blocks.push('完整 Codex 装配仅供预览，原生依赖、工作区授权、内容信任和运行等价尚需独立验收');
  }
  if (native && instruction.target === instructionPreview) blocks.push('原生候选要求所有选中指令可装配；不把仅预览视为切换成功');
  if (pollution.some((item) => item.blocked)) blocks.push('发现项目/系统/个人引擎配置、安全门禁或未隔离技能；拒绝装配和运行，不会修改这些目录');
  const hookSourceStatus = (hook) => {
    const root = device.roots?.[hook.source.root];
    if (!root) return 'unmapped';
    try {
      const base = canonicalDirectory(root, 'Hook 资产根');
      const candidate = path.join(base, hook.source.path);
      return fs.statSync(candidate).isDirectory() && path.relative(fs.realpathSync(candidate), candidate) === '' ? 'present-unreviewed' : 'unsafe';
    } catch { return 'missing'; }
  };
  const hooks = selection.hooks.map((hook) => ({ ...hook, sourceStatus: hookSourceStatus(hook),
    missingDependencies: (hook.dependencies ?? []).filter((dep) => {
      const local = device.hookDependencies?.[dep];
      if (!local) return true;
      try { fs.accessSync(local, fs.constants.R_OK); return false; } catch { return true; }
    }) }));
  const instructions = { fragments: instruction.fragments, target: instruction.target,
    activation: !instruction.target ? 'none' : instruction.target === instructionPreview ? 'preview-only' : 'native-target-planned' };
  const official = native ? { mode: 'preserve-native-discovery', liveAccountEquivalence: 'not-tested',
    ...(isCodex ? { names: codexBundled, namesEvidence: 'synthetic-offline-stock-not-current-catalog' } : {}) } : {
    pi: { bundled: 'not-verified', extensionSkills: 'extension-discovery-off', installed: 'not-migrated' },
    claude: { bundled: 'not-verified', officialPlugins: 'managed-policy-may-apply', installed: 'not-migrated' },
    dsh: { bundled: 'not-verified', upstream: 'disabled-in-island-profile', installed: 'not-migrated' },
  }[context.engine];
  const snapshot = { ...selection, hooks, instructions, workspace, files, issues: blocks, pollution, official, ...(native ? { native: { ...native.view, status: blocks.length ? 'blocked' : native.view.status } } : {}),
    limitations: [...limitations, ...instruction.limitations], version, explicit };
  // Digest binds generated bytes and effective selections. Native discovery notes are advisory.
  const digest = hash(JSON.stringify({ context: selection.context, workspace, items: selection.items, hooks, tools: selection.tools, skillConfig: selection.skillConfig, instructions, files, version, native: snapshot.native, codexContract: selection.codexContract, codex: selection.codex, assembly: selection.assembly,
    launch: policy.version === 2 ? mergeLaunchVariableLayers(selectedEnvLayers(policy,
      context.acmEnvs ?? (context.acmProfile === undefined ? [] : [context.acmProfile]))) : undefined }));
  // Windows keeps TEMP below USERPROFILE. Protect all actual sources and the native state root.
  const nativeRoots = !native?.envOverrides ? [] : process.platform === 'win32'
    ? [native.view.root, path.join(native.home, '.agents'), path.join(os.userInfo().homedir, '.agents'), ...Object.values(device.roots ?? {})]
    : [native.view.root, canonicalDirectory(native.home, '原生 HOME')];
  return { view: { ...snapshot, digest }, contents, native, roots: [...new Set([...roots, ...instruction.roots, ...nativeRoots, ...(contractRoot ? [contractRoot] : [])])] };
}

export function doctor(policy, device, context, options) {
  const { view } = prepare(policy, device, context, options);
  let engine;
  try {
    const { version, expected, compatible } = probeVersion(device, context.engine, {
      ...options, nativeCodex: process.platform === 'win32' && context.engine === 'codex',
      check: (...files) => requireExecutableOutsideWorkspace(device, ...files),
    });
    engine = { version, expected, compatible };
    if (!compatible) view.issues.push(`当前版本 ${version} 未验证；预期 ${expected}`);
  } catch (error) {
    engine = { compatible: false, code: error instanceof AcmError ? error.code : 'ENGINE_PROBE' };
    view.issues.push(error instanceof AcmError ? error.message : '隔离探测失败');
  }
  if (view.native && view.issues.length) view.native.status = 'blocked';
  return { ...view, engine };
}

export function compare(current, desired) {
  const before = new Map((current?.files ?? []).map((entry) => [entry.name, entry.sha256]));
  const after = new Map(desired.files.map((entry) => [entry.name, entry.sha256]));
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const a = new Map((current?.items ?? []).map(({ id, mode }) => [id, mode]));
  const b = new Map(desired.items.map(({ id, mode }) => [id, mode]));
  const h1 = new Map((current?.hooks ?? []).map((hook) => [hook.id, JSON.stringify(hook)]));
  const h2 = new Map((desired.hooks ?? []).map((hook) => [hook.id, JSON.stringify(hook)]));
  const result = { previous: current?.digest ?? null, desired: desired.digest, issues: desired.issues,
    hooks: [...new Set([...h1.keys(), ...h2.keys()])].sort().filter((id) => h1.get(id) !== h2.get(id)),
    files: keys.filter((key) => before.get(key) !== after.get(key)).map((name) => ({ name, change: !before.has(name) ? 'add' : !after.has(name) ? 'remove' : 'modify' })),
    modes: [...new Set([...a.keys(), ...b.keys()])].sort().filter((id) => a.get(id) !== b.get(id)).map((id) => ({ id, from: a.get(id) ?? null, to: b.get(id) ?? null })) };
  if (current?.assembly || desired.assembly) result.assembly = current && !current.assembly
    ? { previous: 'unrecorded' } : compareAssembly(current?.assembly, desired.assembly);
  return result;
}
