import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AcmError, isRelative, requireThat } from './config.mjs';
import { adapters, generatedConfig, instructionPreview, instructionTargets, makeRuntime } from './adapters.mjs';
import { hash, overlaps } from './plan.mjs';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const metadata = 'acm-manifest.json';
function lstat(file) {
  try { return fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function directory(file) {
  const st = lstat(file);
  requireThat(st?.isDirectory() && !st.isSymbolicLink() && path.relative(fs.realpathSync(file), file) === '', '装配目录缺失或指向其他位置', 'STORE_UNSAFE');
  if (process.platform !== 'win32') requireThat(st.uid === process.getuid() && (st.mode & 0o077) === 0, '装配目录必须由当前用户独占', 'STORE_UNSAFE');
}
function exclusive(file, bytes) { fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' }); }
function rootName() { return `acm-sessions-v1-${process.getuid?.() ?? hash(os.userInfo().username).slice(0, 12)}`; }
function touchDir(file) {
  try { fs.mkdirSync(file, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  directory(file);
}

export class SessionStore {
  constructor(temp = os.tmpdir()) { this.root = path.join(fs.realpathSync(temp), rootName()); }
  location(id) {
    requireThat(typeof id === 'string' && idPattern.test(id), '会话 ID 无效');
    return path.join(this.root, id);
  }
  apply(plan, { expect, failPoint } = {}) {
    requireThat(plan.view.issues.length === 0, '预览有阻塞；先运行 doctor 或 resolve', 'PLAN_BLOCKED');
    requireThat(!expect || expect === plan.view.digest, '预览已漂移；请重新预览', 'PREVIEW_DRIFT');
    requireThat(![plan.view.workspace, ...plan.roots].some((dir) => overlaps(dir, this.root)) &&
      path.relative(os.homedir(), this.root) !== '', '装配根不能和资产/工作区重叠', 'STORE_UNSAFE');
    touchDir(this.root);
    const stage = fs.mkdtempSync(path.join(this.root, '.stage-'));
    const id = randomUUID();
    const here = this.location(id);
    try {
      const engine = plan.view.context.engine;
      const dest = adapters[engine].skills;
      makeRuntime(stage, engine);
      fs.mkdirSync(path.join(stage, dest), { recursive: true, mode: 0o700 });
      for (const [name, bytes] of plan.contents) {
        requireThat(isRelative(name) && (name.startsWith(`${dest}/`) || (!plan.view.native && Object.hasOwn(generatedConfig(engine), name)) ||
          name === instructionPreview || name === instructionTargets[engine]), '非法装配目标');
        const file = path.join(stage, name);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        exclusive(file, bytes);
      }
      const record = { v: 1, id, context: plan.view.context, workspace: plan.view.workspace, digest: plan.view.digest,
        items: plan.view.items.map(({ id: skill, mode }) => ({ id: skill, mode })), hooks: plan.view.hooks,
        instructions: plan.view.instructions, files: plan.view.files, ...(plan.view.native ? { native: true } : {}),
        ...(plan.view.assembly && { assembly: plan.view.assembly }) };
      exclusive(path.join(stage, metadata), `${JSON.stringify(record, null, 2)}\n`);
      this.#check(stage, record);
      failPoint?.();
      requireThat(!lstat(here), '会话 ID 冲突');
      fs.renameSync(stage, here);
      return { id, directory: here, digest: record.digest };
    } catch (error) {
      fs.rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  }
  read(id) {
    const here = this.location(id);
    directory(this.root);
    directory(here);
    const file = path.join(here, metadata);
    const st = lstat(file);
    requireThat(st?.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size <= 512 * 1024, '会话清单缺失或不安全', 'SESSION_DRIFT');
    let record;
    try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new AcmError('SESSION_DRIFT', '会话清单不能解析'); }
    requireThat(record?.v === 1 && record.id === id && Object.hasOwn(adapters, record.context?.engine) &&
      /^[a-f0-9]{64}$/.test(record.digest) && Array.isArray(record.files) && Array.isArray(record.items) &&
      record.files.every((x) => isRelative(x?.name) && /^[a-f0-9]{64}$/.test(x?.sha256) && Number.isSafeInteger(x?.bytes) && x.bytes >= 0 && x.bytes <= 1024 * 1024 + 2048),
    '会话清单结构异常', 'SESSION_DRIFT');
    return record;
  }
  verify(id) {
    const record = this.read(id);
    this.#check(this.location(id), record);
    return record;
  }
  #check(here, record) {
    const engine = record.context.engine;
    const dest = adapters[engine].skills;
    const staticFiles = record.native === true ? [] : Object.keys(generatedConfig(engine));
    const chosen = record.instructions?.target;
    if (chosen) {
      requireThat(chosen === instructionPreview || chosen === instructionTargets[engine], '指令生成目标不安全', 'SESSION_DRIFT');
      staticFiles.push(chosen);
    }
    const expected = new Map(record.files.map((entry) => [entry.name, entry]));
    requireThat(record.files.length === expected.size && staticFiles.every((f) => expected.has(f)) &&
      record.files.every((f) => f.name.startsWith(`${dest}/`) || staticFiles.includes(f.name)), '会话清单包含非法目标', 'SESSION_DRIFT');
    const checked = (relative) => {
      const file = path.join(here, relative);
      const st = lstat(file);
      requireThat(st && !st.isSymbolicLink() && path.relative(fs.realpathSync(file), file) === '', '生成物缺失或已被替换（保留现场）', 'SESSION_DRIFT');
      return { file, st };
    };
    const fileMatch = (relative) => {
      const { file, st } = checked(relative);
      const item = expected.get(relative);
      requireThat(item && st.isFile() && st.nlink === 1 && st.size === item.bytes && hash(fs.readFileSync(file)) === item.sha256,
        '生成物漂移（保留现场）', 'SESSION_DRIFT');
      expected.delete(relative);
    };
    // Iterate only expected descendants. Extra directories, including empty ones, mean drift.
    const dirs = new Set([dest]);
    for (const name of expected.keys()) if (name.startsWith(`${dest}/`)) {
      for (let parent = name.slice(0, name.lastIndexOf('/')); parent !== dest; parent = parent.slice(0, parent.lastIndexOf('/'))) dirs.add(parent);
    }
    const scan = (relative) => {
      const { file, st } = checked(relative);
      requireThat(st.isDirectory(), '技能目录已被替换（保留现场）', 'SESSION_DRIFT');
      for (const name of fs.readdirSync(file)) {
        const child = `${relative}/${name}`;
        if (dirs.has(child)) scan(child); else fileMatch(child);
      }
    };
    scan(dest);
    for (const file of staticFiles) fileMatch(file);
    requireThat(expected.size === 0, '生成物缺失（保留现场）', 'SESSION_DRIFT');
  }
  lock(id) {
    this.location(id); // Validate before forming the lock path.
    directory(this.root);
    const file = path.join(this.root, `.lock-${id}`);
    try { fs.mkdirSync(file, { mode: 0o700 }); } catch (error) {
      if (error.code === 'EEXIST') throw new AcmError('SESSION_BUSY', '会话正在运行或上次异常退出留下锁；未修改');
      throw error;
    }
    return () => fs.rmdirSync(file);
  }
  rollback(id) {
    const here = this.location(id);
    const unlock = this.lock(id);
    try {
      this.verify(id);
      const trash = path.join(this.root, `.trash-${id}-${randomUUID()}`);
      fs.renameSync(here, trash);
      fs.rmSync(trash, { recursive: true });
      return { id, removed: true };
    } finally { unlock(); }
  }
}
