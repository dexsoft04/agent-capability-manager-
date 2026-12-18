import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export const mac = process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch);
export const posixHost = process.platform === 'linux' || mac;

// macOS may ship a Python older than tomllib. Use fixed install locations,
// never a Python executable selected by the current workspace or its PATH.
export function pythonCommand() {
  if (process.platform === 'win32') return 'python.exe';
  if (!mac) return '/usr/bin/python3';
  const brew = process.arch === 'arm64' ? '/opt/homebrew/bin/python3' : '/usr/local/bin/python3';
  const command = [brew, '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
    '/usr/local/bin/python3', '/usr/bin/python3'].find(file => fs.existsSync(file));
  if (!command) throw new Error('Install Python 3.11+ for macOS');
  return command;
}

// Darwin's renamex_np with RENAME_SWAP swaps two existing directories
// in one filesystem operation. Never fall back to deleting the live vault.
export function swapMacRelease(stage, current) {
  if (!mac) throw new Error('Directory swap requires macOS');
  const script = `
import ctypes, os, sys
swap = ctypes.CDLL(None, use_errno=True).renamex_np
swap.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
swap.restype = ctypes.c_int
if swap(os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2]), 0x00000002):
    error = ctypes.get_errno()
    raise OSError(error, os.strerror(error))
`;
  return spawnSync(pythonCommand(), ['-IBS', '-c', script, stage, current], {
    cwd: '/', env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10000
  });
}
