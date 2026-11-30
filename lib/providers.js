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

// ---- Zhipu / BigModel ----

/**
 * A Zhipu credential the gateway refused. It exists only to gate the
 * raw-key retry inside `zhipuFetch`; the station walk treats it like any
 * other failure and moves on.
 */
class ZhipuAuthError extends Error {}

/**
 * The two Zhipu stations, in walk order. Both expose the same gateway paths;
 * they differ in host, currency, and which credential they accept. China
 * comes first because 智谱 is the China platform, and `ZHIPU_API_KEY` is
 * listed on both so a single key works wherever it was issued.
 *
 * @type {{ host: string, currency: string, credentialRefs: string[] }[]}
 */
const ZHIPU_STATIONS = [
  {
    host: 'https://open.bigmodel.cn',
    currency: '¥',
    credentialRefs: ['ZHIPU_API_KEY', 'BIGMODEL_API_KEY'],
  },
  {
    host: 'https://api.z.ai',
    currency: '$',
    credentialRefs: ['ZAI_API_KEY', 'ZHIPU_API_KEY'],
  },
];

/**
 * Read one number out of a Zhipu payload. Money arrives as strings like
 * `"0.000000"` and sometimes as exponential notation; null and `""` mean the
 * field is absent, which is not the same as zero.
 *
 * @param {unknown} value
 * @returns {number | undefined}
 */
function zhipuNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : undefined;
  }
  return undefined;
}

/**
 * Round money to whole cents, the way a wallet reads.
 *
 * @param {number} value
 * @returns {number}
 */
function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Format a token count the way the console does, in 万 and 亿 steps.
 *
 * @param {number} value
 * @returns {string}
 */
function formatTokens(value) {
  if (value >= 1e8) return `${Math.round(value / 1e8)}亿`;
  if (value >= 1e4) return `${Math.round(value / 1e4)}万`;
  return String(Math.round(value));
}

/**
 * A short host for error reasons: `open.bigmodel.cn`, not the scheme.
 *
 * @param {string} host
 * @returns {string}
 */
function shortHost(host) {
  return String(host).replace(/^https?:\/\//, '');
}

/**
 * Whether a rejection means "wrong credential" rather than "wrong request".
 *
 * The gateway's own codes are authoritative when present — 401 in the normal
 * case, 1000 in the platform's identity-check case. Only an HTTP-level throw,
 * which carries no code, falls back to matching the message; both stations
 * word it differently (`令牌已过期或验证不正确` / `token expired or incorrect`),
 * so a code check must come first and language never decides alone.
 *
 * @param {unknown} code
 * @param {unknown} message
 * @returns {boolean}
 */
function isZhipuAuthRejection(code, message) {
  if (code !== undefined && code !== null && code !== '') {
    const numeric = Number(code);
    // 401 and 403 are the gateway's credential rejections; 500 is what a key
    // outside a plan answers with and must not be mistaken for one.
    return numeric === 401 || numeric === 403 || numeric === 1000;
  }
  // Only reached when the failure carried no code at all. The wording must be
  // auth-specific: "invalid parameter" and "参数验证失败" are ordinary request
  // errors and must not send the walk down the raw-key retry.
  return /令牌已过期|验证不正确|token expired|incorrect token|invalid token|身份验证|unauthorized|forbidden/i.test(
    String(message ?? ''),
  );
}

/**
 * Strip anything that looks like a key out of a message before it reaches the
 * panel. The reasons shown in the UI come from the gateway, and a gateway is
 * free to echo the credential it rejected — a reason is not worth leaking a
 * key for.
 *
 * @param {unknown} text
 * @returns {string}
 */
function redactSecrets(text) {
  return String(text ?? '').replace(
    /\b(?:sk|tp|ai|ak)[-_.][A-Za-z0-9_-]{8,}|\b[A-Za-z0-9_-]{24,}\b/g,
    '***',
  );
}

/**
 * The gateway answers HTTP 200 for a rejected key
 * (`{"code":401,"msg":"令牌已过期或验证不正确","success":false}`), so the
 * envelope — not the status line — carries the failure.
 *
 * @param {any} body
 * @returns {Error | undefined} the rejection, or undefined when the call stood
 */
function zhipuEnvelopeError(body) {
  if (!body || typeof body !== 'object') return undefined;
  const raw = body.code;
  const code =
    raw === undefined || raw === null || raw === '' ? undefined : Number(raw);
  const rejected =
    body.success === false || (code !== undefined && code !== 200 && code !== 0);
  if (!rejected) return undefined;
  const message =
    body.msg ??
    body.message ??
    (code !== undefined ? `请求被拒绝（code ${code}）` : '请求被拒绝');
  // A key outside a plan answers with 500; that is a state, not a fault, and
  // saying so plainly beats repeating the gateway's wording.
  const text =
    code === 500
      ? `该 key 不在套餐内（网关 code 500${body.msg ? `：${body.msg}` : ''}）`
      : String(message);
  return new Error(redactSecrets(text));
}

/**
 * One GET against a Zhipu station, with the station's own auth quirk folded in.
 *
 * The gateway is known to accept the key both as `Bearer <key>` and as the raw
 * key, and the two forms are in circulation for these paths. A `Bearer`
 * rejection is therefore retried raw before the station is given up on; a
 * non-auth failure is raised as-is.
 *
 * @param {string} url
 * @param {string} key
 * @returns {Promise<any>} the parsed body
 */
async function zhipuFetch(url, key) {
  const run = async (authorization) => {
    const attempt = fetchJson(url, {
      Authorization: authorization,
      'Content-Type': 'application/json',
    });
    let body;
    try {
      body = await attempt;
    } catch (error) {
      // fetchJson throws on a non-2xx status; the gateway rarely uses one, but
      // an HTTP-level rejection deserves the same raw-key retry as an envelope one.
      const message = redactSecrets(error instanceof Error ? error.message : String(error));
      if (!isZhipuAuthRejection(undefined, message)) throw error;
      throw new ZhipuAuthError(message);
    }
    const rejected = zhipuEnvelopeError(body);
    if (!rejected) return body;
    if (isZhipuAuthRejection(body?.code, rejected.message)) {
      throw new ZhipuAuthError(rejected.message);
    }
    throw rejected;
  };

  try {
    return await run(`Bearer ${key}`);
  } catch (error) {
    if (!(error instanceof ZhipuAuthError)) throw error;
    return await run(key);
  }
}

/**
 * Ask every Zhipu station in order and return the first answer that carries
 * a number.
 *
 * Each station tries every credential it is configured with, not only the
 * first: one account's key may be refused, or answer with no plan, while the
 * next key at the same station holds the allowance the user is asking about.
 * A refused key, an empty wallet, a plan the account does not have, or a
 * missing credential all simply move the walk on — with a single key the
 * outcome matches trying only that key, and with several the first number
 * found wins. When no station carries a number, the reasons are joined so the
 * panel can say which station wanted which credential and what each replied.
 *
 * @param {object} ctx
 * @param {object} options adapter entry carrying `stations`
 * @param {(station: object, key: string) => Promise<QuotaResult>} run
 * @returns {Promise<QuotaResult>}
 */
async function queryZhipu(ctx, options, run) {
  const label = options.label ?? 'Zhipu';
  const stations = Array.isArray(options.stations) ? options.stations : [];
  const reasons = [];
  for (const station of stations) {
    const refs = station.credentialRefs ?? [];
    const keys = await Promise.all(refs.map((ref) => readCredential(ctx, ref)));
    const missing = refs.filter((_, index) => !keys[index]);
    if (missing.length > 0) {
      reasons.push(`${shortHost(station.host)} 未配置凭据（${missing.join(' / ')}）`);
    }
    for (let index = 0; index < refs.length; index += 1) {
      if (!keys[index]) continue;
      try {
        return await run(station, keys[index]);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        reasons.push(`${shortHost(station.host)}：${redactSecrets(message)}`);
      }
    }
  }
  return unavailable(
    options.provider,
    label,
    new Error(reasons.join('；') || '未配置任何智谱凭据'),
  );
}

/**
 * Token resource packages from the package list: name and tokens left.
 *
 * The list counts balance in units of `tokensMagnitude` — a package reading
 * `800` with magnitude `10000` holds eight million tokens — and a row that is
 * neither effective nor carrying a balance is not an allowance.
 *
 * @param {any} body
 * @returns {{ name: string, tokens: number }[]}
 */
function zhipuTokenPackages(body) {
  const rows = Array.isArray(body?.rows)
    ? body.rows
    : Array.isArray(body?.data?.rows)
      ? body.data.rows
      : Array.isArray(body?.data)
        ? body.data
        : [];
  const packages = [];
  for (const row of rows) {
    if (!row) continue;
    // An effective package counts even when its balance reads zero — that is
    // an exhausted allowance, not an absent one.
    const balance = zhipuNumber(row.tokenBalance);
    if (balance === undefined || balance < 0) continue;
    if (row.status !== 'EFFECTIVE' && balance === 0) continue;
    const magnitude = zhipuNumber(row.tokensMagnitude) ?? 1;
    packages.push({
      name: String(row.resourcePackageName || 'Token 包'),
      tokens: balance * magnitude,
    });
  }
  return packages;
}

/**
 * Zhipu pay-as-you-go wallet, plus the token resource packages.
 *
 * The account report is the answer; the package list is supplementary, read
 * only after the report stands, and a failure there never hides a balance the
 * report already gave. A package list cannot turn an empty wallet into a
 * funded one — token packages are a separate allowance, shown as context.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function zhipuBalance(ctx, options) {
  const label = options.label ?? 'Zhipu';
  return queryZhipu(ctx, options, async (station, key) => {
    const report = await zhipuFetch(`${station.host}${options.path}`, key);
    const data = report?.data;
    const available = zhipuNumber(data?.availableBalance ?? data?.balance);
    if (available === undefined) {
      throw new Error(data ? '接口未返回余额' : '接口未返回账户数据');
    }
    const detail = [];
    const recharge = zhipuNumber(data.rechargeAmount);
    const spent = zhipuNumber(data.totalSpendAmount);
    const gift = zhipuNumber(data.giveAmount);
    const frozen = zhipuNumber(data.frozenBalance);
    if (recharge && recharge > 0) detail.push(`累计充值 ${station.currency}${round2(recharge)}`);
    if (spent && spent > 0) detail.push(`已用 ${station.currency}${round2(spent)}`);
    if (gift && gift > 0) detail.push(`赠金 ${station.currency}${round2(gift)}`);
    if (frozen && frozen > 0) detail.push(`冻结 ${station.currency}${round2(frozen)}`);
    try {
      const packages = await zhipuFetch(
        `${station.host}${options.tokenPath}?pageNum=1&pageSize=100`,
        key,
      );
      for (const entry of zhipuTokenPackages(packages).slice(0, 2)) {
        detail.push(`${entry.name} 剩 ${formatTokens(entry.tokens)}`);
      }
    } catch {
      /* supplementary: the cash balance already stands */
    }
    return {
      kind: 'balance',
      provider: options.provider,
      label,
      amount: round2(available),
      currency: station.currency,
      detail: detail.join(' · ') || undefined,
    };
  });
}

/**
 * The limits array from a monitor response, whichever shape it arrived in.
 *
 * @param {any} body
 * @returns {any[]}
 */
function zhipuLimits(body) {
  const container = body?.data ?? body;
  if (Array.isArray(container)) return container;
  if (Array.isArray(container?.limits)) return container.limits;
  return [];
}

/**
 * The window a limit describes, as the platform spells it: a unit code plus a
 * count of that unit. Unit 3 counts hours and unit 6 counts weeks, so the
 * five-hour session is `3` hours of `5` and the weekly window is `6` weeks of
 * `1`. A limit with unit 3 and a different count is another window — a
 * one-hour burst, say — not the one asked for.
 *
 * @param {any} limit
 * @returns {'session' | 'weekly' | null}
 */
function zhipuWindowKind(limit) {
  const unit = zhipuNumber(limit?.unit);
  const count = zhipuNumber(limit?.number);
  if (unit === undefined) return null;
  if (unit === 3 && (count === undefined || count === 5)) return 'session';
  if (unit === 6 && (count === undefined || count === 1)) return 'weekly';
  return null;
}

/**
 * The period a window covers, in the platform's own unit: unit 3 counts
 * hours, unit 6 counts weeks. The label follows the window that was picked,
 * so a one-hour window never wears the five-hour window's name.
 *
 * @param {any} limit
 * @returns {string}
 */
function zhipuWindowPeriod(limit) {
  const unit = zhipuNumber(limit?.unit);
  const count = zhipuNumber(limit?.number);
  if (unit === 3) return `本 ${count ?? 5} 小时窗口`;
  if (unit === 6) return count && count > 1 ? `本 ${count} 周窗口` : '本周窗口';
  return '本周期窗口';
}

/**
 * The limit of the wanted window kind, matched on unit *and* count.
 *
 * The unit alone is not enough: a five-hour session and a one-hour burst
 * share unit 3, and only the count tells them apart. When the platform omits
 * the count the unit decides; when neither identifies the window the limit
 * that resets soonest wins — a session window always resets before the
 * weekly one.
 *
 * @param {any[]} limits
 * @param {'session' | 'weekly'} kind
 * @returns {any | null}
 */
function pickZhipuWindow(limits, kind) {
  const candidates = limits.filter(
    (item) => item?.type === 'TOKENS_LIMIT' || item?.type === 'CREDIT_LIMIT',
  );
  const exact = candidates.find((item) => zhipuWindowKind(item) === kind);
  if (exact) return exact;
  const withReset = candidates
    .filter((item) => zhipuResetInMs(item?.nextResetTime) !== undefined)
    .sort(
      (left, right) =>
        zhipuResetInMs(left.nextResetTime) - zhipuResetInMs(right.nextResetTime),
    );
  return withReset[0] ?? null;
}

/**
 * Remaining percent for one window.
 *
 * `remaining` against `usage` is the unambiguous pair: what is left over the
 * window's total. `percentage` is the used share — two independent clients of
 * this endpoint read it that way and derive the remainder as `100 - percentage`
 * — so it is the fallback, and `currentValue` against `usage` the last one.
 *
 * @param {any} limit
 * @returns {number | undefined}
 */
function zhipuRemainingPercent(limit) {
  const total = zhipuNumber(limit?.usage);
  const left = zhipuNumber(limit?.remaining);
  if (total !== undefined && total > 0 && left !== undefined) {
    return Math.max(0, Math.min(100, (left / total) * 100));
  }
  const percentage = zhipuNumber(limit?.percentage);
  if (percentage !== undefined) return Math.max(0, Math.min(100, 100 - percentage));
  const used = zhipuNumber(limit?.currentValue);
  if (total !== undefined && total > 0 && used !== undefined) {
    return Math.max(0, Math.min(100, 100 - (used / total) * 100));
  }
  return undefined;
}

/**
 * Milliseconds until a limit's `nextResetTime`, which arrives as epoch
 * milliseconds, epoch seconds, or a date string depending on the station.
 *
 * @param {unknown} value
 * @returns {number | undefined}
 */
function zhipuResetInMs(value) {
  let ms;
  if (typeof value === 'number') {
    ms = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value);
    ms = Number.isFinite(numeric) ? numeric : Date.parse(value);
  } else {
    return undefined;
  }
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  // A value this small cannot be milliseconds in this century: it is seconds.
  if (ms < 1e12) ms *= 1000;
  return Math.max(0, ms - Date.now());
}

/**
 * Zhipu coding plan: the five-hour session window, with the week alongside.
 *
 * The monitor endpoint answers for keys on a plan; a key outside one reports
 * `unavailable` rather than a percentage it cannot honestly compute.
 *
 * @param {object} ctx
 * @param {object} options
 * @returns {Promise<QuotaResult>}
 */
export async function zhipuCodingPlan(ctx, options) {
  const label = options.label ?? 'Zhipu';
  return queryZhipu(ctx, options, async (station, key) => {
    const body = await zhipuFetch(`${station.host}${options.path}`, key);
    const limits = zhipuLimits(body);
    if (limits.length === 0) {
      throw new Error('接口未返回套餐额度（该 key 可能不在 GLM 编码套餐内）');
    }
    // The session window (five hours) leads; the week rides along as context.
    const primary = pickZhipuWindow(limits, 'session') ?? pickZhipuWindow(limits, 'weekly');
    if (!primary) throw new Error('接口未返回套餐额度');
    const remaining = zhipuRemainingPercent(primary);
    if (remaining === undefined) throw new Error('接口未返回剩余百分比');
    const detail = [];
    const weekly = pickZhipuWindow(limits, 'weekly');
    if (weekly && weekly !== primary) {
      const weeklyRemaining = zhipuRemainingPercent(weekly);
      if (weeklyRemaining !== undefined) {
        detail.push(`本周剩余 ${Math.max(0, Math.round(weeklyRemaining * 10) / 10)}%`);
      }
    }
    const period = zhipuWindowPeriod(primary);
    return {
      kind: 'percent',
      provider: options.provider,
      label,
      remaining: Math.max(0, Math.round(remaining * 10) / 10),
      period,
      resetsInMs: zhipuResetInMs(primary.nextResetTime),
      detail: detail.join(' · ') || undefined,
    };
  });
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
    // This adapter reads the Host's account service instead of a key, so the
    // catalog detects it by the service being composed, not by a credential.
    serviceRef: 'deepseekAccount',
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
  'zhipu-balance': {
    label: 'Zhipu',
    kind: 'balance',
    stations: ZHIPU_STATIONS,
    path: '/api/biz/account/query-customer-account-report',
    tokenPath: '/api/biz/tokenAccounts/list/my',
    query: zhipuBalance,
  },
  'zhipu-coding-plan': {
    label: 'Zhipu 编码套餐',
    kind: 'percent',
    stations: ZHIPU_STATIONS,
    path: '/api/monitor/usage/quota/limit',
    query: zhipuCodingPlan,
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