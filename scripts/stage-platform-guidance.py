#!/usr/bin/env python3
"""One-time, local migration of an explicitly selected legacy platform fragment.

Does not launch Codex, follow input symlinks, write back, create approvals, or emit private text.
Only a caller-supplied new file is written. Run from a private staging directory.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tomllib


def stage(source, target, defer_mcp=None):
    if target.suffix != '.md':
        raise ValueError('output must be a new Markdown file')
    with os.fdopen(os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 512 * 1024:
            raise ValueError('source is not a small independent input')
        raw = handle.read(512 * 1024 + 1)
    config = tomllib.loads(raw.decode('utf-8'))
    residual = set(config) - {'developer_instructions'}
    if residual:
        servers = config.get('mcp_servers')
        if residual != {'mcp_servers'} or not defer_mcp or not isinstance(servers, dict) or set(servers) != {defer_mcp}:
            raise ValueError('non-instruction fields present: stop and inventory tools/settings separately; no file written')
    elif defer_mcp:
        raise ValueError('the explicitly deferred MCP was not found; no file written')
    text = config.get('developer_instructions')
    if not isinstance(text, str) or not text.strip() or '\0' in text or len(text.encode()) > 8192:
        raise ValueError('missing or invalid platform fragment')
    if not target.parent.is_dir() or target.parent.resolve() != target.parent.absolute():
        raise ValueError('output parent must be an existing physical directory')
    info = target.parent.stat()
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise ValueError('output parent must be private to the current user (0700)')
    fragment = text.replace('\r\n', '\n').strip().encode()
    with os.fdopen(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600), 'wb') as handle:
        handle.write(fragment + b'\n')
    return {'bytes': len(fragment), 'sha256': hashlib.sha256(fragment).hexdigest(), 'approval': 'not-granted',
            **({'deferredMcp': defer_mcp, 'migrationStatus': 'blocked-pending-tool'} if defer_mcp else {})}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    parser.add_argument('--defer-mcp', metavar='ID', help='stage instructions only; require exactly this residual MCP name and leave migration blocked')
    args = parser.parse_args()
    if args.defer_mcp and not re.fullmatch(r'[a-z][a-z0-9_-]{0,63}', args.defer_mcp):
        parser.error('invalid MCP identifier')
    try:
        print(json.dumps(stage(args.source, args.target, args.defer_mcp)))
    except (OSError, ValueError) as error:
        message = str(error) if type(error) is ValueError else 'cannot read valid input or create a new private output'
        print(json.dumps({'error': message}), file=sys.stderr)
        sys.exit(2)


if __name__ == '__main__':
    main()
