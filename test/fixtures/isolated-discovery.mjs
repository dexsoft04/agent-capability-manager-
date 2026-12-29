import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectionPaths } from '../../core/adapters.mjs';
import { engines } from '../../core/config.mjs';

// A fixture temp directory can live beneath a developer's real home. Keep
// discovery inside the fixture real, including checks above its workspaces.
// The mock only supplies an empty host for the known external discovery paths.
const boundary = fs.realpathSync(os.tmpdir());
const external = new Set();
for (const engine of engines) {
  const { project, system } = detectionPaths(engine, boundary);
  for (const file of [...project, ...system]) {
    const relative = path.relative(boundary, file);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) external.add(file);
  }
}

const lstatSync = fs.lstatSync;
fs.lstatSync = (file, options) => {
  if (!external.has(file)) return lstatSync(file, options);
  if (options?.throwIfNoEntry === false) return undefined;
  throw Object.assign(new Error('No host discovery entry in the fixture'), { code: 'ENOENT' });
};
