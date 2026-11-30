/**
 * The adapter catalog: which providers this plugin knows, what each one
 * needs to answer, and which of them this machine can actually answer for.
 *
 * The catalog is the source of truth for the configuration page: every
 * adapter the plugin ships is listed there, whether or not a credential for
 * it exists, so the page can show a provider as "not configured" instead of
 * pretending it does not exist.
 */

import { ADAPTERS } from './providers.js';

/**
 * The order the panel and the configuration page list the adapters in. The
 * plan quotas come first (they are the binding constraint on a coding
 * session), then the wallets, then the providers that need their own
 * subscription.
 */
const CATALOG_ORDER = [
  'minimax-coding-plan',
  'minimax-coding-plan-global',
  'zhipu-coding-plan',
  'xiaomi-balance',
  'deepseek-account',
  'deepseek-balance',
  'openrouter-balance',
  'moonshot-balance',
  'zhipu-balance',
];

/**
 * The credential references one adapter can use.
 *
 * Adapters name one reference, several, or — for the stations that share a
 * key under different names — a list per station.
 *
 * @param {any} adapter
 * @returns {string[]}
 */
export function credentialRefsOf(adapter) {
  if (!adapter) return [];
  if (Array.isArray(adapter.credentialRefs)) return adapter.credentialRefs.filter(Boolean);
  if (typeof adapter.credentialRef === 'string' && adapter.credentialRef) {
    return [adapter.credentialRef];
  }
  if (Array.isArray(adapter.stations)) {
    const refs = [];
    for (const station of adapter.stations) {
      for (const ref of station?.credentialRefs ?? []) {
        if (ref && !refs.includes(ref)) refs.push(ref);
      }
    }
    return refs;
  }
  return [];
}

/**
 * Every adapter the plugin ships, in display order.
 *
 * @returns {{ id: string, label: string, kind: string, credentialRefs: string[], serviceRef?: string }[]}
 */
export function adapterCatalog() {
  const ids = CATALOG_ORDER.filter((id) => ADAPTERS[id]);
  for (const id of Object.keys(ADAPTERS)) {
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.map((id) => {
    const adapter = ADAPTERS[id];
    return {
      id,
      label: adapter.label ?? id,
      kind: adapter.kind ?? 'unknown',
      credentialRefs: credentialRefsOf(adapter),
      serviceRef: adapter.serviceRef,
    };
  });
}

/**
 * The adapters this machine can answer for.
 *
 * An adapter with credential references is detected when one of them resolves
 * to a value; an adapter that reads a Host service — DeepSeek's account
 * wallets — is detected when that service exists.
 *
 * @param {object} ctx
 * @returns {Promise<Set<string>>}
 */
export async function detectAdapters(ctx) {
  const detected = new Set();
  for (const entry of adapterCatalog()) {
    if (entry.serviceRef) {
      try {
        ctx.get(entry.serviceRef);
        detected.add(entry.id);
      } catch {
        /* the service is not composed in this deployment */
      }
      continue;
    }
    if (entry.credentialRefs.length === 0) continue;
    for (const ref of entry.credentialRefs) {
      try {
        const credentials = ctx.get('credentials');
        const hit = await credentials.resolve(ref);
        if (hit?.value && String(hit.value).length > 0) {
          detected.add(entry.id);
          break;
        }
      } catch {
        /* not configured */
      }
    }
  }
  return detected;
}

/**
 * The adapters to show and query.
 *
 * `allowed` is the deployment's allowlist — the `providers` list in the
 * plugin's configuration. An empty allowlist means every adapter is on offer.
 * In automatic mode the panel shows the adapters this machine can answer for;
 * in manual mode it shows exactly what the user ticked.
 *
 * @param {object} options
 * @param {ReturnType<typeof adapterCatalog>} options.catalog
 * @param {string[]} [options.allowed]
 * @param {{ autoDetect?: boolean, enabled?: string[] }} [options.state]
 * @param {Set<string>} options.detected
 * @returns {ReturnType<typeof adapterCatalog>}
 */
export function selectAdapters({ catalog, allowed, state, detected }) {
  const pool = Array.isArray(allowed) && allowed.length
    ? catalog.filter((entry) => allowed.includes(entry.id))
    : catalog;
  if (state?.autoDetect !== false) {
    // Automatic mode shows what this machine can answer for, minus the
    // providers the user has hidden by hand.
    const hidden = new Set(Array.isArray(state?.hidden) ? state.hidden : []);
    return pool.filter((entry) => detected.has(entry.id) && !hidden.has(entry.id));
  }
  const enabled = Array.isArray(state?.enabled) ? state.enabled : [];
  if (enabled.length === 0) return pool;
  return pool.filter((entry) => enabled.includes(entry.id));
}
