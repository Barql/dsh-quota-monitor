# 额度监控

> **简体中文** · [English](README.md)

在模型选择器旁显示已配置模型提供商的账户额度，并让模型也能查询同一组数字。

## 显示内容

输入框工具栏（模型选择器旁）出现一个紧凑胶囊。胶囊上是第一个已配置厂商的
剩余额度——套餐额度显示百分比，资金余额显示金额。点开面板可以看到全部已配置
厂商、各自的数字、该数字覆盖的时间窗口，以及手动刷新按钮。

胶囊按余量着色：高于 50% 绿色，50% 及以下琥珀色，20% 及以下红色。查不到的
厂商显示中性灰点，原因写在面板里。**空钱包是红色**——那是 0，不是健康的余额。

胶囊优先显示**当前会话所用模型对应厂商**的额度，让最上面的数字正好是约束当前
工作的那个。如果该厂商这一行没有数字（没有套餐、没有 key），同族的下一行顶上，
胶囊不会空着。面板里的厂商名来自客户端自己的字典，所以中文界面显示「智谱」
而不是适配器的英文标签。

## 支持的厂商

| 适配器 id | 厂商 | 数据 | 凭据引用 |
| --- | --- | --- | --- |
| `minimax-coding-plan` | MiniMax（国内） | 编码套餐额度，滚动 5 小时窗口 + 周窗口 | `MINIMAX_CN_API_KEY` |
| `minimax-coding-plan-global` | MiniMax（国际） | 同上，国际端点 | `MINIMAX_API_KEY` |
| `xiaomi-balance` | 小米 MiMo | 按量计费余额；套餐 key 则读套餐积分 | `XIAOMI_API_KEY` |
| `deepseek-account` | DeepSeek | 已登录 Platform 账号的充值与赠金钱包 | 无——读 Harness 账号服务 |
| `deepseek-balance` | DeepSeek | 按量计费账户余额 | `DEEPSEEK_API_KEY` |
| `openrouter-balance` | OpenRouter | 额度余额 | `OPENROUTER_API_KEY` |
| `moonshot-balance` | Moonshot / Kimi | 账户余额 | `MOONSHOTAI_API_KEY` |
| `zhipu-balance` | 智谱 / BigModel（国内 + z.ai） | 按量计费钱包余额，外加 token 资源包 | `ZHIPU_API_KEY`、`BIGMODEL_API_KEY` 或 `ZAI_API_KEY` |
| `zhipu-coding-plan` | 智谱 / BigModel（国内 + z.ai） | 编码套餐的 5 小时与周窗口额度 | 同 `zhipu-balance` |

凭据缺失的厂商会把自己报告为「无法查询」，而不是拖垮整个快照，所以配置了一
半的部署照样能渲染出它读得到的那几家。

### 小米 MiMo 按 key 前缀路由

MiMo 官方发布两个额度端点，而一把 key 只能访问它自己的那个：`sk-` key 在
`api.xiaomimimo.com` 上回答按量计费余额，`tp-` 套餐 key 在
`token-plan-cn.xiaomimimo.com` 上回答套餐积分。适配器读 key 前缀来选端点，
所以拿 `sk-` key 查套餐会得到 `unavailable`，而不是一个它无法如实计算的数字。

### DeepSeek 登录与 API key 是两个不同的适配器

Platform 登录不存 API key：授权凭证在 Harness 账号服务里，`deepseek-account`
经该服务读钱包。持有 `DEEPSEEK_API_KEY` 的部署则改用 `deepseek-balance`。

### 智谱走平台自己的网关

智谱主文档没有发布余额 API，所以两个适配器读的都是控制台自己用的业务网关
（钱走 `/api/biz/...`，套餐窗口走 `/api/monitor/...`）。国内站
（`open.bigmodel.cn`）和国际站（`api.z.ai`）暴露相同的路径，差别在主机、
币种、以及各自接受哪把 key。

网关拒绝 key 时也回 HTTP 200 ——
`{"code":401,"msg":"令牌已过期或验证不正确","success":false}` ——
所以适配器检查的是信封而不是状态行，把 `401`、`403`、`1000` 视为凭据问题，
而不是相信两站措辞不同（中英文）的文案。`500` 则是相反情况：key 有效但没有
套餐，面板照实说。

适配器按顺序遍历站点（国内优先），每个站点尝试它持有的每把凭据 —— 国内站
`ZHIPU_API_KEY` 或 `BIGMODEL_API_KEY`，z.ai 站 `ZAI_API_KEY` 或
`ZHIPU_API_KEY` —— 所以同一个站配了两把 key 时，另一把也能作答。第一个带
数字的回答获胜；被拒的 key、空钱包、没有套餐的账号、缺失的凭据，都只是继续
往下走。`Bearer` 形式被拒后会用裸 key 重试一次，因为这两种形式都在这些路径
上流通。所有站点都没有数字时，原因会被拼接起来，面板就能说清哪个站点要哪把
凭据、各自回了什么。每个原因在展示前都会做密钥形状脱敏，网关即使回显它拒绝
的凭据也漏不进面板。

`zhipu-balance` 先读现金账户报表，再读 token 资源包；资源包列表失败绝不会
盖过已经拿到的余额。金额是钱包余额 —— 国内站是 ¥，z.ai 是 $ —— token 包
作为上下文展示，因为那是另一份额度，不能当现金花。

`zhipu-coding-plan` 读套餐的会话窗口，周窗口并列展示。平台用「单位 + 数量」
拼窗口：单位 `3` 数小时，单位 `6` 数周，所以 5 小时会话是 `3` 小时 × `5`，
周窗口是 `6` 周 × `1`；适配器两部分一起匹配，因为一小时冲刺窗口和会话窗口
共用单位 `3`。文案跟着实际选中的窗口走，冲刺窗口绝不会顶着 5 小时窗口的名字。

剩余百分比取 `remaining` 对 `usage`（窗口总量里还剩多少），因为这一对不会
被读错；网关自己的 `percentage` 是**已用**占比（该端点的多个独立客户端都这么
读，余量按 `100 - percentage` 推导），所以是次选，最后才是 `currentValue` 对
`usage`。不在套餐内的 key 报告 `unavailable` 并附原因，而不是硬算一个它算不
出的百分比。

## 选择展示哪些厂商

面板上的 **「配置」** 按钮打开配置页：插件自带的每个厂商一行，标明它报告的
数字类型，以及本机是否已配置它的凭据。

两种模式：

- **自动识别**（默认）——面板只展示本机答得上来的厂商。缺 key 的厂商根本不
  出现；后补的 key 会自己出现，无需重启。已配置的厂商取消勾选即隐藏。
- **手动**——逐个勾选要展示的厂商。空选 = 全部展示。

选择按 profile 存放，写在 profile 目录下的 `dsh-quota-monitor.json`，与插件
的其他状态为邻。它不会改写插件配置，所以部署的 `providers` 白名单保持原样：
那决定的是插件最多能展示哪些厂商。

检测只向凭据服务问「有没有值」，绝不读密钥本身：某个凭据引用能解析出东西，
就算已配置。DeepSeek 账户适配器读的是 Host 服务而不是 key，所以该服务被组合
进来就算已配置。

## 配置

插件从 `cordis.patch.yml` 读取设置：

```yaml
- id: dsh-quota-monitor
  name: '@local/dsh-quota-monitor'
  config:
    providers: []
    refreshSeconds: 60
```

`providers` 是插件最多可展示的适配器 id 白名单（按显示顺序）；留空表示插件
自带的全部适配器都可选。`refreshSeconds` 是浏览器刷新间隔，每次厂商请求上限
15 秒。

实际展示的是该白名单与配置页中用户选择的交集 —— 而默认的自动模式下，用户
选择就是本机持有凭据的那批厂商。

## 工具

插件注册一个 `quota` 工具。用户问余额、额度、套餐用量时模型会调用它，回答
与胶囊上相同的数字，一个厂商一行。

```json
{ "provider": "minimax-coding-plan", "refresh": false }
```

`provider` 把回答收窄到某个适配器 id；省略则返回全部。`refresh` 跳过缓存
重新查询。

## 数据处理

凭据留在 Harness 凭据库里。Host 经凭据服务读取它们，发给浏览器的只有仪表盘
要展示的聚合数字：没有 key、没有 cookie、没有指向密钥的请求路径。每个厂商
只在它自己的官方端点上查询。

关掉插件会移除胶囊、工具和 HTTP 路由；profile 里没有其他东西会改变。
