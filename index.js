/**
 * dsh-quota-monitor — Host half.
 *
 * Queries the account allowance of the model providers this deployment is
 * configured for, and publishes the result two ways:
 *
 *   - an HTTP route the browser polls, which the Client half renders; and
 *   - a `quota` tool the model calls when the user asks about their balance.
 *
 * The Host owns the credential boundary: adapters ask the credential service
 * for a reference, and no secret ever reaches the browser. The Client receives
 * only the numbers a dashboard shows.
 */

import { ADAPTERS, runAdapter } from './lib/providers.js';
import { adapterCatalog, detectAdapters, selectAdapters } from './lib/catalog.js';
import { readState, statePath, writeState } from './lib/state.js';

export const name = 'dsh-quota-monitor';

/**
 * Services this plugin uses. `webServer` is optional so the plugin still
 * loads in a headless composition, where only the tool matters.
 */
export const inject = ['tools'];

/** Path prefix of the browser transport. Not under `/api`: that prefix carries a strict Host/Origin fence. */
const ROUTE_PREFIX = '/dsh-quota-monitor';

/** How long a fetched snapshot stays fresh. */
const CACHE_TTL_MS = 60_000;

/** How long the credential detection stays fresh. */
const DETECT_TTL_MS = 20_000;

/** The largest configuration body the route accepts. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Write a JSON response.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function writeJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * A request is trusted when it arrives from loopback with no cross-origin
 * marker. The route answers only aggregate allowance numbers, but it must not
 * be reachable from a page the user did not open.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
function isTrusted(req) {
  const host = String(req.headers.host ?? '');
  const hostname = host.replace(/:\d+$/, '');
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') {
    return false;
  }
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Read a request body, refusing anything larger than the limit. The route
 * only ever accepts a small JSON object, so a bounded read is enough.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<string>}
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {object} ctx
 * @param {object} config
 */
export function apply(ctx, config) {
  // The deployment's allowlist. An empty list means every adapter the plugin
  // ships is on offer.
  const allowed = Array.isArray(config?.providers) ? config.providers : [];
  const refreshSeconds = Number(config?.refreshSeconds ?? 60);
  const catalog = adapterCatalog();
  const path = statePath();

  /** @type {{ at: number, data: any } | undefined} */
  let cache;
  /** @type {Promise<any> | undefined} */
  let inflight;
  /** @type {{ at: number, ids: Set<string> } | undefined} */
  let detection;

  /**
   * The adapters this machine can answer for, cached briefly: a credential
   * added mid-session should show up without a restart, but not cost a
   * credential read on every poll.
   *
   * @returns {Promise<Set<string>>}
   */
  const detected = async () => {
    const now = Date.now();
    if (detection && now - detection.at < DETECT_TTL_MS) return detection.ids;
    const ids = await detectAdapters(ctx);
    detection = { at: now, ids };
    return ids;
  };

  /**
   * The adapters to show, honouring the user's selection.
   *
   * @returns {Promise<string[]>}
   */
  const selected = async () => {
    const state = readState(path.file);
    const ids = selectAdapters({
      catalog,
      allowed,
      state,
      detected: await detected(),
    });
    return ids.map((entry) => entry.id);
  };

  /**
   * Fetch every selected provider, in parallel, and cache the snapshot.
   *
   * @param {boolean} force
   * @returns {Promise<any>}
   */
  const snapshot = async (force = false) => {
    const now = Date.now();
    if (!force && cache && now - cache.at < CACHE_TTL_MS) return cache.data;
    if (inflight) return inflight;
    inflight = (async () => {
      const chosen = await selected();
      const results = await Promise.all(
        chosen.map(async (adapterId) => {
          const adapter = ADAPTERS[adapterId];
          const label = adapter?.label ?? adapterId;
          if (!adapter) {
            return {
              kind: 'unavailable',
              provider: adapterId,
              label,
              reason: `未知适配器 ${adapterId}`,
            };
          }
          return runAdapter(ctx, adapterId);
        }),
      );
      const state = readState(path.file);
      const data = {
        updatedAt: Date.now(),
        refreshSeconds,
        autoDetect: state.autoDetect,
        providers: results,
      };
      cache = { at: Date.now(), data };
      return data;
    })();
    try {
      return await inflight;
    } finally {
      inflight = undefined;
    }
  };

  // ---- browser transport ----
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer;
    if (!webServer || typeof webServer.register !== 'function') return;
    webCtx.effect(
      () =>
        webServer.register({
          kind: 'prefix',
          path: ROUTE_PREFIX,
          handler: async (req, res) => {
            if (!isTrusted(req)) {
              writeJson(res, 403, { ok: false, error: 'forbidden' });
              return;
            }
            const url = new URL(req.url ?? '/', 'http://dsh.internal');
            try {
              if (url.pathname === `${ROUTE_PREFIX}/quota`) {
                const force = url.searchParams.get('refresh') === '1';
                writeJson(res, 200, { ok: true, data: await snapshot(force) });
                return;
              }
              if (url.pathname === `${ROUTE_PREFIX}/providers`) {
                const state = readState(path.file);
                const detectedIds = await detected();
                const chosen = new Set(
                  selectAdapters({
                    catalog,
                    allowed,
                    state,
                    detected: detectedIds,
                  }).map((entry) => entry.id),
                );
                writeJson(res, 200, {
                  ok: true,
                  data: {
                    autoDetect: state.autoDetect,
                    enabled: state.enabled,
                    hidden: state.hidden,
                    adapters: catalog.map((entry) => ({
                      ...entry,
                      detected: detectedIds.has(entry.id),
                      selected: chosen.has(entry.id),
                    })),
                  },
                });
                return;
              }
              if (url.pathname === `${ROUTE_PREFIX}/settings`) {
                if (req.method === 'POST') {
                  const body = await readBody(req);
                  let parsed;
                  try {
                    parsed = body ? JSON.parse(body) : {};
                  } catch {
                    writeJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
                    return;
                  }
                  const known = new Set(catalog.map((entry) => entry.id));
                  const enabled = Array.isArray(parsed?.enabled)
                    ? parsed.enabled.filter((id) => known.has(id))
                    : [];
                  const hidden = Array.isArray(parsed?.hidden)
                    ? parsed.hidden.filter((id) => known.has(id))
                    : [];
                  const next = writeState(path.file, {
                    autoDetect: parsed?.autoDetect !== false,
                    enabled,
                    hidden,
                  });
                  // The selection decides what is queried, so the cached
                  // snapshot is stale the moment it changes.
                  cache = undefined;
                  writeJson(res, 200, { ok: true, data: next });
                  return;
                }
                writeJson(res, 200, { ok: true, data: { ...readState(path.file), path: path.file } });
                return;
              }
              writeJson(res, 404, { ok: false, error: 'not found' });
            } catch (error) {
              writeJson(res, 500, {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          },
        }),
      'quota-monitor: browser route',
    );
  });

  // ---- tool the model calls ----
  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.tools.register({
      name: 'quota',
      description:
        '查询当前配置的模型提供商账户额度（余额或套餐剩余百分比）。当用户问"额度还剩多少/余额/套餐用量"时使用。',
      parameters: {
        type: 'object',
        properties: {
          provider: {
            type: 'string',
            description: '只查询指定 provider；省略则返回全部',
          },
          refresh: {
            type: 'boolean',
            description: '跳过缓存强制重新查询，默认 false',
          },
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: String(value) }],
      },
      async execute(args, exec) {
        try {
          const data = await snapshot(args?.refresh === true);
          const wanted = typeof args?.provider === 'string' ? args.provider : undefined;
          const list = wanted
            ? data.providers.filter((entry) => entry.provider === wanted)
            : data.providers;
          if (wanted && list.length === 0) {
            return `没有名为 ${wanted} 的 provider。当前已配置：${data.providers
              .map((entry) => entry.provider)
              .join('、')}`;
          }
          return formatText(list);
        } catch (error) {
          return `查询失败：${error instanceof Error ? error.message : String(error)}`;
        }
      },
    });
  });

  return () => {
    cache = undefined;
    detection = undefined;
  };
}

/**
 * Format quota results as the short text the model reads.
 *
 * @param {any[]} list
 * @returns {string}
 */
function formatText(list) {
  if (list.length === 0) return '没有可用的额度数据。';
  const lines = list.map((entry) => {
    if (entry.kind === 'percent') {
      const reset = entry.resetsInMs
        ? `，${Math.max(1, Math.round(entry.resetsInMs / 60_000))} 分钟后重置`
        : '';
      const detail = entry.detail ? `（${entry.detail}）` : '';
      return `${entry.label}：${entry.period}剩余 ${entry.remaining}%${reset}${detail}`;
    }
    if (entry.kind === 'balance') {
      const detail = entry.detail ? `（${entry.detail}）` : '';
      return `${entry.label}：余额 ${entry.currency ?? ''}${entry.amount}${detail}`;
    }
    return `${entry.label}：无法查询（${entry.reason}）`;
  });
  return lines.join('\n');
}
