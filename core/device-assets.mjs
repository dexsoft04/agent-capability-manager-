import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { skillSummary } from './skill-summary.mjs';
import { defaultPolicyPath, isId, isLocalPath, isRelative, loadPolicy, own, requireThat, resolveSelection } from './config.mjs';

const check = (ok, message) => requireThat(ok, message, 'DEVICE_ASSETS');
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fileLimit = 12000, byteLimit = 64 * 1024 * 1024, receiptLimit = 4 * 1024 * 1024;
function verifiedBytes(file, expected) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    check(info.isFile() && info.dev === expected.dev && info.ino === expected.ino &&
      info.size === expected.size && info.nlink === 1, '读取时文件已改变');
    const bytes = fs.readFileSync(fd);
    check(bytes.length === info.size, '读取时文件大小已改变');
    return bytes;
  } finally { fs.closeSync(fd); }
}
const generations = /^generation-[a-zA-Z0-9]{6}$/;
const privateName = /^(?:auth\.json|credentials\.json|device\.toml|id_rsa|id_ed25519|cookies|memory\.md|memories)$|\.(?:pem|key|p12|db|sqlite|log|pyc)$/i;
const rootKinds = ['rules', 'instructions', 'skills', 'workflows', 'agents', 'mcp', 'hooks', 'references'];
const packages = { workflows: 'workflows', subagents: 'agents', mcp: 'mcp', hooks: 'hooks' };
const safeAsset = file => isRelative(file) && rootKinds.includes(file.split('/')[0]) &&
  file.split('/').every(part => !part.startsWith('.') && !privateName.test(part) && !['node_modules', '__pycache__'].includes(part));
const parents = file => file.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));
const inTree = (root, target) => target === root || target.startsWith(root + path.sep);

function verifyDirectory(dir) {
  const info = stat(dir);
  check(!info || info.isDirectory() && fs.realpathSync(dir) === dir &&
    (process.platform === 'win32' || [0, process.getuid()].includes(info.uid) &&
      (!(info.mode & 0o022) || info.uid === 0 && info.mode & 0o1000)), '设备库存目录不可信');
  return Boolean(info);
}

function deviceRoot() {
  const home = process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME;
  check(isLocalPath(home, process.platform) && verifyDirectory(home), '使用本机实体用户目录');
  return path.join(home, '.local', 'share', 'acm', 'device-assets');
}

function physicalSource(dir) {
  check(typeof dir === 'string' && dir && !/^(?:[a-z][\w+.-]*:\/\/|[\\/]{2})/i.test(dir), '需要本地资产目录');
  const file = path.resolve(dir);
  check(isLocalPath(file, process.platform) && stat(file)?.isDirectory() && fs.realpathSync(file) === file,
    '需要真实本地资产目录');
  return file;
}

function configFile(source) {
  const file = path.join(source, 'acm', 'config.toml');
  const info = stat(file);
  check(info?.isFile() && info.nlink === 1 && fs.realpathSync(file) === file, '来源需要实体 acm/config.toml');
  return file;
}

function sourceFor(root, receipt, source) {
  const explicit = source ?? (process.env.ACM_CONFIG_DIR ? path.dirname(fs.realpathSync(process.env.ACM_CONFIG_DIR)) : receipt?.source);
  const configured = explicit ?? (stat(defaultPolicyPath()) && path.dirname(path.dirname(fs.realpathSync(defaultPolicyPath()))));
  check(configured, '没有本机配置源，请先指定 --source LOCAL_DIR');
  const dir = physicalSource(configured);
  check(!inTree(root, dir) && !inTree(dir, root), '来源与设备库存需要独立目录');
  return dir;
}

function snapshot(root, { inspectFiles = true } = {}) {
  const directories = [root, path.dirname(root), path.dirname(path.dirname(root)), path.dirname(path.dirname(path.dirname(root)))];
  directories.reverse().forEach(verifyDirectory);
  const link = path.join(root, 'current');
  if (!stat(link)) return { files: new Map() };
  check(stat(link).isSymbolicLink(), '活动库存不是 ACM 所有的指针');
  const generation = fs.readlinkSync(link);
  check(generations.test(generation), '活动库存指针来源不明');
  const tree = path.join(root, generation), marker = path.join(tree, '.receipt.json');
  const markerInfo = verifyDirectory(tree) && stat(marker);
  check(markerInfo?.isFile() && markerInfo.nlink === 1 && markerInfo.size <= receiptLimit,
    '设备收据不存在或不可信');
  const receipt = JSON.parse(verifiedBytes(marker, markerInfo).toString('utf8'));
  check(receipt.version === 1 && isLocalPath(receipt.source, process.platform) && Array.isArray(receipt.profiles) &&
    receipt.profiles.length <= 64 && receipt.profiles.every(isId) && new Set(receipt.profiles).size === receipt.profiles.length &&
    receipt.files && typeof receipt.files === 'object' && !Array.isArray(receipt.files), '设备收据格式无效');
  const owned = Object.entries(receipt.files);
  check(owned.length <= fileLimit && owned.every(([name, entry]) => safeAsset(name) && entry &&
    /^[a-f0-9]{64}$/.test(entry.sha256) && [0o600, 0o700].includes(entry.mode)), '设备收据文件清单无效');
  const owners = receipt.owners;
  check(owners && Object.keys(owners).length === receipt.profiles.length + 1 &&
    ['common', ...receipt.profiles.map(name => 'profile:' + name)].every(key => Array.isArray(owners[key]) &&
      owners[key].length <= fileLimit && owners[key].every(file => own(receipt.files, file))) &&
    new Set(Object.values(owners).flat()).size === owned.length, '设备收据归属无效');
  if (!inspectFiles) return { receipt };
  const dirs = new Set(owned.flatMap(([file]) => parents(file)));
  const files = new Map();
  let total = 0;
  function walk(prefix = '') {
    for (const name of fs.readdirSync(path.join(tree, prefix)).sort()) {
      if (!prefix && name === '.receipt.json') continue;
      const rel = prefix ? prefix + '/' + name : name, target = path.join(tree, rel), info = stat(target);
      if (info?.isDirectory() && dirs.has(rel)) walk(rel);
      else {
        check(info?.isFile() && info.nlink === 1 && own(receipt.files, rel), '活动库存有无法确认归属的文件，保留原目录');
        check((total += info.size) <= byteLimit, '活动库存超出检查大小');
        let bytes;
        try { bytes = verifiedBytes(target, info); }
        catch (error) { if (error.code !== 'EACCES') throw error; }
        files.set(rel, { mode: info.mode & 0o777, sha256: bytes && sha(bytes), bytes });
      }
    }
  }
  walk();
  return { tree, files, receipt };
}

function assetCollector(source) {
  const files = new Map(), visiting = new Set(), spellings = new Set();
  let total = 0, entries = 0;
  function checkParents(relative) {
    check(parents(relative).every(dir => stat(path.join(source, dir))?.isDirectory()), '资产父目录不存在或不是实体目录');
  }
  function collect(relative) {
    check(safeAsset(relative) && !visiting.has(relative), '资产路径无效或存在循环引用');
    const cached = files.get(relative);
    if (cached) return cached;
    check(++entries <= fileLimit * 2, '资产目录条目超限');
    checkParents(relative);
    const target = path.join(source, relative), st = stat(target);
    check(st, `缺少声明资产：${relative}`);
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(target).sort()) collect(relative + '/' + name);
      return;
    }
    let entry;
    if (st.isSymbolicLink()) {
      const link = fs.readlinkSync(target);
      const dest = path.posix.normalize(path.posix.join(path.posix.dirname(relative), link));
      check(!path.posix.isAbsolute(link) && !/[\\:]/.test(link) && safeAsset(dest), '资产引用超出许可范围');
      // Shared references may be used across selected packages. Other links
      // stay within the same package and cannot bring another package along.
      const packageDepth = relative.startsWith('skills/') ? 3 : 2;
      const scope = relative.split('/').slice(0, packageDepth).join('/');
      check(dest.startsWith(scope + '/') || /^(?:references|skills\/references)\//.test(dest), '资产引用不在所属包或共享引用目录');
      checkParents(dest);
      check(stat(path.join(source, dest))?.isFile(), '资产引用必须直接指向实体文件');
      visiting.add(relative);
      entry = collect(dest);
      visiting.delete(relative);
    } else {
      check(st.isFile() && st.nlink === 1 && st.size <= byteLimit - total, '资产文件类型不支持或超出大小限制');
      const bytes = verifiedBytes(target, st);
      entry = { bytes, mode: st.mode & 0o111 ? 0o700 : 0o600, sha256: sha(bytes) };
    }
    total += entry.bytes.length;
    check(files.size < fileLimit && total <= byteLimit && !spellings.has(relative.toLowerCase()), '资产大小、数量或名称冲突');
    spellings.add(relative.toLowerCase());
    files.set(relative, entry);
    return entry;
  }

  function directory(relative) {
    check(stat(path.join(source, relative))?.isDirectory(), `缺少声明资产目录：${relative}`);
    const size = files.size;
    collect(relative);
    check(files.size > size || [...files.keys()].some(file => file.startsWith(relative + '/')), `资产包为空：${relative}`);
  }

  function add(assembly) {
    for (const kind of ['rules', 'instructions']) if (assembly[kind]) {
      const relative = `${kind}/${assembly[kind].file}`;
      check(stat(path.join(source, relative))?.isFile(), `缺少声明资产文件：${relative}`);
      collect(relative);
    }
    for (const { id, mode } of assembly.skills) if (mode !== 'disabled') {
      const matches = ['personal', 'third-party'].map(kind => `skills/${kind}/${id}`)
        .filter(relative => stat(path.join(source, relative)));
      check(matches.length === 1 && stat(path.join(source, matches[0], 'SKILL.md'))?.isFile(), `缺少唯一技能包：${id}`);
      directory(matches[0]);
    }
    for (const [kind, folder] of Object.entries(packages)) {
      for (const { id, mode } of (kind === 'hooks' ? assembly.hooks.selection ?? [] : assembly[kind])) {
        if (mode !== 'disabled') directory(`${folder}/${id}`);
      }
    }
  }
  return { add, files };
}

function declared(file, profile) {
  const { policy, profileDescriptions } = loadPolicy(file, { profile });
  check(policy.version === 2, '设备同步使用 version = 2 的 ACM 配置');
  return { policy, profileDescriptions, assembly: resolveSelection(policy, undefined, { acmProfile: profile }).assembly };
}

function definition(source, relative, readHeader = false) {
  if (!safeAsset(relative) || ![source, ...parents(relative).map(dir => path.join(source, dir))].every(verifyDirectory)) return;
  const file = path.join(source, relative), info = stat(file);
  if (!info) return;
  check(info.isFile() && info.nlink === 1 && fs.realpathSync(file) === file &&
    (process.platform === 'win32' || [0, process.getuid()].includes(info.uid) && !(info.mode & 0o022)),
  'Untrusted capability definition');
  if (!readHeader) return info;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const open = fs.fstatSync(fd);
    check(open.isFile() && open.dev === info.dev && open.ino === info.ino && open.nlink === 1,
      'Capability definition changed while opening');
    const buffer = Buffer.alloc(8192);
    return { mtimeMs: open.mtimeMs, header: buffer.subarray(0, fs.readSync(fd, buffer)).toString('utf8') };
  } finally { fs.closeSync(fd); }
}

function capabilityMetadata(source, kind, row, originalDates) {
  const date = info => originalDates && info?.mtimeMs > 0
    ? { lastModified: new Date(info.mtimeMs).toISOString().slice(0, 10) } : {};
  try {
    if (kind === 'skills') {
      const definitions = ['personal', 'third-party'].flatMap(category => {
        const info = definition(source, `skills/${category}/${row.id}/SKILL.md`, true);
        return info ? [{ category, info }] : [];
      });
      if (definitions.length !== 1) return {};
      const [{ category, info }] = definitions;
      const summary = skillSummary(info.header, row.id);
      return summary ? { origin: category === 'personal' ? 'self-developed' : 'third-party', ...date(info), ...summary } : {};
    }
    const file = kind === 'rules' || kind === 'instructions' ? `${kind}/${row.file}` :
      kind === 'workflows' ? `workflows/${row.id}/WORKFLOW.md` : undefined;
    return file && originalDates ? date(definition(source, file)) : {};
  } catch (error) {
    if (error.code !== 'DEVICE_ASSETS' && !['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    return {};
  }
}

function description(file, name, { local, originalDates, json, origin }) {
  check(stat(path.join(path.dirname(file), 'profiles', name + '.toml')),
    `配置源中找不到环境「${name}」，可用 acm list 查看名称`);
  const { policy, profileDescriptions, assembly } = declared(file, name);
  const named = policy.acmProfiles[name];
  const entries = {};
  for (const kind of ['rules', 'instructions']) entries[kind] = assembly[kind]
    ? [{ ...assembly[kind], source: own(named, kind) ? 'profile' : 'common' }] : [];
  for (const kind of ['skills', ...Object.keys(packages)]) {
    const rows = kind === 'hooks' ? assembly.hooks.selection ?? [] : assembly[kind];
    entries[kind] = rows.map(row => ({ ...row, source: named[kind]?.[row.mode]?.includes(row.id) ? 'profile' : 'common' }));
  }
  const requireNativeHooks = { value: assembly.hooks.require_native,
    sources: [...(policy.hooks?.require_native ? ['common'] : []), ...(named.hooks?.require_native ? ['profile'] : [])] };
  const description = profileDescriptions?.[name];
  if (!json || origin) {
    for (const [kind, rows] of Object.entries(entries)) {
      const matched = rows.flatMap(row => {
        const metadata = capabilityMetadata(local, kind, row, originalDates);
        if (origin && metadata.origin !== origin) return [];
        return [json ? row : { ...row, metadata }];
      });
      if (origin && !matched.length) delete entries[kind];
      else entries[kind] = matched;
    }
  }
  return { name, ...(description && { description }), entries,
    requireNativeHooks: origin ? { value: false, sources: [] } : requireNativeHooks };
}

function inventory(source, previous, profile) {
  const config = configFile(source);
  const profiles = [...new Set([...(previous?.profiles ?? []), ...(profile ? [profile] : [])])].sort()
    .filter(name => name === profile || stat(path.join(path.dirname(config), 'profiles', name + '.toml')));
  const files = new Map(), owners = {};
  let bytes = 0;
  for (const name of [undefined, ...profiles]) {
    const collector = assetCollector(source);
    collector.add(declared(config, name).assembly);
    owners[name ? 'profile:' + name : 'common'] = [...collector.files.keys()].sort();
    for (const [file, entry] of collector.files) {
      const before = files.get(file);
      check(!before || sameFile(before, entry), '读取时共享资产已改变');
      if (!before) {
        files.set(file, entry);
        bytes += entry.bytes.length;
      }
    }
    check(files.size <= fileLimit && bytes <= byteLimit, '合并后资产超出库存限制');
  }
  const paths = new Set([...files.keys()].flatMap(file => [file, ...parents(file)]));
  check(paths.size === new Set([...paths].map(file => file.toLowerCase())).size, '合并后资产名称冲突');
  const specs = Object.fromEntries([...files.keys()].sort().map(name => {
    const { mode, sha256 } = files.get(name);
    return [name, { mode, sha256 }];
  }));
  return { receipt: { version: 1, source, profiles, files: specs, owners }, files };
}

function omitProfile(current, name) {
  const { receipt } = current;
  const profiles = receipt.profiles.filter(profile => profile !== name);
  const owners = Object.fromEntries(Object.entries(receipt.owners).filter(([key]) => key !== 'profile:' + name));
  const kept = new Set(Object.values(owners).flat());
  const specs = Object.fromEntries(Object.entries(receipt.files).filter(([file]) => kept.has(file)));
  const files = new Map([...current.files].filter(([file]) => kept.has(file)));
  check([...files.values()].every(entry => entry.bytes), '无法读取仍被其他部署引用的文件，保留活动库存');
  return { receipt: { ...receipt, profiles, owners, files: specs }, files };
}

const sameFile = (a, b) => a?.mode === b?.mode && a?.sha256 === b?.sha256;
function changes(current, next, removing) {
  const after = Object.keys(next.files);
  return {
    added: after.filter(file => !own(current.receipt?.files, file)),
    overwritten: removing ? [] : after.filter(file => own(current.receipt?.files, file) && !sameFile(current.files.get(file), next.files[file])),
    removed: Object.keys(current.receipt?.files ?? {}).filter(file => !own(next.files, file)),
  };
}

function publish(root, current, next) {
  const receipt = JSON.stringify(next.receipt) + '\n';
  check(Buffer.byteLength(receipt) <= receiptLimit, '设备收据超出大小限制');
  const stage = fs.mkdtempSync(path.join(root, 'generation-'));
  const pointer = stage + '.pointer';
  let published = false;
  try {
    for (const [name, { bytes, mode }] of next.files) {
      const target = path.join(stage, name);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(target, bytes, { flag: 'wx', mode });
      fs.chmodSync(target, mode);
    }
    fs.writeFileSync(path.join(stage, '.receipt.json'), receipt, { flag: 'wx', mode: 0o600 });
    const latest = snapshot(root);
    check(latest.tree === current.tree && latest.files.size === current.files.size &&
      [...latest.files].every(([file, entry]) => sameFile(entry, current.files.get(file))) &&
      JSON.stringify(latest.receipt) === JSON.stringify(current.receipt),
      '同步期间活动库存发生变化，请重试');
    // Do not publish a generation until its complete inventory is present.
    fs.symlinkSync(path.basename(stage), pointer);
    fs.renameSync(pointer, path.join(root, 'current'));
    published = true;
  } finally {
    fs.rmSync(pointer, { force: true });
    if (!published) fs.rmSync(stage, { recursive: true, force: true });
  }
  if (current.tree) {
    try { fs.rmSync(current.tree, { recursive: true }); }
    catch { return { cleanupPending: true }; }
  }
  return {};
}

export function deviceAssets(action, opts = {}) {
  const { profile, source, dryRun, name } = opts;
  if (name !== undefined || profile !== undefined) check(isId(name ?? profile), '需要有效 Profile 名称');
  const root = deviceRoot();
  const execute = (current) => {
    const local = action === 'remove' ? null : sourceFor(root, current.receipt, source);
    const file = local && configFile(local);
    if (action === 'list') {
      const { policy, profileErrors = [], profileDescriptions } = loadPolicy(file, { allProfiles: true, listInvalid: true });
      check(policy.version === 2, '浏览环境使用 version = 2 的 ACM 配置');
      const sameSource = current.receipt?.source === local;
      const active = sameSource ? current.receipt.profiles : [];
      const profiles = Object.keys(policy.acmProfiles ?? {}).map(name => {
        const description = profileDescriptions?.[name];
        return { name, deployed: active.includes(name), ...(description && { description }) };
      });
      for (const { file, code } of profileErrors) if (/^[a-z0-9-]+\.toml$/.test(file)) {
        const name = path.basename(file, '.toml');
        profiles.push({ name, deployed: active.includes(name), issue: code });
      }
      return { common: { deployed: sameSource }, profiles: profiles.sort((a, b) => a.name.localeCompare(b.name, 'en')),
        undeclaredDeployments: active.filter(name => !profiles.some(row => row.name === name)),
        ...(current.receipt && !sameSource && { differentDeploymentSource: true }) };
    }
    if (action === 'describe') return description(file, name, {
      ...opts, local, originalDates: !inTree(path.dirname(root), local),
    });
    if (action === 'remove' && !current.receipt?.profiles.includes(name)) {
      return { mode: 'device', status: dryRun ? 'preview' : 'unchanged', added: [], overwritten: [], removed: [],
        profiles: current.receipt?.profiles ?? [] };
    }
    const next = action === 'remove' ? omitProfile(current, name) : inventory(local, current.receipt, profile);
    const diff = changes(current, next.receipt, action === 'remove');
    const unchanged = JSON.stringify(current.receipt) === JSON.stringify(next.receipt) && Object.values(diff).every(files => !files.length);
    const result = { mode: 'device', status: 'preview', ...diff, profiles: next.receipt.profiles };
    if (action === 'preview' || dryRun) return result;
    if (unchanged) return { ...result, status: 'unchanged' };
    return { ...result, ...publish(root, current, next), status: action === 'remove' ? 'removed' : 'applied' };
  };
  const current = snapshot(root, { inspectFiles: !['list', 'describe'].includes(action) });
  if (action === 'remove' && !current.receipt?.profiles.includes(name)) {
    return { mode: 'device', status: dryRun ? 'preview' : 'unchanged', added: [], overwritten: [], removed: [],
      profiles: current.receipt?.profiles ?? [] };
  }
  if (action === 'list' || action === 'describe' || action === 'preview' || dryRun) return execute(current);
  check(process.platform === 'linux' || process.platform === 'darwin', '当前设备写入仅支持 Linux/macOS');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = path.join(root, '.lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    check(false, '设备库存已有写入锁，确认无同步任务后再处理');
  }
  try { return execute(snapshot(root)); }
  finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
