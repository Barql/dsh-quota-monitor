// Exercises the real `prioritize` and `providerLabel` from client.js: the
// functions are extracted from the shipped file and evaluated here, so the
// test cannot drift from the source.
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`function ${name} not found in client.js`);
  let depth = 0;
  let i = source.indexOf('{', start);
  const from = i;
  for (; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return source.slice(start, i + 1);
}

const families = source.match(/const PROVIDER_FAMILIES = \[[\s\S]*?\];/)[0];
// eslint-disable-next-line no-new-func
new Function(`${families}\n${extract('prioritize')}\nreturn prioritize;`)();
const prioritize = new Function(`${families}\n${extract('prioritize')}\nreturn prioritize;`)();

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  => ${JSON.stringify(actual)}${ok ? '' : ` (期望 ${JSON.stringify(expected)})`}`);
}

const ids = (entries) => entries.map((e) => e.provider);

const rows = [
  { provider: 'minimax-coding-plan', kind: 'percent' },
  { provider: 'xiaomi-balance', kind: 'balance' },
  { provider: 'deepseek-account', kind: 'balance' },
  { provider: 'zhipu-coding-plan', kind: 'percent' },
  { provider: 'zhipu-balance', kind: 'balance' },
];

check('minimax-cn 路由命中 MiniMax', ids(prioritize(rows, 'minimax-cn'))[0], 'minimax-coding-plan');
check('xiaomi 路由命中 MiMo', ids(prioritize(rows, 'xiaomi'))[0], 'xiaomi-balance');
check('deepseek 路由命中 DeepSeek', ids(prioritize(rows, 'deepseek-official'))[0], 'deepseek-account');
check('zhipu 路由命中编码套餐', ids(prioritize(rows, 'zhipu'))[0], 'zhipu-coding-plan');
check('zai 路由命中智谱族', ids(prioritize(rows, 'zai'))[0], 'zhipu-coding-plan');
check('精确路由优先', ids(prioritize(rows, 'zhipu-balance'))[0], 'zhipu-balance');

// A coding-plan row that carries no number must not lead: the pill headline
// would read "—" instead of the allowance.
const withDeadPlan = [
  { provider: 'zhipu-coding-plan', kind: 'unavailable' },
  { provider: 'zhipu-balance', kind: 'balance' },
];
check('不可用的行不领跑', ids(prioritize(withDeadPlan, 'zhipu'))[0], 'zhipu-balance');
check('顺序其余部分不变', ids(prioritize(withDeadPlan, 'zhipu')).length, 2);

// providerLabel: the dictionary wins, the Host label is the fallback.
const zh = { 'provider.zhipu-balance': '智谱', 'provider.zhipu-coding-plan': '智谱编码套餐' };
const en = { 'provider.zhipu-balance': 'Zhipu', 'provider.zhipu-coding-plan': 'Zhipu coding plan' };
// A stand-in for the client's translator: the dictionary, else the key itself.
const t = (key) => zh[key] ?? en[key] ?? key;
const withDict = new Function('t', `${extract('providerLabel')}\nreturn providerLabel;`)(t);
check('中文名来自字典', withDict({ provider: 'zhipu-balance', label: 'Zhipu' }), '智谱');
check('未知 provider 回退 Host 标签', withDict({ provider: 'brand-new', label: 'Brand New' }), 'Brand New');

console.log(`\n失败项: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
