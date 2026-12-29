import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareManagedHooks } from '../core/managed-hooks.mjs';
import { assemblyAssets } from '../core/plan.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const linux = { skip: process.platform !== 'linux' };
const hook = 'export default function (pi) { pi.on("session_start", () => {}); }\n';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-pi-hook-links-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agent = path.join(root, 'agent');
  const work = path.join(root, 'work');
  const assetsRoot = path.join(root, 'assets');
  const source = path.join(root, 'restricted', '.pi', 'agent');
  const entry = path.join(assetsRoot, 'hook.mjs');
  fs.mkdirSync(agent, { mode: 0o700 });
  fs.mkdirSync(path.join(work, '.git'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(assetsRoot, 'managed'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(source, 'extensions'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(entry, hook, { mode: 0o600 });
  const manifest = JSON.stringify({ version: 1, files: { 'hook.mjs': digest(hook) },
    extensions: { audit: { entry: 'hook.mjs', events: ['session_start'] } } });
  fs.writeFileSync(path.join(assetsRoot, 'managed/pi.json'), manifest, { mode: 0o600 });
  const device = { platform: 'linux', roots: { 'managed-hooks': assetsRoot }, hookApprovals: { pi: digest(manifest) } };
  const prepare = (argv, ids = ['audit']) => prepareManagedHooks(ids, { argv,
    context: { engine: 'pi', workspace: work }, device, ambient: { HOME: root, PI_CODING_AGENT_DIR: agent },
    assets: assemblyAssets(device), version: () => '1.12.0' });
  const settings = path.join(agent, 'settings.json');
  const sourceSettings = path.join(source, 'pi-settings.toml');
  const extensions = path.join(agent, 'extensions');
  const sourceExtensions = path.join(source, 'extensions');
  fs.writeFileSync(sourceSettings, '{}', { mode: 0o600 });
  return { agent, work, source, entry, prepare, settings, sourceSettings, extensions, sourceExtensions };
}

for (const [name, linkSettings, linkExtensions] of [['entity', false, false], ['settings link', true, false],
  ['extensions link', false, true], ['both links', true, true]]) {
  test(`Pi managed Hook discovery keeps native ${name} and still detects duplicate content`, linux, t => {
    const { prepare, settings, sourceSettings, extensions, sourceExtensions } = fixture(t);
    if (linkSettings) fs.symlinkSync(sourceSettings, settings);
    else fs.writeFileSync(settings, '{}');
    if (linkExtensions) fs.symlinkSync(sourceExtensions, extensions);
    else fs.mkdirSync(extensions, { mode: 0o700 });
    const ready = prepare();
    assert.equal(ready.view.status, 'ready', ready.error);
    assert.doesNotThrow(() => ready.verify());
    assert.equal(prepare([], []), undefined);
    fs.writeFileSync(path.join(extensions, 'duplicate.js'), hook, { mode: 0o600 });
    assert.match(prepare().error, /already reachable/);
    assert.throws(() => ready.verify(), /already reachable/);
  });
}

test('Pi resolves linked settings entries relative to the native root and rejects unverified packages', linux, t => {
  const { agent, prepare, settings, sourceSettings, extensions, sourceExtensions } = fixture(t);
  fs.symlinkSync(sourceSettings, settings);
  fs.writeFileSync(path.join(agent, 'existing.mjs'), hook);
  fs.writeFileSync(sourceSettings, '{"extensions":["./existing.mjs"]}');
  assert.match(prepare().error, /already reachable/);
  fs.symlinkSync(sourceExtensions, extensions);
  fs.mkdirSync(path.join(extensions, 'folder', 'deep'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(extensions, 'folder/deep/duplicate.mjs'), hook, { mode: 0o600 });
  fs.writeFileSync(sourceSettings, '{"extensions":["./extensions/folder/deep/duplicate.mjs"]}');
  assert.match(prepare().error, /already reachable/);
  fs.writeFileSync(sourceSettings, '{"extensions":["./extensions"]}');
  assert.equal(prepare().view.status, 'ready');
  fs.writeFileSync(sourceSettings, '{"packages":["npm:unverified-example"]}');
  assert.match(prepare().error, /package extension sources/);
});

test('Pi blocks dangling and chained links, untrusted sources and project redirects', linux, t => {
  const { work, source, prepare, settings, sourceSettings, extensions, sourceExtensions } = fixture(t);
  fs.symlinkSync(path.join(source, 'missing.json'), settings);
  assert.match(prepare().error, /existing canonical source/);
  fs.unlinkSync(settings);
  const alias = path.join(source, 'alias.json');
  fs.symlinkSync(sourceSettings, alias);
  fs.symlinkSync(alias, settings);
  assert.match(prepare().error, /existing canonical source/);
  fs.unlinkSync(settings);
  fs.symlinkSync(sourceSettings, settings);
  fs.chmodSync(sourceSettings, 0o666);
  assert.equal(prepare().view.status, 'blocked');
  fs.chmodSync(sourceSettings, 0o600);
  const sourceAncestor = path.dirname(path.dirname(source));
  fs.chmodSync(sourceAncestor, 0o775);
  assert.equal(prepare().view.status, 'blocked');
  fs.chmodSync(sourceAncestor, 0o700);
  fs.symlinkSync(sourceExtensions, extensions);
  fs.chmodSync(sourceExtensions, 0o777);
  assert.equal(prepare().view.status, 'blocked');
  fs.chmodSync(sourceExtensions, 0o700);
  fs.symlinkSync(sourceSettings, path.join(sourceExtensions, 'redirect.mjs'));
  assert.match(prepare().error, /redirected entry/);
  fs.unlinkSync(path.join(sourceExtensions, 'redirect.mjs'));
  fs.mkdirSync(path.join(work, '.pi'));
  fs.symlinkSync(sourceExtensions, path.join(work, '.pi', 'extensions'));
  assert.match(prepare().error, /extension discovery is redirected/);
});

test('Pi rechecks verified link identity before launch and keeps pinned assets canonical', linux, t => {
  const { source, entry, prepare, settings, sourceSettings } = fixture(t);
  fs.symlinkSync(sourceSettings, settings);
  const ready = prepare();
  assert.equal(ready.view.status, 'ready', ready.error);
  const other = path.join(source, 'replacement.json');
  fs.writeFileSync(other, '{}', { mode: 0o600 });
  fs.unlinkSync(settings);
  fs.symlinkSync(other, settings);
  assert.equal(prepare().view.status, 'ready');
  assert.throws(() => ready.verify(), /native discovery links changed/);
  fs.writeFileSync(other, hook);
  fs.unlinkSync(entry);
  fs.symlinkSync(other, entry);
  assert.equal(prepare().view.status, 'blocked');
});
