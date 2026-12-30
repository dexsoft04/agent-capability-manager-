"""Read a narrow TOML projection of skill selectors and booleans."""
import json
import sys
import tomllib

try:
    with open(sys.argv[1], 'rb') as file:
        raw = file.read(512 * 1024 + 1)
    if len(raw) > 512 * 1024:
        raise ValueError
    config = tomllib.loads(raw.decode('utf-8'))
    settings = config.get('skills', {})
    if not isinstance(settings, dict) or set(settings) - {'config', 'bundled'}:
        raise ValueError
    bundled = settings.get('bundled', {})
    if not isinstance(bundled, dict) or set(bundled) - {'enabled'} or type(bundled.get('enabled', True)) is not bool:
        raise ValueError
    skills = settings.get('config', [])
    if not isinstance(skills, list):
        raise ValueError
    for row in skills:
        if not isinstance(row, dict) or set(row) not in ({'path', 'enabled'}, {'name', 'enabled'}):
            raise ValueError
        selector = row.get('path', row.get('name'))
        if not isinstance(selector, str) or not selector or type(row['enabled']) is not bool:
            raise ValueError
    print(json.dumps({'skills': skills, 'bundledEnabled': bundled.get('enabled'),
                      'hasDeveloperInstructions': 'developer_instructions' in config}))
except (OSError, ValueError, TypeError, KeyError, AttributeError):
    sys.exit(2)
