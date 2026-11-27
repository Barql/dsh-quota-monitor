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
 * @param {object} ctx
 * @param {object} config
 */
export function apply(ctx, config) {
  const providers = Array.isArray(config?.providers) ? config.providers : ['minimax-coding-plan'];
  const refreshSeconds = Number(config?.refreshSeconds ?? 60);

  /** @type {{ at: number, data: any } | undefined} */
  let cache;
  /** @type {Promise<any> | undefined} */
  let inflight;

  /**
   * Fetch every configured provider, in parallel, and cache the snapshot.
   *
   * @param {boolean} force
   * @returns {Promise<any>}
   */
  const snapshot = async (force = false) => {
    const now = Date.now();
    if (!force && cache && now - cache.at < CACHE_TTL_MS) return cache.data;
    if (inflight) return inflight;
    inflight = (async () => {
      const results = await Promise.all(
        providers.map(async (adapterId) => {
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
      const data = {
        updatedAt: Date.now(),
        refreshSeconds,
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
                writeJson(res, 200, {
                  ok: true,
                  data: providers.map((id) => ({
                    id,
                    label: ADAPTERS[id]?.label ?? id,
                    kind: ADAPTERS[id]?.kind ?? 'unknown',
                  })),
                });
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
