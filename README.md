# Quota monitor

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
its reason in the panel.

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

## Configuration

The plugin reads its settings from `cordis.patch.yml`:

```yaml
- id: dsh-quota-monitor
  name: '@local/dsh-quota-monitor'
  config:
    providers:
      - minimax-coding-plan
      - xiaomi-balance
      - deepseek-account
    refreshSeconds: 60
```

`providers` lists the adapter ids to query, in display order. `refreshSeconds`
is the browser refresh interval. Each provider request is bounded to 15 seconds.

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
