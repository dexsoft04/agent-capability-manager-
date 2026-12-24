import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { AcmError, isLocalPath, requireThat, own } from './config.mjs';
import { windowsNpmEntry } from './windows-npm.mjs';

// Pin native versions by host. Test macOS candidates in the native CI matrix.
function codexVersions(platform) {
  if (platform === 'win32') return ['0.180.0', '0.179.0', '0.177.4'];
  if (platform === 'darwin') return ['0.178.0', '0.179.0'];
  return platform === 'linux' ? ['0.178.0', '0.179.0', '0.180.0'] : ['0.178.0'];
}
export const adapters = Object.freeze({
  codex: { version: codexVersions(process.platform)[0], skills: 'runtime/home/.agents/skills', explicit: 'agents/openai.yaml', auth: ['OPENAI_API_KEY'], limitations: [] },
  pi: { version: '1.10.0', skills: 'bundle/skills', explicit: 'SKILL.md', auth: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY'], limitations: [] },
  claude: { version: '2.1.351', skills: 'runtime/claude/skills', explicit: 'SKILL.md', auth: ['ANTHROPIC_API_KEY'], limitations: ['Claude --bare 仍允许企业策略/内置能力；未验证本版实际技能调用目录'] },
  dsh: { version: '0.3.0-rc.3', skills: 'runtime/dsh/skills', explicit: 'SKILL.md', auth: ['DEEPSEEK_API_KEY'], limitations: ['仅验证 headless profile 的离线装配与解析；不会载入 upstream 官方插件提供者，不适合替换依赖它们的环境；不承诺 TUI 或端到端模型调用'] },
});

export const instructionTargets = Object.freeze({ codex: 'runtime/codex/AGENTS.md', pi: 'runtime/pi/AGENTS.md',
  dsh: 'runtime/dsh/AGENTS.md', claude: 'bundle/instructions.preview.md' });
export const instructionPreview = 'bundle/instructions.preview.md';
export const codexBundled = Object.freeze(['create-statusline', 'imagegen', 'openai-docs', 'review-agent', 'skill-creator', 'skill-installer']);

export function generatedConfig(engine) {
  if (engine === 'codex') return { 'runtime/codex/config.toml': '[features]\nplugins = false\n' };
  if (engine === 'dsh') return { 'bundle/dsh.patch.yml': `- id: upstream-skills
  disabled: true
- id: skill-filesystem
  config:
    includeDefaultRoots: false
    watch: false
    customSkillDirs: !!js "[process.env.DSH_HOME + '/skills']"
` };
  return {};
}

const baseEnvironment = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'COLORTERM', 'NO_COLOR',
  'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'PATHEXT', 'COMSPEC', 'USERNAME', 'USER', 'LOGNAME'];
const privateLayout = ['home', 'tmp', 'config', 'cache', 'data', 'state'];
export function engineEnvironment(session, engine, { auth = false, ambient = process.env } = {}) {
  const runtime = path.join(session, 'runtime');
  const dir = (value) => path.join(runtime, value);
  const env = {};
  const keep = [...baseEnvironment, ...(auth ? adapters[engine].auth : [])];
  for (const key of keep) {
    const match = process.platform === 'win32' ? Object.keys(ambient).find((v) => v.toUpperCase() === key) : key;
    if (match && typeof ambient[match] === 'string') env[key] = ambient[match];
  }
  Object.assign(env, { HOME: dir('home'), USERPROFILE: dir('home'), TMPDIR: dir('tmp'), TMP: dir('tmp'), TEMP: dir('tmp'),
    XDG_CONFIG_HOME: dir('config'), XDG_CACHE_HOME: dir('cache'), XDG_DATA_HOME: dir('data'), XDG_STATE_HOME: dir('state'),
    XDG_RUNTIME_DIR: dir('tmp'), APPDATA: dir('config'), LOCALAPPDATA: dir('data'), DISABLE_TELEMETRY: '1',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull });
  if (process.platform === 'win32') {
    const home = path.parse(env.HOME);
    env.HOMEDRIVE = home.root.slice(0, 2);
    env.HOMEPATH = env.HOME.slice(2);
  }
  if (engine === 'codex') env.CODEX_HOME = dir('codex');
  if (engine === 'pi') Object.assign(env, { PI_CODING_AGENT_DIR: dir('pi'), PI_CODING_AGENT_SESSION_DIR: dir('pi-sessions'), PI_OFFLINE: '1' });
  if (engine === 'claude') Object.assign(env, { CLAUDE_CONFIG_DIR: dir('claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' });
  if (engine === 'dsh') Object.assign(env, { DSH_HOME: dir('dsh'), DSH_TELEMETRY_DISABLED: '1' });
  return env;
}

export function makeRuntime(session, engine) {
  const names = [...privateLayout, ...(engine === 'pi' ? ['pi', 'pi-sessions'] : [engine])];
  for (const name of names) fs.mkdirSync(path.join(session, 'runtime', name), { recursive: true, mode: 0o700 });
}

function validatePrompt(prompt, code = 'INVALID') {
  if (prompt !== undefined) requireThat(typeof prompt === 'string' && prompt.trim() && !/^[-@]/.test(prompt) &&
    !/[\u0000-\u001f\u007f]/.test(prompt) && prompt.length <= 8192, '只接受一个非选项、非 @ 文件的单行 prompt', code);
}

// Forward positional prompts only. This cannot be used to override control flags or restore a session.
export function engineArgs(session, engine, items, prompt) {
  validatePrompt(prompt);
  const flags = {
    codex: ['--strict-config'],
    pi: ['--no-skills', '--no-extensions', '--no-mcp', '--no-prompt-templates', '--no-themes', '--offline',
      ...items.filter((x) => x.mode !== 'disabled').flatMap(({ id }) => ['--skill', path.join(session, adapters.pi.skills, id)])],
    claude: ['--bare', '--setting-sources', 'user', '--strict-mcp-config'],
    dsh: ['--profile', 'headless', '--patch', path.join(session, 'bundle/dsh.patch.yml')],
  };
  return [...flags[engine], ...(prompt === undefined ? [] : engine === 'dsh' ? ['--', prompt] : [prompt])];
}

export const isCodexProfile = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
export const codexProfileOption = (token) => /^(?:--profile(?:=(.*))?|-p(?:(?:=)?(.+))?)$/.exec(token);

// Preserve original Codex argv and fail closed on unverified options.
export function inspectAgentArgs(context, args) {
  const conflict = '此原生选项未验证能保留工作区、审批、Hooks 或配置叠加；请用 acm preview --engine codex -- 核对';
  requireThat(Array.isArray(args) && args.length <= 256 && args.every(arg => typeof arg === 'string' && !arg.includes('\0')), conflict, 'ENGINE_ARGS');
  if (context.engine !== 'codex') {
    requireThat(context.codexProfile === undefined, '原生配置选择与引擎不匹配', 'ENGINE_ARGS');
    requireThat(args.length <= 1, '此适配器限用一个位置提示，暂不透传原生选项', 'ENGINE_ARGS');
    validatePrompt(args[0], 'ENGINE_ARGS');
    return { context, prompt: args[0] };
  }
  let profile, beforeCommand = true, appServer = false, transport = false, hooksState;
  const commands = new Set(['agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'app-server', 'remote-control',
    'completion', 'update', 'doctor', 'sandbox', 'debug', 'resume', 'queue', 'archive', 'delete', 'migrate-rollouts',
    'migrate-nfs-db', 'unarchive', 'fork', 'exec-server', 'features', 'help']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (appServer) {
      const stdio = arg === '--stdio' || arg === '--listen=stdio://' ||
        (arg === '--listen' && args[++i] === 'stdio://');
      requireThat(stdio && !transport, '受管 Codex App Server 只接受 stdio 传输', 'ENGINE_ARGS');
      transport = true;
      continue;
    }
    if (arg === '--') break;
    if (!arg.startsWith('-') || arg === '-') {
      if (beforeCommand && arg === 'app-server') {
        requireThat(process.platform === 'linux' && profile === undefined,
          '受管 Codex App Server 目前只验证 Linux 的默认原生配置入口', 'ENGINE_ARGS');
        appServer = true;
        continue;
      }
      requireThat(!beforeCommand || !commands.has(arg), '子命令可能切换加载器或恢复旧会话；ACM 入口只验证 Codex 新会话', 'ENGINE_ARGS');
      beforeCommand = false;
      continue;
    }
    const selection = codexProfileOption(arg);
    if (selection) {
      requireThat(profile === undefined, '只可选择一次 Codex 原生 -p/--profile', 'ENGINE_ARGS');
      profile = selection[1] ?? selection[2] ?? args[++i];
      requireThat(isCodexProfile(profile), 'Codex 原生 profile 须为安全单段名称', 'ENGINE_ARGS');
    } else if (/^(?:--no-alt-screen|--no-daemon|--strict-config|--help|-h|--version|-V)$/.test(arg)) {
      continue;
    } else if (arg === '-m' || arg === '--model' || arg === '-i' || arg === '--image') {
      const value = args[++i];
      requireThat(value?.length && !value.startsWith('-'), '原生选项缺少值', 'ENGINE_ARGS');
    } else if (arg === '-c' || arg === '--config') {
      const value = args[++i];
      if (value === 'disable_paste_burst=true') continue;
      requireThat(value?.startsWith('hooks.state=') && hooksState === undefined, conflict, 'ENGINE_ARGS');
      hooksState = value.slice('hooks.state='.length);
    } else {
      requireThat(/^(?:--(?:model|image)=|-[mi])[^-].+$|^(?:--(?:model|image)=|-[mi])[^-]$/.test(arg), conflict, 'ENGINE_ARGS');
    }
  }
  requireThat(context.codexProfile === undefined || context.codexProfile === profile, 'Codex 原生配置选择冲突', 'ENGINE_ARGS');
  requireThat(hooksState === undefined || appServer, '只核对 stdio Codex App Server 使用的 Orca Hook 状态参数', 'ENGINE_ARGS');
  return { context: { ...context, codexProfile: profile }, argv: args, appServer, hooksState };
}

export function executable(device, engine, ambient = process.env, { nativeCodex = false } = {}) {
  const options = device.engines?.[engine] ?? {};
  const windows = process.platform === 'win32';
  const pathKey = windows ? Object.keys(ambient).find(key => key.toUpperCase() === 'PATH') : 'PATH';
  const searchPath = windows ? (pathKey ? ambient[pathKey] : '') : (ambient.PATH ?? ambient.Path ?? '');
  const directories = searchPath.split(path.delimiter)
    .map(folder => windows ? folder.replace(/^"(.*)"$/, '$1') : folder)
    .filter(folder => path.isAbsolute(folder));
  const candidates = options.executable
    ? [{ file: options.executable, prefix: options.nodeEntry ? [options.nodeEntry] : [] }]
    : directories.map(dir => ({ file: path.join(dir, windows ? `${engine}.exe` : engine), prefix: [] }));
  let npmIssue;
  function* entries() {
    yield* candidates;
    if (!windows || options.executable) return;
    const appDataKey = Object.keys(ambient).find(key => key.toUpperCase() === 'APPDATA');
    const appData = appDataKey ? ambient[appDataKey] : undefined;
    const roots = directories.filter(dir => isLocalPath(dir, 'win32'));
    if (isLocalPath(appData, 'win32')) roots.push(path.join(appData, 'npm'));
    for (const root of new Set(roots)) {
      const { candidate, issue } = windowsNpmEntry(root, engine, { nativeCodex: nativeCodex && process.arch === 'x64' });
      if (candidate) yield candidate;
      npmIssue ??= issue;
    }
  }
  let refusedWrapper = false;
  for (const { file, prefix } of entries()) {
    try {
      if (windows && !/\.exe$/i.test(file)) continue;
      fs.accessSync(file, windows ? fs.constants.R_OK : fs.constants.X_OK);
      if (!fs.statSync(file).isFile() || prefix.some((f) => !fs.statSync(f).isFile())) continue;
      const real = fs.realpathSync(file);
      const entry = prefix.map((p) => fs.realpathSync(p));
      if (![real, ...entry].every((p) => isLocalPath(p, process.platform))) continue;
      if ((engine === 'pi' || engine === 'codex') && !windows && !prefix.length) {
        const buffer = Buffer.alloc(160), fd = fs.openSync(real, 'r');
        try { fs.readSync(fd, buffer); } finally { fs.closeSync(fd); }
        const first = buffer.toString('utf8').split('\n')[0];
        const directNode = /^#![ \t]*\/(?:[^/\s]+\/)*(?:node|env[ \t]+node)[ \t]*\r?$/.test(first);
        const nativeBinary = /^(?:7f454c46|feedface|feedfacf|cefaedfe|cffaedfe|cafebabe|cafebabf|bebafeca|bfbafeca)$/.test(buffer.subarray(0, 4).toString('hex'));
        if (!directNode && !nativeBinary) { refusedWrapper = true; continue; }
      }
      return { file: real, prefix: entry };
    } catch { /* Try the next trusted absolute PATH location. */ }
  }
  if (refusedWrapper) throw new AcmError('ENGINE_WRAPPER', `拒绝 ${engine} shell 包装器：可能修改真实配置或重新路由状态根。请登记直接入口`);
  if (windows && !options.executable) {
    throw new AcmError('ENGINE_MISSING', `Cannot find a native ${engine} executable. ${npmIssue ?? 'No supported npm package bin entry was found in PATH or APPDATA.'}`);
  }
  throw new AcmError('ENGINE_MISSING', `找不到 ${engine} 的可执行文件；Windows 不通过 shell 启动 .cmd/.bat`);
}

function parseVersion(engine, stdout) {
  const match = stdout.match(engine === 'codex' ? /^codex-cli (\S+)\s*$/m : engine === 'claude' ? /^(\S+) \(Claude Code\)\s*$/m : /^(\d+\.\d+\.\d+[^\s]*)\s*$/m);
  const value = match?.[1];
  return value && /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(value) ? value : null;
}

export function verifiedVersions(engine, platform = process.platform) {
  if (engine === 'codex') return codexVersions(platform);
  return [adapters[engine].version];
}

export function probeVersion(device, engine, { ambient = process.env, temp = os.tmpdir(), check, nativeCodex } = {}) {
  const spec = executable(device, engine, ambient, { nativeCodex });
  check?.(spec.file, ...spec.prefix);
  const session = fs.mkdtempSync(path.join(fs.realpathSync(temp), 'acm-version-'));
  try {
    makeRuntime(session, engine);
    const env = engineEnvironment(session, engine, { ambient });
    const result = spawnSync(spec.file, [...spec.prefix, '--version'], {
      cwd: env.HOME, env, encoding: 'utf8', timeout: 3000, maxBuffer: 32 * 1024, windowsHide: true,
    });
    const version = result.status === 0 ? parseVersion(engine, result.stdout ?? '') : null;
    requireThat(version, `${engine} --version 离线探测未返回可信版本`, 'ENGINE_PROBE');
    const versions = verifiedVersions(engine);
    return { ...spec, version, expected: versions.join(' / '), compatible: versions.includes(version) };
  } finally { fs.rmSync(session, { recursive: true, force: true }); }
}

export function detectionPaths(engine, workspace, ambient = process.env, home = os.homedir()) {
  const admin = process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode' :
    process.platform === 'win32' ? path.join(ambient.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode') : '/etc/claude-code';
  const codexAdmin = process.platform === 'win32' ? path.join(ambient.ProgramData ?? 'C:\\ProgramData', 'codex') : '/etc/codex';
  const ambientAbsolute = (...inputs) => inputs.filter((p) => typeof p === 'string' && path.isAbsolute(p));
  const global = {
    codex: [...ambientAbsolute(ambient.CODEX_HOME).map((p) => path.join(p, 'skills')), path.join(home, '.codex/skills'), path.join(home, '.agents/skills')],
    pi: [...ambientAbsolute(ambient.PI_CODING_AGENT_DIR).map((p) => path.join(p, 'skills')), path.join(home, '.pi/agent/skills'), path.join(home, '.agents/skills')],
    claude: [...ambientAbsolute(ambient.CLAUDE_CONFIG_DIR).flatMap((p) => [path.join(p, 'skills'), path.join(p, 'plugins'), path.join(p, 'commands')]),
      ...['skills', 'plugins', 'commands'].map((sub) => path.join(home, '.claude', sub))],
    dsh: [...ambientAbsolute(ambient.DSH_HOME).map((p) => path.join(p, 'skills')), path.join(home, '.dsh/skills'), path.join(home, '.agents/skills')],
  };
  const names = {
    codex: ['.agents/skills', '.agents/plugins', '.codex'],
    pi: ['.pi/settings.json', '.pi/skills', '.agents/skills', '.pi/extensions'],
    claude: ['.agents/skills', '.claude', '.mcp.json', 'AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md'],
    dsh: ['.dsh', '.agents/skills'],
  };
  const project = [];
  // Check every ancestor, conservatively including parents outside a Git root. No project files are read.
  for (let p = workspace;; p = path.dirname(p)) {
    for (const relative of names[engine]) project.push(path.join(p, relative));
    if (p === path.dirname(p)) break;
  }
  const system = engine === 'codex' ? [codexAdmin] : engine === 'claude' ? [admin] : [];
  // The isolated profile must not silently omit pre-existing permission/hook/extension gates. We inspect names only.
  const gateRoots = {
    codex: [path.join(home, '.codex'), ...ambientAbsolute(ambient.CODEX_HOME)],
    pi: [path.join(home, '.pi/agent'), ...ambientAbsolute(ambient.PI_CODING_AGENT_DIR)],
    claude: [path.join(home, '.claude'), ...ambientAbsolute(ambient.CLAUDE_CONFIG_DIR)],
    dsh: [path.join(home, '.dsh'), ...ambientAbsolute(ambient.DSH_HOME)],
  };
  const gateNames = { codex: ['config.toml', 'hooks.json', 'rules', 'plugins', 'marketplaces'], pi: ['settings.json', 'extensions'],
    claude: ['settings.json', 'settings.local.json', 'plugins'], dsh: ['cordis.patch.yml', 'profiles'] };
  const safety = [...new Set(gateRoots[engine].flatMap((base) => gateNames[engine].map((name) => path.join(base, name))))];
  return { global: [...new Set(global[engine])], project, system, safety };
}

export function contamination(engine, workspace, ambient, home) {
  const paths = detectionPaths(engine, workspace, ambient, home);
  const findings = [];
  for (const kind of ['global', 'project', 'system', 'safety']) for (const p of paths[kind]) {
    try {
      const st = fs.lstatSync(p);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        const found = fs.opendirSync(p);
        try { if (!found.readSync()) continue; } finally { found.closeSync(); }
      }
      findings.push({ kind, path: p, blocked: true });
    } catch (err) {
      if (err.code !== 'ENOENT') findings.push({ kind, path: p, blocked: true, unreadable: true });
    }
  }
  // --bare can suppress native project guidance. Refuse if any descendant needs it, or the scan is not authoritative.
  if (engine === 'claude' && !findings.some((item) => item.blocked)) {
    try {
      let budget = 20000;
      const stack = [workspace];
      while (stack.length) {
        const dir = stack.pop();
        const fd = fs.opendirSync(dir);
        try {
          for (let entry; (entry = fd.readSync());) {
            if (--budget < 0) throw new AcmError('DISCOVERY_BUDGET', '目录清单过大');
            if (entry.name === '.git') continue;
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink() || /^(?:agents\.md|claude(?:\.local)?\.md|\.claude)$/i.test(entry.name)) {
              findings.push({ kind: 'project', path: full, blocked: true });
              return findings;
            }
            if (entry.isDirectory()) stack.push(full);
          }
        } finally { fd.closeSync(); }
      }
    } catch { findings.push({ kind: 'project', path: workspace, blocked: true, unreadable: true }); }
  }
  return findings;
}

export function adapterInfo(engine) {
  requireThat(own(adapters, engine), '未知引擎');
  const { version, explicit, limitations } = adapters[engine];
  return { version, explicit, limitations };
}
