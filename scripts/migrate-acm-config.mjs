import fs from 'node:fs';
import path from 'node:path';
import { AcmError, encodeToml, readConfig, requireThat, validatePolicy } from '../core/config.mjs';

// One-time conversion only. Native manifests/protocol JSON do not go through this tool.
const [kind, source, destination] = process.argv.slice(2);
try {
  requireThat(['policy', 'device'].includes(kind) && source?.endsWith('.json') && destination,
    '用法：migrate-acm-config.mjs policy OLD.json NEW_DIRECTORY | device OLD.json NEW.toml');
  const input = readConfig(path.resolve(source), kind);
  const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
  const target = path.resolve(destination);
  if (kind === 'device') {
    requireThat(target.endsWith('.toml'), '设备输出须为新 .toml 文件');
    write(target, encodeToml(input));
    console.log(JSON.stringify({ converted: 'device', needsProfileGrants: true }));
  } else {
    const { acmProfiles, ...shared } = validatePolicy(input);
    const declarations = acmProfiles ?? Object.fromEntries(Object.keys(shared.projects).filter(project => project !== 'default').map(project => [project, { project }]));
    const files = Object.entries(declarations).map(([id, declaration]) => {
      requireThat(id !== 'default', '旧 default Profile 不是独立环境，请先为它指定业务名称');
      const { layer, ...selection } = declaration;
      return [`${id}.toml`, encodeToml({ version: 1, ...selection, ...layer })];
    });
    const sharedToml = encodeToml(shared);
    fs.mkdirSync(target, { mode: 0o700 });
    try {
      write(path.join(target, 'config.toml'), sharedToml);
      if (files.length) fs.mkdirSync(path.join(target, 'profiles'), { mode: 0o700 });
      for (const [name, body] of files) write(path.join(target, 'profiles', name), body);
    } catch (error) {
      fs.rmSync(target, { recursive: true, force: true });
      throw error;
    }
    console.log(JSON.stringify({ converted: 'policy', profileFiles: files.length, authorized: false }));
  }
} catch (error) {
  console.error(error instanceof AcmError ? error.message : '迁移失败：输出必须是新路径；检查目录与权限');
  process.exitCode = 2;
}
