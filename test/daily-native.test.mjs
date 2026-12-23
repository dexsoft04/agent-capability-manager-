import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/acm.mjs', import.meta.url));
const linux = { skip: process.platform !== 'linux' };

test('the native Linux entries preserve cwd and argv and report unmapped selections', linux, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-daily-native-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (relative, content) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode: 0o600 });
    return file;
  };
  const home = path.join(root, 'home'), cwd = path.join(root, 'unregistered');
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.join(cwd, '.git'));
  put('acm/config.toml', 'version=2\n[hooks]\nrequire_native=true\n');
  put('acm/profiles/custom.toml', '[mcp]\nenabled=["selected-mcp"]\n');
  put('acm/profiles/unrelated.toml', 'invalid=true\n');
  const entries = ['pi', 'claude'].map(engine => {
    const version = engine === 'pi' ? '1.11.0' : '2.1.356 (Claude Code)';
    const stub = put(`${engine}.mjs`, `
      const args = process.argv.slice(2);
      if (args[0] === '--version') console.log(${JSON.stringify(version)});
      else console.log(JSON.stringify([process.cwd(), process.env.HOME, args]));
    `);
    return `[engines.${engine}]\nexecutable=${JSON.stringify(process.execPath)}\nnodeEntry=${JSON.stringify(stub)}\n`;
  });
  put('acm/device.toml', 'version=1\nplatform="linux"\n' + entries.join('\n'));
  const env = { HOME: home, TMPDIR: root, ACM_CONFIG_DIR: path.join(root, 'acm'), PATH: process.env.PATH };
  const invoke = (...argv) => spawnSync(process.execPath, [cli, ...argv], { cwd, env, encoding: 'utf8' });
  for (const engine of ['pi', 'claude']) {
    const args = ['-p', '--', 'Native --env value', '', '"quoted"'];
    const common = invoke('--', engine, ...args);
    assert.equal(common.status, 0, common.stderr);
    assert.deepEqual(JSON.parse(common.stdout), [cwd, home, args]);
    assert.match(common.stderr, /capabilities: hooks\./);
    const named = invoke('--env', 'custom', '--', engine, ...args);
    assert.equal(named.status, 0, named.stderr);
    assert.deepEqual(JSON.parse(named.stdout), [cwd, home, args]);
    assert.match(named.stderr, /capabilities: mcp, hooks\./);
    assert.equal(invoke('--env', 'missing', '--', engine).status, 2);
  }
});
