/**
 * A small JSON file that remembers what was already sent, so a server that
 * stays low doesn't trigger an SMS on every check.
 */

import fs from "node:fs";
import path from "node:path";

export function loadState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { servers: {}, failures: { count: 0, lastEmailAt: null } };
  }
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file); // atomic on the same disk
}
