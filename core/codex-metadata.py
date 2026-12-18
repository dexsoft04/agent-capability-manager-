"""Read a narrow TOML projection. No config values other than skill paths/booleans cross stdout."""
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
    if set(settings) - {'config'}:
        raise ValueError
    skills = settings.get('config', [])
    if not isinstance(skills, list) or any(
        set(row) != {'path', 'enabled'} or type(row['path']) is not str or type(row['enabled']) is not bool for row in skills
    ):
        raise ValueError
    print(json.dumps({'skills': skills, 'hasSkillConfig': 'config' in settings,
                      'hasDeveloperInstructions': 'developer_instructions' in config,
                      'legacyProfiles': 'profile' in config or 'profiles' in config}))
except (OSError, ValueError, TypeError, KeyError, AttributeError):
    sys.exit(2)
