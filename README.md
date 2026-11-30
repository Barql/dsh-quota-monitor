# Quota monitor

> English · [简体中文](README.zh.md)

Shows the account allowance of the configured model providers next to the model
selector, and lets the model query the same numbers.

## What it shows

A compact pill appears in the composer dock, beside the model selector. The
pill carries the first configured provider's remaining amount — a percentage for
a plan quota, an amount for a monetary balance. Clicking it opens a panel with
every configured provider, its number, the window that number covers, and a
manual refresh.

The pill colours itself by headroom: green above 50%, amber at 50% or below,
red at 20% or below. A provider that cannot be queried shows a neutral dot and
its reason in the panel. An empty wallet is red: it is a zero, not a healthy
balance.

The pill leads with the provider of the model the session is using, so the
number on it is the one that bounds the current work. When that provider's row
carries no number — no plan, no key — the next row of the same family takes
the lead instead of leaving the pill empty. The provider names in the panel
come from the client's own dictionary, so a Chinese UI reads 智谱 rather than
the adapter's English label.

## Supported providers

| Adapter id | Provider | Data | Credential reference |
| --- | --- | --- | --- |
| `minimax-coding-plan` | MiniMax (China) | Coding-plan allowance for the rolling five-hour and weekly windows | `MINIMAX_CN_API_KEY` |
| `minimax-coding-plan-global` | MiniMax (global) | Same, on the international endpoint | `MINIMAX_API_KEY` |
| `xiaomi-balance` | Xiaomi MiMo | Pay-as-you-go balance, or token-plan credits with a plan key | `XIAOMI_API_KEY` |
| `deepseek-account` | DeepSeek | Recharge and bonus wallets of the signed-in Platform account | none — reads the Harness account service |
| `deepseek-balance` | DeepSeek | Pay-as-you-go account balance | `DEEPSEEK_API_KEY` |
| `openrouter-balance` | OpenRouter | Credit balance | `OPENROUTER_API_KEY` |
| `moonshot-balance` | Moonshot / Kimi | Account balance | `MOONSHOTAI_API_KEY` |
| `zhipu-balance` | Zhipu / BigModel (China + z.ai) | Pay-as-you-go wallet balance, plus token resource packages | `ZHIPU_API_KEY`, `BIGMODEL_API_KEY` or `ZAI_API_KEY` |
| `zhipu-coding-plan` | Zhipu / BigModel (China + z.ai) | Coding-plan allowance for the five-hour and weekly windows | same as `zhipu-balance` |

A provider whose credential is absent reports itself as unavailable rather than
failing the whole snapshot, so a partially configured deployment still renders
the providers it can read.

### Xiaomi MiMo routes on the key's own prefix

MiMo publishes two official quota endpoints, and a key reaches only its own:
an `sk-` key answers the pay-as-you-go balance on `api.xiaomimimo.com`, while a
`tp-` token-plan key answers the plan credits on
`token-plan-cn.xiaomimimo.com`. The adapter reads the key prefix and picks the
endpoint, so a plan query with an `sk-` key reports `unavailable` rather than a
number it cannot honestly compute.

### DeepSeek sign-ins and API keys are different adapters

A Platform sign-in stores no API key: the grant lives in the Harness account
service, and `deepseek-account` reads the wallets through that service. A
deployment holding `DEEPSEEK_API_KEY` instead uses `deepseek-balance`.

### Zhipu reads the platform's own gateway

Zhipu publishes no balance API in its main documentation, so both adapters
read the business gateway the console itself uses (`/api/biz/...` for money,
`/api/monitor/...` for plan windows). The China station (`open.bigmodel.cn`)
and the international station (`api.z.ai`) expose the same paths; they differ
in host, currency, and which key they accept.

The gateway answers HTTP 200 even when it refuses a key —
`{"code":401,"msg":"令牌已过期或验证不正确","success":false}` — so the adapter
checks the envelope rather than the status line, and treats a code of `401`,
`403` or `1000` as a credential problem instead of trusting either station's
wording, which differs by language. A code of `500` is the opposite case: the
key is valid but carries no plan, which the panel reports as such.

Each adapter walks the stations in order, China first, and at each station
tries every credential it holds — `ZHIPU_API_KEY` or `BIGMODEL_API_KEY` for
China, `ZAI_API_KEY` or `ZHIPU_API_KEY` for z.ai — so a plan key stored under
one name still answers while another key at the same station is also
configured. The first answer that carries a number wins; a refused key, an
empty wallet, an account without a plan, or a missing credential simply
moves the walk on. A `Bearer` rejection is retried with the raw key before a
key is given up on, because both forms are in circulation for these paths.
When no station carries a number, the reasons are joined so the panel can
say which station wanted which credential and what each one replied. Every
reason is scrubbed of anything shaped like a key before it is shown, so a
gateway that echoes the credential it rejected cannot leak it into the panel.

`zhipu-balance` reads the cash account report, then the token resource
packages; a package-list failure never hides a balance the report already
gave. The amount is the wallet balance — ¥ on the China station, $ on z.ai —
and token packages appear as context, because they are a separate allowance
that cannot be spent as cash.

`zhipu-coding-plan` reads the plan's session window and reports the week
alongside it. The platform spells a window as a unit plus a count — unit `3`
counts hours, unit `6` counts weeks — so the five-hour session is `3` hours
of `5` and the weekly window is `6` weeks of `1`; the adapter matches both
parts, because a one-hour burst shares unit `3` with the session window. The
label follows the window that was picked, so a burst never wears the
five-hour window's name.

The remaining share is taken from `remaining` against `usage` — what is left
over the window's total — because that pair cannot be misread. The gateway's
own `percentage` is the used share (independent clients of this endpoint read
it that way and derive the remainder as `100 - percentage`), so it is the
fallback, with `currentValue` against `usage` behind it. A key outside a plan
reports `unavailable` with the reason, rather than a percentage it cannot
compute.

## Choosing which providers to show

The panel's **配置 / Settings** button opens the configuration page: one row
per provider the plugin ships, each with the kind of number it reports and
whether a credential for it exists on this machine.

Two modes:

- **自动识别 / Auto-detect** (the default) — the panel shows exactly the
  providers this machine can answer for. A provider whose key is missing
  never appears; a key added later appears on its own, without a restart.
  Untick a provider to hide it even though it is configured.
- **Manual** — tick the providers to show. An empty selection means all of
  them.

The choice is per profile and stored beside the profile's other state, in
`dsh-quota-monitor.json` inside the profile directory. It does not rewrite the
plugin's configuration, so a deployment's `providers` allowlist stays what it
is: the list of providers the plugin may show at all.

Detection reads the credential service for a value, never the secret: a
provider counts as configured when one of its references resolves to
something. DeepSeek's account adapter reads a Host service instead of a key,
so it counts as configured when that service is composed.

## Configuration

The plugin reads its settings from `cordis.patch.yml`:

```yaml
- id: dsh-quota-monitor
  name: '@local/dsh-quota-monitor'
  config:
    providers: []
    refreshSeconds: 60
```

`providers` is the allowlist of adapter ids the plugin may show, in display
order; an empty list means every adapter the plugin ships is on offer.
`refreshSeconds` is the browser refresh interval. Each provider request is
bounded to 15 seconds.

What actually shows is the intersection of that allowlist and the user's
choice in the configuration page — which, in the default automatic mode, is
the set of providers this machine holds a credential for.

## The tool

The plugin registers a `quota` tool. The model calls it when the user asks
about their balance, allowance, or plan usage. It answers with the same
numbers the pill shows, one line per provider.

```json
{ "provider": "minimax-coding-plan", "refresh": false }
```

`provider` narrows the answer to one adapter id; omit it for all of them.
`refresh` skips the cache and queries again.

## Data handling

Credentials stay in the Harness credential store. The Host reads them through
the credential service and sends the browser only the aggregate numbers a
dashboard shows: no key, no cookie, and no request path that names a secret.
Each provider is queried only on its own official endpoint.

Turning the plugin off removes the pill, the tool, and the HTTP route; nothing
else in the profile changes.
