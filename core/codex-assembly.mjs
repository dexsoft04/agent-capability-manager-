import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AcmError, isLocalPath, own, readConfig, readUserConfig, requireThat, tomlLiteral } from './config.mjs';
import { selectNativeHooks, verifyNativeHooks } from './codex-hooks.mjs';
import { assemblySize, libraryOrigin } from './assembly-size.mjs';

const check = (ok, message) => requireThat(ok, message, 'NATIVE_SELECTION');
const text = value => typeof value === 'string' && value.trim() && !value.includes('\0');
const table = value => value && typeof value === 'object' && !Array.isArray(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const normalize = value => value.replaceAll('\r\n', '\n').trim();
const present = file => fs.lstatSync(file, { throwIfNoEntry: false });
export const canProjectStdio = server => table(server) && Boolean(text(server.command)) && path.isAbsolute(server.command) &&
  (process.platform !== 'win32' || (isLocalPath(server.command, 'win32') && /\.exe$/i.test(server.command))) &&
  Object.keys(server).every(key => ['command', 'args', 'env_vars', 'enabled', 'required', 'startup_timeout_sec', 'tool_timeout_sec',
    'enabled_tools', 'disabled_tools'].includes(key)) &&
  ['args', 'env_vars', 'enabled_tools', 'disabled_tools'].every(key => !own(server, key) ||
    (Array.isArray(server[key]) && server[key].every(value => typeof value === 'string' && !value.includes('\0')))) &&
  ['enabled', 'required'].every(key => !own(server, key) || typeof server[key] === 'boolean') &&
  ['startup_timeout_sec', 'tool_timeout_sec'].every(key => !own(server, key) || (Number.isFinite(server[key]) && server[key] > 0));
// Codex reads the original role file in both discovery modes. A role sandbox setting
// stays in that file and is never converted into a parent session override.
export const canProjectAgent = role => table(role) && ['name', 'description', 'developer_instructions'].every(key => text(role[key])) &&
  Object.keys(role).every(key => key === 'sandbox_mode'
    ? process.platform === 'linux' && ['read-only', 'workspace-write'].includes(role[key])
    : ['name', 'description', 'developer_instructions', 'model', 'model_reasoning_effort'].includes(key) && text(role[key]));
const merge = (a, b) => {
  if (!table(a) || !table(b)) return b;
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(key =>
    [key, own(b, key) ? merge(own(a, key) ? a[key] : undefined, b[key]) : a[key]]));
};

function nativeToml(file, trust, addStamp) {
  addStamp(file);
  if (!present(file)) return {};
  trust(file);
  return readUserConfig(file, 'Codex native config');
}

function document(file, limit = 1024 * 1024) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    check(st.isFile() && st.size <= limit, '原生指令源不可核对或超出大小限制');
    const bytes = Buffer.alloc(st.size + 1);
    const length = fs.readSync(fd, bytes);
    check(length === st.size, '读取指令时来源改变');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length));
  } finally { fs.closeSync(fd); }
}

function projectRoleDirs(dirs, markers, addStamp) {
  check(Array.isArray(markers) && markers.every(marker => text(marker) && path.basename(marker) === marker &&
    !['.', '..'].includes(marker)), '原生项目根标记不可核对');
  // Codex loads project role directories from cwd through the nearest project root.
  // Without a root marker, cwd is itself the boundary.
  const rootIndex = dirs.findIndex(dir => markers.some(marker => {
    const file = path.join(dir, marker);
    addStamp(file);
    const metadata = fs.statSync(file, { throwIfNoEntry: false });
    if (marker !== '.git' || !metadata?.isDirectory()) return Boolean(metadata);
    const head = path.join(file, 'HEAD');
    addStamp(head);
    return Boolean(fs.statSync(head, { throwIfNoEntry: false }));
  }));
  return dirs.slice(0, rootIndex + 1 || 1);
}

export function inspectCodexSelection(assembly, { root, dirs, config, named, addStamp, trust, readReference, skills, locateSkill, nativeSkills, sourceRoot, trustDirectory, trustExecutable, bestEffort, checkNativeMcp, nativeGuidance, nativeSources }) {
  const results = {}, args = [], issues = [], fingerprints = [];
  function inspect(group, fn) {
    const argCount = args.length;
    try { return fn(); } catch (error) {
      args.length = argCount;
      issues.push(`${group}：${error instanceof AcmError ? error.message : '来源缺失或不可读取'}`);
      return { status: bestEffort ? 'skipped' : 'blocked', ...(error?.code === 'NATIVE_SKILL_UNDISCOVERED' && { asset: error.asset, nativeDiscovery: 'missing' }),
        ...(error?.code === 'NATIVE_HOOK_REVIEW_REQUIRED' && { nativeReview: error.review }) };
    }
  }
  const base = nativeToml(config, trust, addStamp);
  const overlay = named ? nativeToml(named, trust, addStamp) : {};
  const effective = merge(base, overlay);
  if (assembly.rules || assembly.instructions) {
    const guide = inspect('原生 AGENTS 发现', () => {
      const budget = effective.project_doc_max_bytes ?? 32768;
      check(Number.isSafeInteger(budget) && budget > 0, '原生 AGENTS 字节预算无效');
      const fallback = effective.project_doc_fallback_filenames ?? [];
      check(Array.isArray(fallback) && fallback.every(name => typeof name === 'string' && /^[\w.-]+$/.test(name)),
        '原生备用规则文件名不可核对');
      const markers = effective.project_root_markers ?? ['.git'];
      check(Array.isArray(markers) && markers.every(name => typeof name === 'string' && /^[\w.-]+$/.test(name) && !['.', '..'].includes(name)),
        '原生项目根标记不可核对');
      const rootIndex = dirs.findIndex(dir => markers.some(marker => {
        const file = path.join(dir, marker);
        addStamp(file);
        return present(file);
      }));
      const findGuide = (dir, names) => {
        for (const name of names) {
          const file = path.join(dir, name);
          addStamp(file);
          if (!present(file)) continue;
          let body;
          try { body = document(file); } catch (error) {
            if (bestEffort && dir === root && ['ENOENT', 'ELOOP'].includes(error.code)) {
              throw new AcmError('NATIVE_SELECTION', '原生规则文件缺失/失效');
            }
            throw error;
          }
          fingerprints.push(sha256(body));
          if (normalize(body)) return { file, body };
        }
        return null;
      };
      const names = ['AGENTS.override.md', 'AGENTS.md'];
      const user = findGuide(root, names);
      const project = dirs.slice(0, rootIndex + 1 || 1).reverse().filter(dir => dir !== root)
        .map(dir => findGuide(dir, [...names, ...fallback])).filter(Boolean);
      if (user) nativeGuidance?.push({ kind: 'rules', scope: 'User', file: user.file });
      for (const { file } of project) nativeGuidance?.push({ kind: 'rules', scope: 'Project', file });
      return { user, files: [user, ...project].filter(Boolean), budget };
    });
    if (assembly.rules) results.rules = inspect('rules.file', () => {
      const ref = readReference('rules', assembly.rules.file);
      check(guide.user, bestEffort ? '原生规则文件缺失/失效' : '未找到生效的原生用户级 AGENTS.override.md 或 AGENTS.md');
      check(fs.realpathSync(guide.user.file) === ref.canonical, `引用与生效的原生用户级 ${path.basename(guide.user.file)} 指向不同原件`);
      check(Buffer.byteLength(ref.body) <= guide.budget, '原生规则原件超出当前预算');
      const matches = guide.files.filter(entry => normalize(entry.body) === normalize(ref.body));
      if (nativeSources && matches.length > 1) {
        nativeSources.push({ kind: 'rules', id: assembly.rules.file, sources: matches.map(entry =>
          ({ scope: entry === guide.user ? 'user' : 'project', file: entry.file })) });
      }
      check(normalize(ref.body) && matches.length === 1,
        '同一整份规则在多个原生入口重复出现');
      return { file: assembly.rules.file, status: 'native-file-matched', nativeEntry: path.basename(guide.user.file), sha256: sha256(ref.body), bytes: Buffer.byteLength(ref.body) };
    });
    if (assembly.instructions) results.instructions = inspect('instructions.file', () => {
      const ref = readReference('instructions', assembly.instructions.file);
      check(guide.files && !guide.files.some(entry => normalize(entry.body).includes(normalize(ref.body))),
        '独立指令与原生 AGENTS 内容重复或原生发现不可核对');
      const digest = sha256(ref.body);
      check(text(ref.body) && Buffer.byteLength(ref.body) <= 8192, '独立指令为空或过大');
      if (own(effective, 'developer_instructions')) {
        check(effective.developer_instructions === ref.body, '原生 developer_instructions 与选定独立文件冲突');
        return { file: assembly.instructions.file, sha256: digest, status: 'native-instructions-matched', bytes: Buffer.byteLength(ref.body) };
      }
      check(!own(effective, 'model_instructions_file'), '原生 model_instructions_file 存在，无法核对重复指令');
      check(ref.approval === digest, '独立指令未获本设备逐内容批准或内容已更新');
      // Preserve all original bytes. This is a session override with the native developer role.
      args.push('-c', `developer_instructions=${JSON.stringify(ref.body).replaceAll('\x7f', '\\u007f')}`);
      return { file: assembly.instructions.file, sha256: digest, status: 'session-instructions', bytes: Buffer.byteLength(ref.body) };
    });
  }
  if (assembly.skills.length || assembly.workflows.length) {
    const requested = new Map(assembly.skills.map(row => [row.id, row.mode]));
    results.skills = assembly.skills.map(({ id, mode }) => {
      let origin = 'unknown';
      const selected = inspect(`技能 ${id}`, () => {
        const asset = locateSkill(id, addStamp);
        origin = libraryOrigin(asset?.kind);
        return skills(id, mode, asset);
      });
      return { id, mode, origin, ...selected };
    });
    results.workflows = assembly.workflows.map(({ id, mode }) => ({
      id, mode, ...inspect(`工作流 ${id}`, () => {
        const invocation = mode === 'disabled' ? 'disabled' : 'explicit';
        check(!requested.has(id) || requested.get(id) === invocation, '同名 Skill 与工作流请求冲突');
        if (requested.has(id)) {
          const result = results.skills.find(row => row.id === id);
          check(!['blocked', 'skipped'].includes(result.status), '工作流依赖的原生显式 Skill 未通过核对');
          return { status: result.status, via: 'native-skill',
            ...(result.nativePath && { nativePath: result.nativePath, placement: result.placement }) };
        }
        try { return { ...skills(id, invocation), via: 'native-skill' }; }
        catch (error) {
          throw new AcmError('NATIVE_WORKFLOW', `没有可用的原生同 ID 工作流入口（显式 Skill）：${error instanceof AcmError ? error.message : '来源不可读'}`);
        }
      }),
    }));
  }
  let externalMcp, externalMcpFile;
  if (assembly.mcp.length) results.mcp = assembly.mcp.map(row => ({
    ...row, ...inspect(`MCP ${row.id}`, () => {
      const { id, mode } = row;
      if (!externalMcp) {
        const location = sourceRoot('mcp');
        externalMcpFile = location && path.join(location, 'config.toml');
        check(!externalMcpFile || present(externalMcpFile), '可信 MCP 来源中缺少原生 config.toml');
        externalMcp = externalMcpFile ? nativeToml(externalMcpFile, trust, addStamp).mcp_servers : {};
        check(table(externalMcp), '可信 MCP 来源缺少原生 mcp_servers 表');
      }
      const native = effective.mcp_servers ?? {};
      if (nativeSources) {
        const sources = [[config, base.mcp_servers, 'user'], [named, overlay.mcp_servers, 'profile'],
          [externalMcpFile, externalMcp, 'library']].filter(([file, entries]) => file &&
            Object.keys(entries ?? {}).some(name => name.toLowerCase() === id.toLowerCase()))
          .map(([file, , scope]) => ({ scope, file }));
        if (sources.length > 1) nativeSources.push({ kind: 'mcp', id, sources });
      }
      const names = [...new Set([...Object.keys(native), ...Object.keys(externalMcp)])].filter(name => name.toLowerCase() === id.toLowerCase());
      check(names.length === 1 && names[0] === id, '原生 mcp_servers 缺少该 ID 或大小写冲突');
      const fromNative = own(native, id);
      check(!fromNative || !own(externalMcp, id) || isDeepStrictEqual(native[id], externalMcp[id]),
        '原生 MCP 与可信来源同名但定义不同');
      const server = fromNative ? native[id] : externalMcp[id];
      check(table(server) && Boolean(text(server.command)) !== Boolean(text(server.url)) &&
        (!own(server, 'enabled') || typeof server.enabled === 'boolean'), '原生 MCP 传输或状态不可核对');
      const enabled = server.enabled !== false;
      if (!fromNative && mode === 'disabled') {
        check(server.required !== true, 'MCP 来源将此服务标记为原生必需');
        return { status: 'session-omitted' };
      }
      check(enabled === (mode === 'enabled'), enabled ?
        '当前适配器不能可靠禁用已有 MCP（可能约束原生 Hook 或策略）' : '服务被原生禁用，不重新启用');
      if (fromNative) {
        if (enabled && server.command) checkNativeMcp?.(id, server.command);
        return { status: enabled ? 'native-configured' : 'native-disabled' };
      }
      check(canProjectStdio(server),
        '首次装配仅支持绝对命令的原生 stdio 定义、环境变量名称与可保留的工具限制；不会转送未知字段或内联凭据');
      trustExecutable(server.command);
      fs.accessSync(server.command, fs.constants.X_OK);
      check(fs.statSync(server.command).isFile(), 'MCP 命令入口不是普通文件');
      addStamp(server.command);
      const override = `mcp_servers.${id}=${tomlLiteral(server)}`;
      check(Buffer.byteLength(override) < 32 * 1024, 'MCP 会话定义超出参数预算');
      args.push('-c', override);
      return { status: 'session-mcp-configured' };
    }),
  }));
  if (assembly.subagents.length) results.subagents = inspect('原生子代理', () => {
    const selected = new Set(assembly.subagents.map(({ id }) => id.toLowerCase()));
    const candidates = new Map();
    const roleLocations = new Map();
    const recordRole = (id, file, scope) => {
      const key = id.toLowerCase();
      if (nativeSources && selected.has(key)) {
        roleLocations.set(key, [...(roleLocations.get(key) ?? []), { file, scope }]);
      }
    };
    const add = (id, file, definition, external) => {
      const key = id.toLowerCase();
      if (!selected.has(key)) return;
      const rows = candidates.get(key) ?? [];
      const match = rows.find(row => row.id === id && row.file === file);
      if (!match) rows.push({ id, file, definition, external });
      else if (!external) match.external = null;
      candidates.set(key, rows);
    };
    const userRoles = path.join(root, 'agents');
    const linux = process.platform === 'linux';
    const roleDirs = linux ? projectRoleDirs(dirs, effective.project_root_markers ?? ['.git'], addStamp) : dirs;
    const projectRoles = new Map(roleDirs.map(dir => [path.join(dir, '.codex/agents'), dir]));
    projectRoles.delete(userRoles);
    if (linux) {
      const nativeRoot = fs.realpathSync(root);
      for (const folder of projectRoles.keys()) {
        const configFolder = path.dirname(folder);
        if (fs.statSync(configFolder, { throwIfNoEntry: false }) && fs.realpathSync(configFolder) === nativeRoot) {
          projectRoles.delete(folder);
        }
      }
    }
    const projectNames = new Map();
    const library = sourceRoot('subagents');
    // Codex discovers roles recursively. Two native entries are duplicates
    // even when they resolve to the same installed definition.
    const discovered = new Map();
    const pending = [...new Set([userRoles, ...projectRoles.keys(), ...(library ? [library] : [])])];
    let budget = 4096;
    for (const folder of pending) {
      addStamp(folder);
      if (!present(folder)) continue;
      check(fs.lstatSync(folder).isDirectory(), '原生 agents 入口不是实体目录');
      const project = linux ? projectRoles.get(folder) : undefined;
      const external = folder === library && folder !== userRoles && !projectRoles.has(folder);
      for (const name of fs.readdirSync(folder).sort()) {
        check(--budget >= 0, '原生角色目录超出核对预算');
        if (name.startsWith('.')) continue;
        const file = path.join(folder, name);
        const entry = fs.lstatSync(file);
        if (!external && entry.isDirectory()) {
          if (project) projectRoles.set(file, project);
          pending.push(file);
          continue;
        }
        if (!name.endsWith('.toml')) {
          check(external || project || !entry.isSymbolicLink(), '无法核对原生角色目录链接');
          continue;
        }
        // Native discovery uses the definition name; an arbitrary filename is not an ID.
        if (project) {
          // Project roles belong to Codex. Inspect identifiers only for collisions
          // and never validate these files as ACM sources or project their bodies.
          const original = fs.realpathSync(file);
          const relative = path.relative(project, original);
          check(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) &&
            present(original)?.isFile(), '无法核对项目原生角色是否与所选角色同名');
          let definition;
          try { definition = readUserConfig(original, 'Codex project role'); } catch (error) {
            if (error instanceof AcmError && /：语法无效$|：键或表重复定义$/.test(error.message)) continue;
            throw error;
          }
          if (text(definition.name) && text(definition.description) && text(definition.developer_instructions) &&
            selected.has(definition.name.toLowerCase())) {
            const key = definition.name.toLowerCase();
            projectNames.set(key, [...(projectNames.get(key) ?? []), { definition, project }]);
            recordRole(definition.name, file, 'project');
            addStamp(file);
          }
          continue;
        }
        let source = file;
        if (library && entry.isSymbolicLink() && (folder === userRoles || folder.startsWith(userRoles + path.sep))) {
          // Only a direct user link to the exact installed, same-name role may be reused.
          trustDirectory(folder);
          source = path.join(library, name);
          check(fs.readlinkSync(file) === source && fs.realpathSync(file) === source, 'Unverified native role link');
          addStamp(file);
        }
        const definition = nativeToml(source, trust, addStamp);
        check(text(definition.name) && text(definition.description) && text(definition.developer_instructions), '存在不能核对的原生子代理定义');
        recordRole(definition.name, file, external ? 'library' : 'user');
        if (!external) {
          const previous = discovered.get(definition.name);
          if (previous && nativeSources && selected.has(definition.name.toLowerCase())) {
            nativeSources.push({ kind: 'subagent', id: definition.name, sources: roleLocations.get(definition.name.toLowerCase()) });
          }
          check(!previous, `重复角色 ${definition.name}，请保留一个原生入口：${previous}、${file}`);
          discovered.set(definition.name, file);
        }
        add(definition.name, source, definition, external);
      }
    }
    for (const [id, role] of Object.entries(effective.agents ?? {})) {
      if (!assembly.subagents.some(row => row.id.toLowerCase() === id.toLowerCase())) continue;
      check(table(role) && text(role.config_file), '子代理缺少已支持的原生 config_file');
      const overlayRole = own(overlay.agents, id) ? overlay.agents[id] : undefined;
      const file = path.resolve(path.dirname(own(overlayRole, 'config_file') ? named : config), role.config_file);
      check(present(file) && fs.lstatSync(file).isFile(), '子代理 config_file 不存在');
      const definition = nativeToml(file, trust, addStamp);
      check(text(definition.developer_instructions) && text(role.description ?? definition.description), '原生子代理定义不完整');
      recordRole(id, file, overlayRole ? 'profile' : 'user');
      add(id, file, definition, false);
    }
    return assembly.subagents.map(({ id, mode }) => ({
      id, mode, ...inspect(`子代理 ${id}`, () => {
        const sources = roleLocations.get(id.toLowerCase()) ?? [];
        if (nativeSources && sources.length > 1) nativeSources.push({ kind: 'subagent', id, sources });
        check(!['default', 'worker', 'explorer'].includes(id.toLowerCase()), '该名称与原生内置角色冲突');
        const rows = candidates.get(id.toLowerCase()) ?? [];
        check(rows.length === 1 && rows[0].id === id, '子代理定义缺失或同名冲突');
        const role = rows[0];
        const projectDefinitions = projectNames.get(id.toLowerCase());
        if (projectDefinitions) {
          check(mode !== 'disabled' && projectDefinitions.every(({ definition }) => isDeepStrictEqual(definition, role.definition)),
          '与 Codex 项目原生角色同名，ACM 不覆盖项目定义');
        }
        if (mode === 'disabled') {
          check(role.external, '当前 Codex 无可核验的原生按角色禁用方式');
          return { status: 'session-omitted' };
        }
        check(effective.features?.multi_agent !== false && effective.agents?.enabled !== false &&
          effective.agents?.max_depth !== 0, '原生子代理功能被关闭');
        if (projectDefinitions) {
          // A discovered file may still be ignored by Codex's effective trust stack.
          const projectRoot = roleDirs.at(-1);
          const localUntrusted = projectDefinitions.some(({ project }) =>
            (effective.projects?.[project]?.trust_level ?? effective.projects?.[projectRoot]?.trust_level) === 'untrusted');
          if (localUntrusted) issues.push(`子代理 ${id}：同名项目入口在本机配置中明示不信任，ACM 不覆盖项目角色。`);
          return { status: 'native-project-role-preserved', nativeTrust: localUntrusted ? 'locally-untrusted' : 'not-probed' };
        }
        if (!role.external) return { status: 'native-definition-matched' };
        check(canProjectAgent(role.definition), '首次装配的角色含未验证的运行或权限覆盖');
        args.push('-c', `agents.${id}.config_file=${tomlLiteral(role.file)}`,
          '-c', `agents.${id}.description=${tomlLiteral(role.definition.description)}`);
        return { status: 'session-agent-configured' };
      }),
    }));
  });
  if (assembly.hooks.require_native || assembly.hooks.selection?.length) results.hooks = inspect('原生 Hooks', () => {
    check(effective.features?.hooks !== false && effective.allow_managed_hooks_only !== true, '原生配置禁止此类 Hook');
    const json = path.join(root, 'hooks.json');
    addStamp(json);
    const sources = [{ file: config, data: base.hooks ?? {} }];
    if (named) sources.push({ file: named, data: overlay.hooks ?? {} });
    const readHooks = file => {
      trust(file);
      const declaration = readConfig(file, 'Codex hooks.json');
      check(table(declaration?.hooks) && !own(declaration.hooks, 'state') &&
        Object.keys(declaration).every(key => ['description', 'hooks'].includes(key)), 'hooks.json 声明无效');
      return declaration.hooks;
    };
    if (present(json)) sources.push({ file: json, data: readHooks(json) });
    const states = effective.hooks?.state ?? {};
    if (!assembly.hooks.selection?.length) return { bindings: verifyNativeHooks(sources, states), status: 'native-trust-matched' };
    const library = sourceRoot('hooks');
    const external = [];
    if (library) for (const name of ['config.toml', 'hooks.json']) {
      const file = path.join(library, name);
      addStamp(file);
      if (!present(file) || sources.some(source => source.file === file)) continue;
      const data = name === 'config.toml' ? nativeToml(file, trust, addStamp).hooks ?? {} : readHooks(file);
      check(table(data), '可选原生 Hook 来源的事件表无效');
      external.push({ file, data });
    }
    const { resolutions, data } = selectNativeHooks(assembly.hooks.selection, sources, external, trust, addStamp);
    let bindings = (assembly.hooks.require_native || resolutions.some(row => row.status === 'native-hook-matched')) ?
      verifyNativeHooks(sources, states) : [];
    if (Object.keys(data).length) {
      const file = path.resolve('/<session-flags>/config.toml');
      bindings = verifyNativeHooks([...sources, { file, data, optional: true }], states);
    }
    for (const [event, groups] of Object.entries(data)) {
      const override = `hooks.${event}=${tomlLiteral(groups)}`;
      check(Buffer.byteLength(override) < 32 * 1024, 'Hook 会话定义超出参数预算');
      args.push('-c', override);
    }
    return { bindings, selection: resolutions, status: Object.keys(data).length ? 'session-hook-trust-matched' : 'native-hook-selection-matched' };
  });
  const selectedSkills = results.skills ?? [];
  const nativeRows = nativeSkills(effective.plugins ?? {});
  const skillRows = [...selectedSkills, ...nativeRows.filter(row => !selectedSkills.some(selected => selected.id === row.id))];
  const size = assemblySize(skillRows, results.mcp, [results.rules, results.instructions], { inventoriesNativeSkills: true });
  if (skillRows.length) results.skills = skillRows.map(({ indexBytes, ...row }) => row);
  if (size) results.assemblySize = size;
  return { results, args, issues, fingerprints };
}
