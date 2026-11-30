/**
 * The user's choice of providers, kept in the profile's own directory.
 *
 * The plugin's configuration (the `providers` list in its patch) is the
 * deployment's allowlist and stays static; what the user ticks in the
 * configuration page is a per-profile selection that overrides it at runtime.
 * It is stored beside the profile's other state rather than in the plugin's
 * configuration, so ticking a box never rewrites the patch.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** The state a profile starts from: follow whatever is configured. */
export const DEFAULT_STATE = { autoDetect: true, enabled: [], hidden: [] };

/**
 * The profile this process belongs to.
 *
 * The Host names the profile directory with `DSH_PROFILE_DIR` when it sets
 * it, and the profile name in `DSH_PROFILE`. A desktop launch reports the
 * profile in its user-agent suffix (`dsh-profile/desktop`) instead, so that
 * is read as well: without it the state would land in a `default` directory
 * that no profile reads.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function profileName(env = process.env) {
  const direct = env.DSH_PROFILE?.trim();
  if (direct) return direct;
  const suffix = env.DSH_USER_AGENT_SUFFIX?.trim() ?? '';
  const match = /(?:^|[\s;])dsh-profile\/([A-Za-z0-9._-]+)/.exec(suffix);
  return match ? match[1] : 'default';
}

/**
 * Where the state file lives.
 *
 * The profile directory holds the profile's own configuration, added plugins
 * and state, so the selection follows the profile it was made in. The harness
 * home is `DSH_HOME`, which the Host sets.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ dir: string, file: string }}
 */
export function statePath(env = process.env) {
  const home = env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  const profileDir = env.DSH_PROFILE_DIR?.trim();
  const dir = profileDir || join(home, 'profiles', profileName(env));
  return { dir, file: join(dir, 'dsh-quota-monitor.json') };
}

/**
 * Read the stored selection, falling back to the default when the file is
 * missing or unreadable. A malformed file is not worth failing over: the
 * panel simply starts from the default again.
 *
 * @param {string} file
 * @returns {{ autoDetect: boolean, enabled: string[] }}
 */
export function readState(file) {
  try {
    if (!existsSync(file)) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return {
      autoDetect: parsed?.autoDetect !== false,
      enabled: Array.isArray(parsed?.enabled)
        ? parsed.enabled.filter((id) => typeof id === 'string')
        : [],
      hidden: Array.isArray(parsed?.hidden)
        ? parsed.hidden.filter((id) => typeof id === 'string')
        : [],
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

/**
 * Store the selection. The write goes to a temporary file first and is then
 * renamed over the target, so a crash mid-write cannot leave a half-written
 * file behind.
 *
 * @param {string} file
 * @param {{ autoDetect?: boolean, enabled?: string[] }} state
 * @returns {{ autoDetect: boolean, enabled: string[] }}
 */
export function writeState(file, state) {
  const next = {
    autoDetect: state?.autoDetect !== false,
    enabled: Array.isArray(state?.enabled)
      ? state.enabled.filter((id) => typeof id === 'string')
      : [],
    hidden: Array.isArray(state?.hidden)
      ? state.hidden.filter((id) => typeof id === 'string')
      : [],
  };
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  renameSync(temporary, file);
  return next;
}
