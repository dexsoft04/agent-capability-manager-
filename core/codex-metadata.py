"""Read a narrow TOML projection. No config values other than skill paths/booleans cross stdout."""
import hashlib
import json
import re
import sys
import tomllib

try:
    with open(sys.argv[1], 'rb') as file:
        raw = file.read(512 * 1024 + 1)
    if len(raw) > 512 * 1024:
        raise ValueError
    config = tomllib.loads(raw.decode('utf-8'))
    if sys.argv[2:] == ['project-native-policy']:
        # The native process owns these settings. Return only an identity stamp.
        if set(config) - {'approval_policy', 'sandbox_mode', 'notify'}:
            raise ValueError
        if any(type(config[key]) is not str for key in ('approval_policy', 'sandbox_mode') if key in config):
            raise ValueError
        if 'notify' in config and (not isinstance(config['notify'], list)
                                  or any(type(arg) is not str or '\0' in arg for arg in config['notify'])):
            raise ValueError
        print(json.dumps({'sha256': hashlib.sha256(raw).hexdigest()}))
        sys.exit(0)
    if 'profile' in config or 'profiles' in config:
        print(json.dumps({'legacyProfiles': True}))
        sys.exit(0)
    settings = config.get('skills', {})
    if set(settings) - {'config'}:
        raise ValueError
    skills = settings.get('config', [])
    if not isinstance(skills, list) or any(
        set(row) != {'path', 'enabled'} or type(row['path']) is not str or type(row['enabled']) is not bool for row in skills
    ):
        raise ValueError
    # Static capability evidence only. Do not emit values, commands, environment, URLs or trust tokens.
    mcp, hook_refs, feature = {}, {}, None
    if sys.argv[2:] == ['contract']:
        servers = config.get('mcp_servers', {})
        if not isinstance(servers, dict) or any(not isinstance(row, dict) for row in servers.values()):
            raise ValueError
        mcp = {name: row.get('enabled', True) is True for name, row in servers.items()}
        pattern = re.compile(r"""(?<![\w.-])([a-z][a-z0-9_]*\.py)(?=$|[\s'";])""")
        for event, groups in config.get('hooks', {}).items():
            if not re.fullmatch(r'[A-Z][A-Za-z]{2,31}', event) or not isinstance(groups, list):
                continue
            hook_refs[event] = [names for group in groups for hook in group.get('hooks', [])
                                if hook.get('type') == 'command'
                                if (names := sorted(set(pattern.findall(hook.get('command', '')))))]
        feature = config.get('features', {}).get('hooks')
    print(json.dumps({'skills': skills, 'hasDeveloperInstructions': 'developer_instructions' in config,
                      'customProjectDiscovery': bool({'project_root_markers', 'project_doc_fallback_filenames'} & config.keys()),
                      'hooksEnabled': feature if type(feature) is bool else None, 'hookRefs': hook_refs, 'mcp': mcp}))
except (OSError, ValueError, TypeError, KeyError, AttributeError):
    sys.exit(2)
