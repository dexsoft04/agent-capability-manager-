"""TOML 1.0 parser for ACM user-maintained configuration. No evaluation or imports from cwd."""
import json
import re
import sys
import tomllib

try:
    raw = sys.stdin.buffer.read(512 * 1024 + 1)
    if len(raw) > 512 * 1024:
        raise ValueError
    print(json.dumps(tomllib.loads(raw.decode('utf-8')), allow_nan=False))
except tomllib.TOMLDecodeError as exc:
    position = re.search(r'\(at line (\d+), column (\d+)\)$', str(exc))
    line = getattr(exc, 'lineno', None) or (int(position[1]) if position else raw.count(b'\n') + 1)
    col = getattr(exc, 'colno', None) or (int(position[2]) if position else len(raw.rsplit(b'\n', 1)[-1]) + 1)
    print(json.dumps({'line': line, 'column': col, 'duplicate': bool(re.search(r'duplicate|overwrite|already exists|redefine|redeclare', str(exc), re.I))}))
    sys.exit(2)
except (UnicodeError, ValueError, TypeError, OverflowError):
    sys.exit(3)
