#!/usr/bin/env python3
"""Private, disposable Codex discovery fixture. Copies only SKILL.md and Codex sidecars.

The two real config files are metadata inputs only: project their skill path/booleans.
Never copy or use other keys, real Hooks, MCP servers, plugin caches or account state.
"""
import json
import os
from pathlib import Path
import shutil
import sys
import tomllib


def stage(out, source, demodev, demonotes):
    if out.exists() or out.parent.stat().st_uid != os.getuid() or out.parent.stat().st_mode & 0o077:
        raise ValueError('fixture needs a fresh destination in a private parent')
    home = out / 'home'
    catalog = home / '.agents/skills'
    sources = out / 'catalog-sources'
    catalog.mkdir(parents=True, mode=0o700)
    paths = {}
    installed, unavailable = [], []
    for alias in sorted(source.iterdir()):
        if alias.name.startswith('.'):
            continue
        entry = alias / 'SKILL.md'
        try:
            original = entry.resolve(strict=True)
        except FileNotFoundError:
            if not alias.is_symlink() or (alias.exists() and any(alias.rglob('SKILL.md'))):
                raise
            unavailable.append(alias.name)
            continue
        if not original.is_file() or original.stat().st_size > 1024 * 1024:
            raise ValueError('unexpected skill metadata shape')
        dest = (sources if alias.is_symlink() else catalog) / alias.name
        dest.mkdir(parents=True)
        fixture_alias = catalog / alias.name
        if alias.is_symlink():
            fixture_alias.symlink_to(dest, target_is_directory=True)
        shutil.copyfile(original, dest / 'SKILL.md')
        sidecar = alias / 'agents/openai.yaml'
        if sidecar.is_file():
            if sidecar.stat().st_size > 16 * 1024:
                raise ValueError('sidecar too large')
            (dest / 'agents').mkdir()
            shutil.copyfile(sidecar, dest / 'agents/openai.yaml')
        for old, new in [(entry, fixture_alias / 'SKILL.md'), (original, dest / 'SKILL.md')]:
            if old in paths and paths[old] != new:
                raise ValueError('multiple installed entries share one source')
            paths[old] = new
        installed.append(alias.name)
    for lane, file in [('demodev', demodev), ('demonotes', demonotes)]:
        root = out / 'state' / lane
        root.mkdir(parents=True)
        (root / 'AGENTS.md').write_text('CATALOG_PROBE_NATIVE_USER_GUIDANCE\n')
        with file.open('rb') as handle:
            rules = tomllib.load(handle)['skills']['config']
        text = 'model = "gpt-5.6-sol"\nmodel_reasoning_effort = "medium"\n[features]\ncode_mode = true\n[memories]\ngenerate_memories = false\nuse_memories = false\n'
        seen = set()
        for row in rules:
            old = Path(row['path'])
            if set(row) != {'path', 'enabled'} or type(row['enabled']) is not bool or old not in paths:
                raise ValueError('unmapped or ambiguous native skill rule')
            new = paths[old]
            if new in seen:
                raise ValueError('duplicate remapped native rule')
            seen.add(new)
            text += f'[[skills.config]]\npath = {json.dumps(str(new))}\nenabled = {str(row["enabled"]).lower()}\n'
        (root / 'config.toml').write_text(text)
    (out / 'fixture.json').write_text(json.dumps({'installed': installed, 'unavailableRootEntries': unavailable, 'realRootsCopied': False}))


if __name__ == '__main__':
    if len(sys.argv) != 5:
        sys.exit('Usage: catalog-fixture.py /private/stage /user-skill-dir /demodev/config.toml /demonotes/config.toml')
    try:
        stage(*(Path(value).absolute() for value in sys.argv[1:]))
    except (OSError, ValueError, KeyError, TypeError) as err:
        why = str(err) if type(err) is ValueError else type(err).__name__
        sys.exit(f'Cannot safely stage the native skill catalog: {why}')
