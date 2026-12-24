import fs from 'node:fs';
import path from 'node:path';

const packages = Object.freeze({
  codex: '@openai/codex',
  pi: '@earendil-works/pi-coding-agent',
  claude: '@anthropic-ai/claude-code',
});

function readSmallFile(file, maxSize) {
  const state = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!state) return;
  if (!state.isFile() || state.size > maxSize) throw new Error('Invalid npm metadata file.');
  return fs.readFileSync(file, 'utf8');
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function codex180Binary(modules, directory, info) {
  const dependency = '@openai/codex-win32-x64';
  const version = '0.180.0-win32-x64';
  if (info.optionalDependencies?.[dependency] !== `npm:@openai/codex@${version}`) return;
  const expected = 'vendor/x86_64-pc-windows-msvc/bin/codex.exe';
  for (const base of [path.join(directory, 'node_modules'), modules]) {
    const platformPackage = path.join(base, dependency);
    const manifest = readSmallFile(path.join(platformPackage, 'package.json'), 256 * 1024);
    if (!manifest) continue;
    const meta = JSON.parse(manifest);
    if (meta.name !== '@openai/codex' || meta.version !== version) continue;
    const binary = path.join(platformPackage, expected);
    if (fs.realpathSync(platformPackage) === platformPackage && fs.realpathSync(binary) === binary &&
        fs.statSync(binary).isFile()) return { file: binary, prefix: [] };
  }
}

export function windowsNpmEntry(root, engine, { nativeCodex = false } = {}) {
  if (!Object.hasOwn(packages, engine)) return {};
  const packageName = packages[engine];
  const modules = path.basename(root).toLowerCase() === '.bin' ? path.dirname(root) : path.join(root, 'node_modules');
  const directory = path.join(modules, packageName);
  const shimFile = path.join(root, engine + '.cmd');
  let info;
  try {
    const manifest = readSmallFile(path.join(directory, 'package.json'), 256 * 1024);
    if (manifest === undefined) {
      return fs.lstatSync(shimFile, { throwIfNoEntry: false })
        ? { issue: 'A CMD shim exists, but the expected npm package manifest is missing.' }
        : {};
    }
    info = JSON.parse(manifest);
  } catch {
    return { issue: 'The npm package manifest is unreadable or invalid.' };
  }
  const bin = typeof info?.bin === 'string' ? info.bin : info?.bin?.[engine];
  if (info?.name !== packageName || typeof bin !== 'string' || !/\.(?:exe|[cm]?js)$/i.test(bin) || /^[/\\]|^[a-z]:/i.test(bin)) {
    return { issue: 'The npm package has no supported EXE or Node bin entry for the requested agent.' };
  }
  const entry = path.resolve(directory, bin.replaceAll('\\', '/'));
  if (!isWithin(directory, entry)) return { issue: 'The npm bin entry points outside its package.' };

  // Use only the path field from npm's shim. Arbitrary shim commands and arguments
  // are irrelevant, and a recognized shim must agree with the installed bin metadata.
  try {
    const shim = readSmallFile(shimFile, 16 * 1024);
    const target = shim?.match(/"%(?:~dp0|dp0%)[\\/]?([^"\r\n]+)"[ \t]+%\*(?:[ \t]*\r?$)/im)?.[1];
    if (target && path.relative(entry, path.resolve(root, target.replaceAll('\\', '/')))) {
      return { issue: 'The npm CMD shim target disagrees with the installed package bin entry.' };
    }
    const actual = fs.realpathSync(entry);
    if (!isWithin(fs.realpathSync(directory), actual) || !fs.statSync(actual).isFile() ||
        path.extname(bin).toLowerCase() !== path.extname(actual).toLowerCase()) {
      return { issue: 'The npm bin entry is not a regular EXE or Node entry inside its package.' };
    }
    if (nativeCodex && engine === 'codex' && info.version === '0.180.0' && /\.[cm]?js$/i.test(bin)) {
      const candidate = codex180Binary(modules, directory, info);
      return candidate ? { candidate } : { issue: 'The matching Codex 0.180.0 Windows x64 native package is required.' };
    }
    return { candidate: /\.exe$/i.test(bin) ? { file: actual, prefix: [] } : { file: process.execPath, prefix: [actual] } };
  } catch {
    return { issue: 'The npm CMD shim or its declared bin entry is missing or unreadable.' };
  }
}
