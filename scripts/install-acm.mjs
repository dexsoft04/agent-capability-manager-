#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcmError, isLocalPath, requireThat } from '../core/config.mjs';

try {
  const [action, ...other] = process.argv.slice(2);
  requireThat(!other.length && ['install', 'status', 'uninstall'].includes(action),
    '用法 node scripts/install-acm.mjs install|status|uninstall', 'INSTALL_USAGE');
  const home = process.env.HOME;
  requireThat(process.platform !== 'win32' && isLocalPath(home, process.platform) && fs.realpathSync(home) === home &&
    fs.statSync(home).isDirectory(), '安装需要本机实体 HOME 和支持符号链接的 Unix 系统', 'INSTALL_HOME');
  const target = fs.realpathSync(fileURLToPath(new URL('../bin/acm.mjs', import.meta.url)));
  requireThat(fs.statSync(target).isFile(), '安装目标不是普通文件', 'INSTALL_TARGET');
  fs.accessSync(target, fs.constants.X_OK);
  const local = path.join(home, '.local');
  const bin = path.join(local, 'bin');
  const link = path.join(bin, 'acm');
  for (const folder of [home, local, bin]) {
    let state = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (!state && action === 'install') {
      fs.mkdirSync(folder, { mode: 0o755 });
      state = fs.lstatSync(folder);
    }
    if (state) requireThat(state.isDirectory() && state.uid === process.getuid() && !(state.mode & 0o022),
      '入口父目录是链接、非本用户所有或允许他人写入', 'INSTALL_CONFLICT');
  }
  const current = fs.lstatSync(link, { throwIfNoEntry: false });
  const installed = current?.isSymbolicLink() && fs.readlinkSync(link) === target;
  requireThat(!current || installed, '已有 ~/.local/bin/acm 由其它来源维护，保留现状', 'INSTALL_CONFLICT');
  if (!installed && action === 'install') fs.symlinkSync(target, link);
  if (installed && action === 'uninstall') fs.unlinkSync(link);
  console.log(JSON.stringify({ path: link, target, status: action === 'install' || (installed && action === 'status') ? 'installed' : 'absent' }));
} catch (error) {
  const info = error instanceof AcmError ? error : new AcmError('INSTALL_IO', '无法验证或更新本机 ACM 入口');
  console.error(JSON.stringify({ error: { code: info.code, message: info.message } }));
  process.exitCode = 2;
}
