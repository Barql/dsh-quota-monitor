# 额度监控

> [![License: MIT](https://img.shields.io/badge/license-MIT-2ea043)](LICENSE)
> ![Providers](https://img.shields.io/badge/providers-9-0969da)
> ![DSH plugin](https://img.shields.io/badge/DSH-plugin-blueviolet)
> [English](README.md) · **简体中文**

在模型选择器旁显示各模型提供商的账户额度——套餐额度显示百分比、钱包余额显示
金额——并让模型也能查询同一组数字。

<p align="center">
  <img src="docs/preview.png" alt="额度面板：MiMo 余额在最上，MiniMax 5 小时窗口 22%，DeepSeek 空钱包" width="460" />
</p>

## 功能亮点

- **胶囊**——输入框工具栏里一个数字，按余量着色：高于 50% 绿色，到 20% 琥珀
  色，再低红色。空钱包是红色：0 不是健康的余额。
- **当前模型优先**——胶囊领跑的是当前会话所用模型的对应厂商，标题数字正好是
  约束当前工作的那个。
- **配置页**——逐个取消勾选即可隐藏厂商；或交给**自动识别**，只展示本机真正
  持有 key 的厂商，后补的 key 自己出现，无需重启。
- **9 个适配器**——MiniMax（国内/国际）、小米 MiMo、DeepSeek（账号或 API
  key）、OpenRouter、Moonshot、智谱（国内 + z.ai）。
- **`quota` 工具**——你问"还剩多少额度"，模型答的就是面板上那组数字。
- **key 永不离开 Harness 凭据库**——浏览器只收到聚合数字。

## 安装

```bash
git clone https://gitee.com/barql/dsh-quota-monitor.git
# 或：git clone https://github.com/Barql/dsh-quota-monitor.git
```

在 DSH 中：**Plugins → Add plugin** → 选择克隆下来的目录。在会话里让 agent
安装该 bundle 也是同样的效果。

## 使用

| 位置 | 内容 |
| --- | --- |
| 输入框工具栏 | 胶囊：当前模型对应厂商的标题数字，按余量着色 |
| 点击胶囊 | 面板：每个可见厂商的数字、时间窗口、手动刷新 |
| 面板 → **配置** | 配置页：逐厂商勾选、自动识别开关 |
| 模型工具 | `quota`——你问余额或额度时模型会调用它 |

```json
{ "provider": "minimax-coding-plan", "refresh": false }
```

`provider` 把回答收窄到某个适配器 id（省略则返回全部）；`refresh` 跳过缓存。

## 支持的厂商

| 适配器 id | 厂商 | 数据 | 凭据引用 |
| --- | --- | --- | --- |
| `minimax-coding-plan` | MiniMax（国内） | 编码套餐额度，滚动 5 小时 + 周窗口 | `MINIMAX_CN_API_KEY` |
| `minimax-coding-plan-global` | MiniMax（国际） | 同上，国际端点 | `MINIMAX_API_KEY` |
| `xiaomi-balance` | 小米 MiMo | 按量计费余额；`tp-` key 读套餐积分 | `XIAOMI_API_KEY` |
| `deepseek-account` | DeepSeek | 已登录 Platform 账号的充值 + 赠金钱包 | 无——读 Harness 账号服务 |
| `deepseek-balance` | DeepSeek | 按量计费账户余额 | `DEEPSEEK_API_KEY` |
| `openrouter-balance` | OpenRouter | 额度余额 | `OPENROUTER_API_KEY` |
| `moonshot-balance` | Moonshot / Kimi | 账户余额 | `MOONSHOTAI_API_KEY` |
| `zhipu-balance` | 智谱 / BigModel（国内 + z.ai） | 钱包余额 + token 资源包 | `ZHIPU_API_KEY`、`BIGMODEL_API_KEY` 或 `ZAI_API_KEY` |
| `zhipu-coding-plan` | 智谱 / BigModel（国内 + z.ai） | 编码套餐 5 小时 + 周窗口 | 同 `zhipu-balance` |

凭据缺失的厂商标记为**无法查询**，而不是拖垮整个快照，所以配置一半的部署
照样渲染得出它读得到的那几家。

<details>
<summary><b>小米 MiMo——一把 key 只到一个端点（按前缀区分）</b></summary>

MiMo 官方发布两个额度端点，一把 key 只能访问它自己的那个：`sk-` key 在
`api.xiaomimimo.com` 上回答按量计费余额，`tp-` 套餐 key 在
`token-plan-cn.xiaomimimo.com` 上回答套餐积分。适配器读 key 前缀选端点，
所以拿 `sk-` key 查套餐会得到 `unavailable`，而不是一个无法如实计算的数字。

</details>

<details>
<summary><b>DeepSeek——登录与 API key 是两个适配器</b></summary>

Platform 登录不存 API key：授权凭证在 Harness 账号服务里，
`deepseek-account` 经该服务读钱包；持有 `DEEPSEEK_API_KEY` 的部署改用
`deepseek-balance`。

</details>

<details>
<summary><b>智谱——读平台自己的网关（无公开文档）</b></summary>

智谱主文档没有发布余额 API，所以两个适配器读的都是控制台自己用的业务网关
（钱走 `/api/biz/...`，套餐窗口走 `/api/monitor/...`）。国内站
（`open.bigmodel.cn`）与国际站（`api.z.ai`）路径相同，差别在主机、币种、
各自接受哪把 key。

**信封优先于状态行。** 网关拒绝 key 时也回 HTTP 200 ——
`{"code":401,"msg":"令牌已过期或验证不正确","success":false}` ——
所以适配器检查信封，把 `401`/`403`/`1000` 视为凭据问题，而不相信两站措辞
不同的文案。`500` 是相反情况：key 有效但没有套餐，面板照实说。

**站点遍历。** 国内优先，其次 z.ai；每站尝试它持有的每把凭据（国内
`ZHIPU_API_KEY`/`BIGMODEL_API_KEY`，z.ai `ZAI_API_KEY`/`ZHIPU_API_KEY`）。
`Bearer` 被拒后先用裸 key 重试一次，因为两种形式都在流通。被拒的 key、空
钱包、缺失的凭据都只是继续往下走；所有站点都答不上时，拼接的原因会说清哪个
站要哪把 key——并做过密钥形状脱敏，回显凭据的网关也漏不进面板。

**数字。** `zhipu-balance` 先读现金报表，再读 token 资源包（资源包列表失败
绝不会盖过已拿到的余额）。`zhipu-coding-plan` 读会话窗口、周窗口并列：平台
用「单位 × 数量」拼窗口（单位 `3` 数小时、单位 `6` 数周，所以 5 小时会话是
`3 × 5`、周窗口是 `6 × 1`），两部分一起匹配，因为一小时冲刺和会话共用单位
`3`。剩余百分比取 `remaining` ÷ `usage`——不会被读错的那一对；网关的
`percentage` 是**已用**占比，只是次选。不在套餐内的 key 报告
`unavailable` 并附原因，而不是硬算一个算不出的百分比。

</details>

## 选择展示哪些厂商

- **自动识别**（默认）——只展示本机答得上来的厂商；已配置的取消勾选即隐藏。
- **手动**——逐个勾选；空选 = 全部。

选择按 profile 存放在 profile 目录的 `dsh-quota-monitor.json`，从不改写插件
配置。

## 配置

```yaml
- id: dsh-quota-monitor
  name: '@local/dsh-quota-monitor'
  config:
    providers: []
    refreshSeconds: 60
```

| 键 | 含义 |
| --- | --- |
| `providers` | 插件最多可展示的适配器 id 白名单，按显示顺序；`[]` = 插件自带的全部 |
| `refreshSeconds` | 浏览器刷新间隔；每次厂商请求上限 15 秒 |

实际展示 = 该白名单 **∩** 配置页中的用户选择——默认自动识别下，就是本机持有
凭据的那批厂商。

## 开发

```bash
node test/catalog.test.mjs          # 目录、自动识别、选择规则、状态文件
node test/zhipu-adapters.test.mjs   # 智谱网关行为（mock 端点）
node test/client-priority.test.mjs  # 面板排序与本地化厂商名
```

Node ≥ 20，零依赖。

## 数据处理

凭据留在 Harness 凭据库：Host 经凭据服务读取，发给浏览器的只有聚合数字——
没有 key、没有 cookie、没有指向密钥的请求路径。每个厂商只在自己的官方端点上
查询。停用插件会移除胶囊、工具和 HTTP 路由；profile 里没有其他东西会改变。

## 许可证

[MIT](LICENSE) © 2026 barql
