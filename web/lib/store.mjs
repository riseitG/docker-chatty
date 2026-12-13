import fs from 'node:fs';

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? fallback;
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`Could not read ${file}: ${err.message}`);
    return fallback;
  }
}

/** Replaces the file in one step, so a crash never leaves half a file. */
export function writeJson(file, data, mode = 0o644) {
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
  fs.renameSync(tmp, file);
}
