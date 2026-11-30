# Quota monitor

> [![License: MIT](https://img.shields.io/badge/license-MIT-2ea043)](LICENSE)
> ![Providers](https://img.shields.io/badge/providers-9-0969da)
> ![DSH plugin](https://img.shields.io/badge/DSH-plugin-blueviolet)
> **English** · [简体中文](README.zh.md)

Shows each model provider's account allowance beside the model selector — a
plan quota as a percentage, a wallet as an amount — and lets the model query
the same numbers.

<p align="center">
  <img src="docs/preview.png" alt="The quota panel: MiMo balance first, MiniMax 5-hour window at 22%, DeepSeek empty wallet" width="460" />
</p>

## Highlights

- **胶囊 / Pill** — one number in the composer dock, coloured by headroom:
  green above 50%, amber to 20%, red below. An empty wallet reads red, not
  green: zero is not a healthy balance.
- **当前模型优先** — the pill leads with the provider of the model the session
  is using, so the headline number is the one that bounds the current work.
- **配置页 / Settings** — untick any provider to hide it, or let **自动识别**
  (auto-detect) show only the providers this machine actually holds a key for.
  A key added later appears on its own, without a restart.
- **9 adapters** — MiniMax (CN/global), Xiaomi MiMo, DeepSeek (account or API
  key), OpenRouter, Moonshot, Zhipu (China + z.ai).
- **`quota` tool** — the model answers "how much balance is left?" with the
  same numbers the panel shows.
- **Keys never leave the Harness credential store** — the browser receives
  only aggregate numbers.

## Install

```bash
git clone https://gitee.com/barql/dsh-quota-monitor.git
# or: git clone https://github.com/Barql/dsh-quota-monitor.git
```

In DSH: **Plugins → Add plugin** → select the cloned directory. In a session,
asking your agent to install the bundle works the same way.

## Usage

| Where | What |
| --- | --- |
| 输入框工具栏 (composer dock) | The pill: current model's provider headline, tinted by headroom |
| 点击胶囊 | The panel: every visible provider, its number, its window, manual refresh |
| 面板 → **配置** | The configuration page: per-provider ticks, auto-detect switch |
| 模型工具 | `quota` — the model calls it when you ask about balance or allowance |

```json
{ "provider": "minimax-coding-plan", "refresh": false }
```

`provider` narrows the answer to one adapter id (omit for all); `refresh`
skips the cache.

## Supported providers

| Adapter id | Provider | Data | Credential reference |
| --- | --- | --- | --- |
| `minimax-coding-plan` | MiniMax (China) | Coding-plan allowance, rolling 5-hour + weekly windows | `MINIMAX_CN_API_KEY` |
| `minimax-coding-plan-global` | MiniMax (global) | Same, on the international endpoint | `MINIMAX_API_KEY` |
| `xiaomi-balance` | Xiaomi MiMo | Pay-as-you-go balance; plan credits with a `tp-` key | `XIAOMI_API_KEY` |
| `deepseek-account` | DeepSeek | Recharge + bonus wallets of the signed-in Platform account | none — reads the Harness account service |
| `deepseek-balance` | DeepSeek | Pay-as-you-go account balance | `DEEPSEEK_API_KEY` |
| `openrouter-balance` | OpenRouter | Credit balance | `OPENROUTER_API_KEY` |
| `moonshot-balance` | Moonshot / Kimi | Account balance | `MOONSHOTAI_API_KEY` |
| `zhipu-balance` | Zhipu / BigModel (CN + z.ai) | Wallet balance + token resource packages | `ZHIPU_API_KEY`, `BIGMODEL_API_KEY` or `ZAI_API_KEY` |
| `zhipu-coding-plan` | Zhipu / BigModel (CN + z.ai) | Coding-plan 5-hour + weekly windows | same as `zhipu-balance` |

A missing credential marks that provider **unavailable** instead of failing
the whole snapshot, so a half-configured deployment still renders what it can
read.

<details>
<summary><b>小米 MiMo — one key, one endpoint (by prefix)</b></summary>

MiMo publishes two quota endpoints and a key only reaches its own: an `sk-`
key answers the pay-as-you-go balance on `api.xiaomimimo.com`, a `tp-`
token-plan key answers plan credits on `token-plan-cn.xiaomimimo.com`. The
adapter reads the key prefix and picks the endpoint, so asking for a plan
with an `sk-` key reports `unavailable` rather than a number it cannot
honestly compute.

</details>

<details>
<summary><b>DeepSeek — sign-in and API key are different adapters</b></summary>

A Platform sign-in stores no API key: the grant lives in the Harness account
service, and `deepseek-account` reads the wallets through it. A deployment
holding `DEEPSEEK_API_KEY` uses `deepseek-balance` instead.

</details>

<details>
<summary><b>Zhipu — reads the platform's own gateway (undocumented)</b></summary>

Zhipu publishes no balance API in its main documentation, so both adapters
read the business gateway the console itself uses (`/api/biz/...` for money,
`/api/monitor/...` for plan windows). The China station
(`open.bigmodel.cn`) and the international station (`api.z.ai`) expose the
same paths; they differ in host, currency, and which key they accept.

**Envelope over status line.** The gateway answers HTTP 200 even when it
refuses a key —
`{"code":401,"msg":"令牌已过期或验证不正确","success":false}` — so the adapter
checks the envelope and treats `401`/`403`/`1000` as a credential problem
without trusting either station's wording. `500` is the opposite case: a valid
key with no plan, which the panel reports as such.

**Station walk.** China first, then z.ai; every configured credential is tried
at each station (`ZHIPU_API_KEY`/`BIGMODEL_API_KEY` for China,
`ZAI_API_KEY`/`ZHIPU_API_KEY` for z.ai). A `Bearer` rejection is retried with
the raw key before giving up, because both forms are in circulation. Refused
keys, empty wallets and missing credentials just move the walk on; when no
station answers, the joined reasons say which station wanted which key —
scrubbed of anything shaped like a key, so an echoing gateway cannot leak the
credential into the panel.

**Numbers.** `zhipu-balance` reads the cash report first, then token resource
packages (a package-list failure never hides a balance already found).
`zhipu-coding-plan` reads the session window with the week alongside it: the
platform spells a window as unit × count (unit `3` = hours, unit `6` = weeks,
so the 5-hour session is `3 × 5` and the week is `6 × 1`), and both parts are
matched because a one-hour burst shares unit `3` with the session. The
remaining share comes from `remaining` ÷ `usage` — the pair that cannot be
misread; the gateway's `percentage` is the *used* share and only a fallback.
A key outside a plan reports `unavailable` with the reason instead of a
percentage it cannot compute.

</details>

## Choosing which providers to show

- **自动识别 / Auto-detect** (default) — show exactly the providers this
  machine can answer for. Untick one to hide it even though it is configured.
- **Manual** — tick the providers to show; an empty selection means all.

The choice is per profile, stored in `dsh-quota-monitor.json` inside the
profile directory; it never rewrites the plugin's configuration.

## Configuration

```yaml
- id: dsh-quota-monitor
  name: '@local/dsh-quota-monitor'
  config:
    providers: []
    refreshSeconds: 60
```

| Key | Meaning |
| --- | --- |
| `providers` | Allowlist of adapter ids the plugin may show, in display order; `[]` = every shipped adapter |
| `refreshSeconds` | Browser refresh interval; each provider request is bounded to 15 s |

What actually shows is this allowlist **∩** the user's configuration-page
choice — in the default auto-detect mode, the providers this machine holds a
credential for.

## Development

```bash
node test/catalog.test.mjs          # catalog, auto-detect, selection rules, state file
node test/zhipu-adapters.test.mjs   # Zhipu gateway behaviour against a mocked endpoint
node test/client-priority.test.mjs  # panel ordering and localized provider names
```

Any Node ≥ 20; no dependencies.

## Data handling

Credentials stay in the Harness credential store: the Host reads them through
the credential service and sends the browser only aggregate numbers — no key,
no cookie, no request path naming a secret. Each provider is queried only on
its own official endpoint. Disabling the plugin removes the pill, the tool and
the HTTP route; nothing else in the profile changes.

## License

[MIT](LICENSE) © 2026 barql
