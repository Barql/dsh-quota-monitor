// Verification harness for the Zhipu adapters. The gateway is mocked; the
// adapter code under test is the repository's own lib/providers.js.
//
//   node test/zhipu-adapters.test.mjs
import { runAdapter } from '../lib/providers.js';

const REFS = new Map();
const ctx = {
  get(name) {
    if (name === 'credentials') {
      return { resolve: async (ref) => (REFS.has(ref) ? { value: REFS.get(ref) } : undefined) };
    }
    throw new Error(`service not found: ${name}`);
  },
};

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

let calls = [];
let handler = () => json({ code: 401, msg: '令牌已过期或验证不正确', success: false });
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), auth: opts.headers?.Authorization ?? '' });
  return handler(String(url), opts.headers?.Authorization ?? '');
};

const CN = 'https://open.bigmodel.cn';
const AUTH_CN = { code: 401, msg: '令牌已过期或验证不正确', success: false };
const AUTH_EN = { code: 401, msg: 'token expired or incorrect', success: false };

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  => ${JSON.stringify(actual)}${ok ? '' : ` (期望 ${JSON.stringify(expected)})`}`);
}

REFS.set('ZHIPU_API_KEY', 'cn-key');

// --- 1. the station walk ------------------------------------------------------
console.log('\n=== 1. 站点遍历 ===');
REFS.set('ZAI_API_KEY', 'en-key');
calls = [];
handler = (url, auth) => {
  if (url.includes('open.bigmodel.cn')) return json(AUTH_CN);
  if (url.includes('api.z.ai') && url.includes('query-customer-account-report')) {
    if (auth === 'Bearer en-key' || auth === 'en-key') {
      return json({
        code: 200,
        success: true,
        data: {
          availableBalance: '12.340000',
          rechargeAmount: '100.000000',
          totalSpendAmount: '87.660000',
          giveAmount: '0',
          frozenBalance: '0',
        },
      });
    }
    return json(AUTH_EN);
  }
  if (url.includes('api.z.ai') && url.includes('tokenAccounts')) {
    return json({
      code: 200,
      success: true,
      rows: [{ resourcePackageName: 'GLM 资源包', tokenBalance: '800', tokensMagnitude: '10000', status: 'EFFECTIVE' }],
    });
  }
  return json({ code: 404, msg: '404 NOT_FOUND', success: false });
};
let r = await runAdapter(ctx, 'zhipu-balance');
check('中国站拒绝后由 z.ai 命中', r.kind, 'balance');
check('余额取自命中站点', r.amount, 12.34);
check('国际站用美元符号', r.currency, '$');
check('provider 由注册表盖章', r.provider, 'zhipu-balance');
check('资源包进入 detail', (r.detail ?? '').includes('GLM 资源包 剩 800万'), true);

// --- 2. remaining percentage --------------------------------------------------
console.log('\n=== 2. 剩余百分比口径 ===');
const sessionLimit = (extra = {}) => ({
  type: 'TOKENS_LIMIT', unit: 3, number: 5, usage: 1000, currentValue: 600,
  remaining: 400, percentage: 60, nextResetTime: Date.now() + 3600_000, ...extra,
});
handler = (url) => {
  if (url.includes('/api/monitor/usage/quota/limit')) {
    return json({ code: 200, success: true, data: { limits: [sessionLimit()] } });
  }
  return json(AUTH_CN);
};
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('remaining/usage 优先 (400/1000)', r.remaining, 40);
check('period 为会话窗口', r.period, '本 5 小时窗口');

handler = (url) => {
  if (url.includes('/api/monitor/usage/quota/limit')) {
    return json({ code: 200, success: true, data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 60 }] } });
  }
  return json(AUTH_CN);
};
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('只有 percentage=60(已用) -> 剩余 40', r.remaining, 40);

handler = (url) => {
  if (url.includes('/api/monitor/usage/quota/limit')) {
    return json({ code: 200, success: true, data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, usage: 1000, currentValue: 250 }] } });
  }
  return json(AUTH_CN);
};
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('只有 currentValue/usage -> 剩余 75', r.remaining, 75);

// --- 3. window identification -------------------------------------------------
console.log('\n=== 3. 窗口识别（unit + number）===');
handler = (url) => {
  if (url.includes('/api/monitor/usage/quota/limit')) {
    return json({
      code: 200, success: true,
      data: {
        limits: [
          { type: 'TOKENS_LIMIT', unit: 3, number: 1, usage: 100, remaining: 90, percentage: 10, nextResetTime: Date.now() + 600_000 },
          { type: 'TOKENS_LIMIT', unit: 3, number: 5, usage: 1000, remaining: 400, percentage: 60, nextResetTime: Date.now() + 3600_000 },
          { type: 'TOKENS_LIMIT', unit: 6, number: 1, usage: 10000, remaining: 8000, percentage: 20, nextResetTime: Date.now() + 86400_000 },
        ],
      },
    });
  }
  return json(AUTH_CN);
};
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('选中 unit=3&number=5 的会话窗口', r.remaining, 40);
check('会话窗口文案', r.period, '本 5 小时窗口');
check('周窗口进 detail', r.detail, '本周剩余 80%');

// The count matters: a one-hour burst (unit 3, number 1) must not be taken
// for the five-hour session. With no five-hour window, the window that resets
// soonest leads and says so.
handler = (url) => {
  if (url.includes('/api/monitor/usage/quota/limit')) {
    return json({
      code: 200, success: true,
      data: { limits: [
        { type: 'TOKENS_LIMIT', unit: 3, number: 1, usage: 100, remaining: 90, percentage: 10, nextResetTime: Date.now() + 600_000 },
        { type: 'TOKENS_LIMIT', unit: 6, number: 1, usage: 10000, remaining: 8000, percentage: 20, nextResetTime: Date.now() + 86400_000 },
      ] },
    });
  }
  return json(AUTH_CN);
};
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('一小时窗口不会被当成 5 小时会话', r.period, '本 1 小时窗口');
check('一小时窗口剩余 90', r.remaining, 90);
check('周窗口仍在 detail 里', r.detail, '本周剩余 80%');

// --- 4. secret redaction -----------------------------------------------------
console.log('\n=== 4. 原因里的密钥脱敏 ===');
handler = () => json({ code: 401, msg: 'invalid api key: sk-abcdef0123456789abcdef', success: false });
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('reason 不含原始 key', /sk-abcdef0123456789abcdef/.test(r.reason ?? ''), false);
check('reason 含脱敏标记', (r.reason ?? '').includes('***'), true);

// --- 5. auth vs ordinary request errors ---------------------------------------
console.log('\n=== 5. 鉴权判定不再误伤普通请求错误 ===');
// One key only, so the call counts are exact: China and z.ai each hold it.
REFS.clear();
REFS.set('ZHIPU_API_KEY', 'cn-key');
calls = [];
handler = () => json({ code: 400, msg: 'invalid parameter', success: false });
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('非鉴权错误不做裸 key 重试（两站各一次）', calls.length, 2);

calls = [];
handler = () => json(AUTH_CN);
r = await runAdapter(ctx, 'zhipu-coding-plan');
const authCalls = calls.filter((c) => c.url.includes('quota/limit'));
check('鉴权拒绝会用裸 key 重试（两站各两次）', authCalls.length, 4);
check('中国站第一次是 Bearer', authCalls[0]?.auth, 'Bearer cn-key');
check('中国站第二次是裸 key', authCalls[1]?.auth, 'cn-key');

// --- 6. no plan, no credential ------------------------------------------------
console.log('\n=== 6. 不在套餐内 / 无凭据 ===');
handler = () => json({ code: 500, msg: 'no subscription', success: false });
r = await runAdapter(ctx, 'zhipu-coding-plan');
check('500 被说成“不在套餐内”', (r.reason ?? '').includes('不在套餐内'), true);

REFS.clear();
calls = [];
handler = () => json(AUTH_CN);
r = await runAdapter(ctx, 'zhipu-balance');
check('无凭据时报不可查询', r.kind, 'unavailable');
check('无凭据时说明缺哪个 ref', (r.reason ?? '').includes('ZHIPU_API_KEY'), true);

console.log(`\n失败项: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
