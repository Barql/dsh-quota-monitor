/**
 * Provider quota adapters.
 *
 * Every adapter answers one question: how much of the account's allowance is
 * left? Each returns the same shape so the Host and the Client never learn a
 * provider's wire format:
 *
 *   - `kind: 'percent'`  a percentage of a periodic allowance (plan quotas)
 *   - `kind: 'balance'`  a monetary balance (pay-as-you-go accounts)
 *
 * An adapter never throws for a missing or rejected credential: it returns an
 * `unavailable` result carrying the reason, because a dashboard for one
 * provider must still render when another provider's key is absent or stale.
 */

/** @typedef {'percent' | 'balance' | 'unavailable'} QuotaKind */

/**
 * @typedef {object} QuotaResult
 * @property {QuotaKind} kind
 * @property {string} provider     provider route id this result belongs to
 * @property {string} label        short human label
 * @property {number} [remaining]  percentage of the allowance left, 0-100
 * @property {number} [total]      the allowance, same unit as `remaining`
 * @property {number} [used]       what is consumed, same unit as `remaining`
 * @property {string} [currency]   display symbol (¥ or $) for `kind: 'balance'`
 * @property {number} [amount]     balance for `kind: 'balance'`
 * @property {string} [period]     human label of the window the number covers
 * @property {number} [resetsInMs] milliseconds until the window rolls over
 * @property {string} [detail]     extra provider-specific context
 * @property {string} [reason]     why the value is unavailable
 */

/** Timeout for a single provider request. */
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Fetch JSON with a timeout, returning the parsed body.
 *
 * @param {string} url
 * @param {Record<string, string>} headers
 * @returns {Promise<any>}
 */
async function fetchJson(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const text = await response.text();
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`响应不是 JSON（HTTP ${response.status}）`);
    }
    if (!response.ok) {
      const message =
        body?.error?.message ?? body?.message ?? body?.msg ?? `HTTP ${response.status}`;
      throw new Error(String(message));
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Build the Authorization header for a provider that expects a bearer token.
 *
 * @param {string} key
 * @returns {Record<string, string>}
 */
function bearer(key) {
  return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

/**
 * Turn a provider error into an `unavailable` result.
 *
 * @param {string} provider
 * @param {string} label
 * @param {unknown} error
 * @returns {QuotaResult}
 */
function unavailable(provider, label, error) {
  const message = error instanceof Error ? error.message : String(error);
  return { kind: 'unavailable', provider, label, reason: message };
}

/**
 * Read the credential for a provider from the Harness credential store.
 *
 * The plugin never reads the credentials document itself: the Host owns that
 * boundary, and a plugin asks for a reference. `resolve` is the service's
 * read path and returns `{ value }`; `describe` reports only whether a
 * reference is configured, which is not enough to make a request.
 *
 * @param {object} ctx
 * @param {string} ref
 * @returns {Promise<string | undefined>}
 */
export async function readCredential(ctx, ref) {
  try {
    const credentials = ctx.get('credentials');
    if (!credentials || typeof credentials.resolve !== 'function') return undefined;
    const hit = await credentials.resolve(ref);
    const key = hit?.value;
    return typeof key === 'string' && key.length > 0 ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * MiniMax coding plan: the allowance is published as a remaining percentage
 * for a rolling five-hour window and a weekly window.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function minimaxCodingPlan(ctx, options) {
  const provider = options.provider;
  const label = options.label ?? 'MiniMax';
  const key = await readCredential(ctx, options.credentialRef);
  if (!key) {
    return unavailable(provider, label, new Error(`未配置凭据 ${options.credentialRef}`));
  }
  try {
    const body = await fetchJson(options.url, bearer(key));
    const entries = Array.isArray(body?.model_remains) ? body.model_remains : [];
    const general =
      entries.find((entry) => entry?.model_name === 'general') ?? entries[0];
    if (!general) {
      return unavailable(provider, label, new Error('接口未返回额度数据'));
    }
    const remaining = Number(general.current_interval_remaining_percent);
    if (!Number.isFinite(remaining)) {
      return unavailable(provider, label, new Error('接口未返回剩余百分比'));
    }
    const weekly = Number(general.current_weekly_remaining_percent);
    const resetsInMs = Math.max(0, Number(general.end_time) - Date.now());
    const detail = [];
    if (Number.isFinite(weekly)) {
      detail.push(`本周剩余 ${weekly}%`);
    }
    if (Number.isFinite(general.weekly_boost_permille)) {
      const boost = general.weekly_boost_permille / 1000;
      if (boost > 1) detail.push(`周额度 ${boost}× 加速`);
    }
    return {
      kind: 'percent',
      provider,
      label,
      remaining,
      period: '本 5 小时窗口',
      resetsInMs,
      detail: detail.join(' · ') || undefined,
    };
  } catch (error) {
    return unavailable(provider, label, error);
  }
}

/**
 * DeepSeek pay-as-you-go account balance.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function deepseekBalance(ctx, options) {
  const provider = options.provider;
  const label = options.label ?? 'DeepSeek';
  const key = await readCredential(ctx, options.credentialRef);
  if (!key) {
    return unavailable(provider, label, new Error(`未配置凭据 ${options.credentialRef}`));
  }
  try {
    const body = await fetchJson(options.url, bearer(key));
    const balance = Number(body?.balance_infos?.available_balance);
    if (!Number.isFinite(balance)) {
      return unavailable(provider, label, new Error('接口未返回余额'));
    }
    const topup = Number(body?.balance_infos?.total_granted);
    const detail = Number.isFinite(topup) && topup > 0 ? `累计充值 ¥${topup}` : undefined;
    return {
      kind: 'balance',
      provider,
      label,
      amount: balance,
      currency: '¥',
      detail,
    };
  } catch (error) {
    return unavailable(provider, label, error);
  }
}

/**
 * Xiaomi MiMo account balance and token-plan allowance.
 *
 * MiMo published official quota endpoints in November 2026, which replaced the
 * console-cookie scraping this adapter used to need. The two endpoints take
 * different keys, so the adapter routes on the key's own prefix: `sk-` keys
 * answer the pay-as-you-go balance on `api.xiaomimimo.com`, `tp-` keys answer
 * the token-plan credits on `token-plan-cn.xiaomimimo.com`. One key reaches
 * only its own endpoint, which is why a plan query reports `unavailable` for
 * an `sk-` key instead of a fabricated number.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function xiaomiBalance(ctx, options) {
  const provider = options.provider;
  const label = options.label ?? 'MiMo';
  const key = await readCredential(ctx, options.credentialRef);
  if (!key) {
    return unavailable(provider, label, new Error(`未配置凭据 ${options.credentialRef}`));
  }
  const isPlanKey = key.startsWith('tp-') || key.startsWith('ttp-');
  const url = isPlanKey ? options.planUrl : options.url;
  try {
    const body = await fetchJson(url, bearer(key));
    if (isPlanKey) {
      const quota = body?.quota;
      const total = Number(quota?.total_credits);
      const remaining = Number(quota?.remaining_credits);
      if (!Number.isFinite(total) || !Number.isFinite(remaining)) {
        return unavailable(provider, label, new Error('接口未返回套餐额度'));
      }
      const percent = total > 0 ? Math.round((remaining / total) * 1000) / 10 : 0;
      const period = body?.period;
      const detail = [];
      if (typeof body?.plan_code === 'string') detail.push(`套餐 ${body.plan_code}`);
      if (period?.end_at) detail.push(`周期至 ${period.end_at}`);
      if (body?.auto_renew !== undefined) detail.push(body.auto_renew ? '自动续费开' : '自动续费关');
      return {
        kind: 'percent',
        provider,
        label,
        remaining: percent,
        period: '本期套餐',
        detail: detail.join(' · ') || undefined,
      };
    }
    const info = Array.isArray(body?.balance_infos) ? body.balance_infos[0] : undefined;
    const amount = Number(info?.total_available);
    if (!Number.isFinite(amount)) {
      return unavailable(provider, label, new Error('接口未返回余额'));
    }
    const parts = [];
    const cash = Number(info?.cash_balance);
    const gift = Number(info?.gift_balance);
    const frozen = Number(info?.frozen_balance);
    if (Number.isFinite(cash) && cash > 0) parts.push(`现金 ¥${cash.toFixed(2)}`);
    if (Number.isFinite(gift) && gift > 0) parts.push(`赠金 ¥${gift.toFixed(2)}`);
    if (Number.isFinite(frozen) && frozen > 0) parts.push(`冻结 ¥${frozen.toFixed(2)}`);
    return {
      kind: 'balance',
      provider,
      label,
      amount,
      currency: info?.currency === 'USD' ? '$' : '¥',
      detail: parts.join(' · ') || undefined,
    };
  } catch (error) {
    return unavailable(provider, label, error);
  }
}

/**
 * DeepSeek account balance through the Harness's own account service.
 *
 * A Platform sign-in stores no `DEEPSEEK_API_KEY`: the grant lives in the
 * account service, which is the only thing that can read the recharge and
 * bonus wallets. A deployment with an API key instead uses `deepseek-balance`.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function deepseekAccountBalance(ctx, options) {
  const provider = options.provider;
  const label = options.label ?? 'DeepSeek';
  let account;
  try {
    account = ctx.get('deepseekAccount');
  } catch {
    account = undefined;
  }
  if (!account || typeof account.getBalance !== 'function') {
    return unavailable(provider, label, new Error('DeepSeek 账户服务未挂载'));
  }
  try {
    const result = await account.getBalance({
      // The Host forwards this build's own client version; a missing env var
      // only mislabels telemetry, it does not reject the query.
      version: process.env.DSH_CLIENT_VERSION || '1.0.0',
      locale: 'zh-CN',
      // Platform wants seconds east of UTC; getTimezoneOffset reports minutes west.
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    });
    if (result === null) {
      return unavailable(provider, label, new Error('未登录 DeepSeek 账户'));
    }
    if (result.status !== 'ready') {
      return unavailable(provider, label, new Error('账户余额查询失败'));
    }
    const wallets = [...(result.value ?? []), ...(result.bonusWallets ?? [])];
    if (wallets.length === 0) {
      return unavailable(provider, label, new Error('账户没有可用的钱包余额'));
    }
    // Sum per currency: adding a USD wallet into a CNY total would report a
    // number nobody can spend. Sub-cent residuals (a wallet reading -0.004)
    // round away instead of printing `¥-0.00`.
    const totals = new Map();
    for (const wallet of wallets) {
      const amount = Number(wallet?.balance);
      if (!Number.isFinite(amount)) continue;
      const rounded = Math.round(amount * 100) / 100;
      if (rounded === 0) continue;
      const currency = wallet.currency === 'USD' ? 'USD' : 'CNY';
      totals.set(currency, (totals.get(currency) ?? 0) + rounded);
    }
    const symbol = (currency) => (currency === 'USD' ? '$' : '¥');
    if (totals.size === 0) {
      return {
        kind: 'balance',
        provider,
        label,
        amount: 0,
        currency: '¥',
        detail: '各钱包均无可用余额',
      };
    }
    const primary = totals.has('CNY') ? 'CNY' : [...totals.keys()][0];
    const others = [...totals.entries()]
      .filter(([currency]) => currency !== primary)
      .map(([currency, value]) => `另 ${symbol(currency)}${value.toFixed(2)}`);
    return {
      kind: 'balance',
      provider,
      label,
      amount: Number(totals.get(primary).toFixed(2)),
      currency: symbol(primary),
      detail: others.join(' · ') || undefined,
    };
  } catch (error) {
    return unavailable(provider, label, error);
  }
}

/**
 * OpenRouter credit balance.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function openrouterBalance(ctx, options) {
  const provider = options.provider;
  const label = options.label ?? 'OpenRouter';
  const key = await readCredential(ctx, options.credentialRef);
  if (!key) {
    return unavailable(provider, label, new Error(`未配置凭据 ${options.credentialRef}`));
  }
  try {
    const body = await fetchJson(options.url, bearer(key));
    const amount = Number(body?.data?.total_credits ?? body?.total_credits);
    if (!Number.isFinite(amount)) {
      return unavailable(provider, label, new Error('接口未返回额度'));
    }
    const used = Number(body?.data?.total_usage ?? body?.total_usage);
    const detail = Number.isFinite(used) ? `已用 $${used.toFixed(2)}` : undefined;
    return { kind: 'balance', provider, label, amount, currency: '$', detail };
  } catch (error) {
    return unavailable(provider, label, error);
  }
}

/**
 * Moonshot / Kimi balance.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function moonshotBalance(ctx, options) {
  const provider = options.provider;
  const label = options.label ?? 'Moonshot';
  const key = await readCredential(ctx, options.credentialRef);
  if (!key) {
    return unavailable(provider, label, new Error(`未配置凭据 ${options.credentialRef}`));
  }
  try {
    const body = await fetchJson(options.url, bearer(key));
    const amount = Number(body?.data?.balance);
    if (!Number.isFinite(amount)) {
      return unavailable(provider, label, new Error('接口未返回余额'));
    }
    return { kind: 'balance', provider, label, amount, currency: '¥' };
  } catch (error) {
    return unavailable(provider, label, error);
  }
}

/**
 * The adapter registry. Each entry names the credential reference it reads and
 * the endpoint it calls; a deployment enables one by naming its route id in
 * the plugin's `providers` configuration.
 */
export const ADAPTERS = {
  'minimax-coding-plan': {
    label: 'MiniMax',
    kind: 'percent',
    credentialRef: 'MINIMAX_CN_API_KEY',
    url: 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains',
    query: minimaxCodingPlan,
  },
  'minimax-coding-plan-global': {
    label: 'MiniMax',
    kind: 'percent',
    credentialRef: 'MINIMAX_API_KEY',
    url: 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains',
    query: minimaxCodingPlan,
  },
  'deepseek-balance': {
    label: 'DeepSeek',
    kind: 'balance',
    credentialRef: 'DEEPSEEK_API_KEY',
    url: 'https://api.deepseek.com/user/balance',
    query: deepseekBalance,
  },
  'xiaomi-balance': {
    label: 'MiMo',
    kind: 'balance',
    credentialRef: 'XIAOMI_API_KEY',
    url: 'https://api.xiaomimimo.com/v1/platform/balance',
    planUrl: 'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan',
    query: xiaomiBalance,
  },
  'deepseek-account': {
    label: 'DeepSeek',
    kind: 'balance',
    query: deepseekAccountBalance,
  },
  'openrouter-balance': {
    label: 'OpenRouter',
    kind: 'balance',
    credentialRef: 'OPENROUTER_API_KEY',
    url: 'https://openrouter.ai/api/v1/credits',
    query: openrouterBalance,
  },
  'moonshot-balance': {
    label: 'Moonshot',
    kind: 'balance',
    credentialRef: 'MOONSHOTAI_API_KEY',
    url: 'https://api.moonshot.cn/v1/users/me/balance',
    query: moonshotBalance,
  },
};

/**
 * Run one adapter and return its result, never throwing.
 *
 * @param {object} ctx
 * @param {string} adapterId
 * @returns {Promise<QuotaResult>}
 */
export async function runAdapter(ctx, adapterId) {
  const adapter = ADAPTERS[adapterId];
  if (!adapter) {
    return {
      kind: 'unavailable',
      provider: adapterId,
      label: adapterId,
      reason: `未知适配器 ${adapterId}`,
    };
  }
  try {
    const result = await adapter.query(ctx, adapter);
    // Stamp the adapter id on every result: the query functions read
    // `options.provider`, which the registry does not carry, so without this
    // the field is undefined and JSON drops it — leaving the Client nothing
    // to match the current model's route against when ordering the panel.
    return { ...result, provider: adapterId };
  } catch (error) {
    return unavailable(adapterId, adapter.label, error);
  }
}