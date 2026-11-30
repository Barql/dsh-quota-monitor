// Covers the provider catalog, the automatic detection, the selection rules
// behind the configuration page, and the state file.
//
//   node test/catalog.test.mjs
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { adapterCatalog, credentialRefsOf, detectAdapters, selectAdapters } from '../lib/catalog.js';
import { ADAPTERS } from '../lib/providers.js';
import { DEFAULT_STATE, readState, statePath, writeState } from '../lib/state.js';

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  => ${JSON.stringify(actual)}${ok ? '' : ` (期望 ${JSON.stringify(expected)})`}`);
}

// --- catalog -----------------------------------------------------------------
console.log('\n=== 1. 目录 ===');
const catalog = adapterCatalog();
check('目录覆盖注册表里的全部适配器', catalog.length, Object.keys(ADAPTERS).length);
check('每个条目都有 id/label/kind', catalog.every((e) => e.id && e.label && e.kind), true);
check('MiniMax 在列表里', catalog.some((e) => e.id === 'minimax-coding-plan'), true);
check('智谱两个适配器都在', catalog.filter((e) => e.id.startsWith('zhipu')).length, 2);
check('单 key 适配器的凭据引用', credentialRefsOf(ADAPTERS['minimax-coding-plan']), ['MINIMAX_CN_API_KEY']);
check('智谱适配器的凭据引用（两个站点合并）', credentialRefsOf(ADAPTERS['zhipu-balance']), ['ZHIPU_API_KEY', 'BIGMODEL_API_KEY', 'ZAI_API_KEY']);
check('DeepSeek 账户适配器读的是服务', ADAPTERS['deepseek-account'].serviceRef, 'deepseekAccount');

// --- detection ---------------------------------------------------------------
console.log('\n=== 2. 自动识别 ===');
const fakeCtx = {
  get(name) {
    if (name === 'credentials') {
      return {
        resolve: async (ref) => (ref === 'XIAOMI_API_KEY' ? { value: 'sk-x' } : undefined),
      };
    }
    if (name === 'deepseekAccount') return {};
    throw new Error(`no service ${name}`);
  },
};
const detected = await detectAdapters(fakeCtx);
check('识别出小米', detected.has('xiaomi-balance'), true);
check('识别出 DeepSeek 账户', detected.has('deepseek-account'), true);
check('没有凭据的 MiniMax 不被识别', detected.has('minimax-coding-plan'), false);
check('没有凭据的智谱不被识别', detected.has('zhipu-balance'), false);

// --- selection ---------------------------------------------------------------
console.log('\n=== 3. 选择规则 ===');
const ids = (entries) => entries.map((e) => e.id);
check('自动模式只显示已识别的', ids(selectAdapters({ catalog, state: DEFAULT_STATE, detected })), ['xiaomi-balance', 'deepseek-account']);
check(
  '自动模式下可以手动隐藏某个厂商',
  ids(selectAdapters({ catalog, state: { autoDetect: true, enabled: [], hidden: ['xiaomi-balance'] }, detected })),
  ['deepseek-account'],
);
check(
  '手动模式按勾选显示',
  ids(selectAdapters({ catalog, state: { autoDetect: false, enabled: ['minimax-coding-plan', 'moonshot-balance'], hidden: [] }, detected })),
  ['minimax-coding-plan', 'moonshot-balance'],
);
check(
  '手动模式空选 = 显示全部可选',
  ids(selectAdapters({ catalog, state: { autoDetect: false, enabled: [], hidden: [] }, detected })).length,
  catalog.length,
);
check(
  '部署白名单收窄可选范围',
  ids(selectAdapters({ catalog, allowed: ['minimax-coding-plan'], state: { autoDetect: false, enabled: [], hidden: [] }, detected })),
  ['minimax-coding-plan'],
);

// --- state -------------------------------------------------------------------
console.log('\n=== 4. 状态文件 ===');
const dir = mkdtempSync(join(tmpdir(), 'dsh-quota-'));
const file = join(dir, 'state.json');
check('文件不存在时用默认值', readState(file), DEFAULT_STATE);
const written = writeState(file, { autoDetect: false, enabled: ['a'], hidden: ['b'] });
check('写入后读回一致', readState(file), written);
check('写入后确实落盘', readFileSync(file, 'utf8').includes('"autoDetect": false'), true);
check('路径按 profile 分目录', statePath({ DSH_HOME: 'C:\\x', DSH_PROFILE: 'desktop' }).file.includes('profiles\\desktop'), true);
check('从 user-agent 后缀读出 profile', statePath({ DSH_HOME: 'C:\\x', DSH_USER_AGENT_SUFFIX: 'dsh-profile/desktop' }).file.includes('profiles\\desktop'), true);
check('两者都没有时回落到 default', statePath({ DSH_HOME: 'C:\\x' }).file.includes('profiles\\default'), true);
rmSync(dir, { recursive: true, force: true });

console.log(`\n失败项: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
