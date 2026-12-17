# 真实 Provider Sandbox 验收清单（2026-12-18）

用途：覆盖自动化门禁无法证明的真实环境行为，尤其是外部凭据、沙盒/商户后台、承运商 live API 字段要求。每个发版前的检查项记录日期、提交 SHA、主题、环境与操作人；不在仓库保存任何密钥、令牌、客户数据或支付数据。

## 自动化门禁与人工边界

自动化已覆盖：各适配器的请求形状与解析单测；webhook 路由的未配置失败、签名/头部拒绝、畸形载荷、合法事件落库与重放幂等（Stripe 在 D1 集成，PayPal/SumUp/OpenNode/Paystack/Lightning/CHIP 在 `webhook-routes.mjs`）；本地假 API 的权威回查；非功能、CSP、无障碍、MCP、构建与迁移升级。

仍由本清单人工验证：真实 sandbox/商户账号下的凭据有效性；真实 webhook 投递与回调 URL 可达性；真实字段要求（特别是 Click & Drop live API 与 CHIP cancel 语义）；承运商费率/面单购买与退款；真实域名下的缓存与重定向。人工项失败时记录提供方原始错误与请求时间，不在仓库记录完整响应中的令牌。

## 通用准备

- 使用预发布/临时店铺与测试账号，不在生产店铺执行破坏性步骤。
- 在 Admin → Settings → Payments 填入提供方凭据；密钥保存到加密 vault，页面不会回显。
- 为每个支付 rail 配置对应 webhook URL（除非下文注明由轮询/返回值驱动）。
- 准备一个使用配送的测试商品和一个数字/无需配送商品；记录订单号、支付交易 ID 与操作时间。
- 发货相关项需要 Admin → Settings → Shipping 配置运费、Ship from、Parcel defaults 与 Customs 信息。
- 完成一个 rail 后至少核对：pending → 订单落库、邮箱/金额/币种一致、重复 webhook 不产生第二笔订单、后台订单页可见支付方式与交易 ID。

## 支付 Rail

### Stripe

- 所需凭据：`sk_test_…`（Secret key）、`whsec_…`（Webhook signing secret）；在 Stripe Dashboard 测试模式创建 webhook，指向 `/api/webhook/stripe`（Stripe 为默认 rail 时 `/api/webhook` 也可）。
- 步骤：选择 Stripe 结账并完成测试卡支付（如 `4242 4242 4242 4242`）；确认 webhook 投递 `checkout.session.completed`；在后台对订单发起部分退款，确认 `charge.refunded` 与退款账本同步；若启用 Stripe Tax/折扣，检查金额拆分。
- 通过判定：订单金额、币种、支付 Intent 正确；重复投递不新建订单；后台退款成功后累计退款与净收入正确；未支付/过期 session 可由 sweep 或 webhook 释放库存。

### PayPal

- 所需凭据：`paypal_client_id`、`paypal_client_secret`、`paypal_webhook_id`（vault）；可选 `paypal_api_url` 设为 sandbox base（如 `https://api-m.sandbox.paypal.com`）并在 Settings 保存。
- 步骤：使用 PayPal sandbox 买家账号完成结账；在 PayPal Developer Dashboard 将 webhook 指向 `/api/webhook/paypal` 并订阅 capture/order 事件；确认返回 URL `/api/paypal/return` 与 webhook 两条路径只结算一次；在后台发起 PayPal 退款。
- 通过判定：签名验证通过；capture 金额/币种与预留订单一致；返回与 webhook 并发时只有一笔订单、一次库存扣减；退款在 PayPal 沙盒后台可见且本地订单退款状态同步。

### SumUp

- 所需凭据：`sumup_merchant_code`（Settings）、`sumup_api_key`（vault）；SumUp 没有可配置的 API base 或签名 webhook，结算依靠返回值/webhook 后重新查询 checkout；测试/staging 可通过隐藏设置 `sumup_api_url` 覆盖 API base。
- 步骤：使用 SumUp 测试账号完成 hosted checkout；Observe `/api/webhook/sumup` 与 `/api/sumup/return` 均触发对 `/v0.1/checkouts/:id` 的权威查询；确认 PAID 才落库，FAILED/EXPIRED 释放库存。
- 通过判定：webhook 本身不直接授信；同一 checkout 重复回调不新建订单；订单支付方式为 SumUp、交易 ID 与提供方一致；失败/过期后库存回到可售。

### CHIP

- 所需凭据：店铺构建币种必须为 `MYR`；Settings 填 `chip_brand_id`；vault 存 `chip_api_key` 与 `chip_webhook_public_key`（提供方后台 webhook 的 public key PEM）；可选 `chip_api_url` 指向 staging。
- 步骤：完成一笔 FPX/卡测试支付；将 webhook 指向 `/api/webhook/chip` 并确认 `X-Signature` 为 RSA PKCS#1 v1.5 SHA-256；让一笔未付购买过期或由 sweep 在 TTL 取消；核对 `purchase.paid`/`captured`/`settled` 与 `purchase.expired`/`cancelled`。
- 通过判定：合法签名且状态/金额/币种匹配才落库；签名错误或非 paid 状态被拒绝；过期/取消释放库存；sweep 取消后的竞态重查能识别已支付并结算，不双卖库存；退款按当前版本在 CHIP 门户处理并人工核对账本。

### Paystack

- 所需凭据：`paystack_secret_key`、`paystack_webhook_secret`（vault，后者启用新的 `paystack-signature` 头；旧版 `x-paystack-signature` 使用 secret key）；店铺币种需为 NGN/USD/GHS/ZAR/KES/XOF 之一；测试/staging 可用隐藏设置 `paystack_api_url`。
- 步骤：使用测试卡完成结账；配置 webhook 指向 `/api/webhook/paystack`；确认提供方发送 `charge.success` 后本地重新调用 `/transaction/verify/:reference`；测试重复回调与 abandoned/pending 状态 sweep；在后台执行退款并确认 `/refund` 调用与本地退款状态。
- 通过判定：签名不匹配拒绝；webhook 仅作提示，verify 返回的 reference/金额/币种状态一致才结算；重复回调不重复下单；退款交易 ID/金额记录正确，失败退款不产生负净收入。

### OpenNode

- 所需凭据：`opennode_api_key`（vault）；可选 `opennode_api_url` 指向 testnet base；配置 callback 为 `/api/webhook/opennode`。
- 步骤：创建 OpenNode 测试 charge 并支付；确认 form-encoded callback 的 `id`/`hashed_order` 校验后重新查询 `/v1/charge/:id`；分别触发 paid、expired/failed，以及 underpaid 后到后台 “Underpaid review” 入口处理（退款释放或按实收接受）。
- 通过判定：HMAC 只用于确认 callback 来源，状态以重新查询为准；paid 落库一次；expired/failed 释放库存；underpaid 停在 review 等待人工，不自动释放也不静默丢单；退款在 OpenNode 侧处理。

### Lightning（phoenixd / LNbits）

- 所需凭据：选择 phoenixd 时 Settings 填节点 URL 与 vault `phoenixd_password`（有限的 invoice/read 权限）；选择 LNbits 时填节点 URL 与 vault `lnbits_api_key`（invoice/read key）；webhook 指向 `/api/webhook/lightning`。
- 步骤：在 Admin 选择 rail 并生成发票；扫码/用测试钱包支付；确认 `/pay/<token>` 轮询或 webhook 触发后节点 `getIncoming` 判定 paid 并落库；验证 phoenixd webhook 签名（若节点发送）或 LNbits 无签名回调都只作为 nudge；让一张未付发票过期，确认库存由 sweep/过期逻辑释放；确认无无法自动退款路径时的后台指引。
- 通过判定：节点查询为唯一结算权威，webhook 未付响应不落库；paid 后订单与金额/币种正确；重复回调幂等；过期发票释放库存且不会重复结算；节点不可达时页面/接口可恢复而不抛出未处理 500。

### Demo

- 无需凭据；在 Admin 可随时可用。验证 `approve` 成功落库、`decline`/`insufficient` 显示本地化错误且不落库、24h 过期页面拒绝结算；用于确认没有真实 rail 时的基本结账/库存/邮件链路。

## 运输适配器

### Shippo

- 所需凭据：vault `shippo_api_key`；若同时配置 TGE，在 Settings 设 `label_provider` 为 `shippo` 优先。
- 步骤：在后台订单页创建包裹并获取费率；购买一张测试面单；确认标签状态机记录 purchasing → purchased（或失败可重试），标签 URL/追踪号写回；执行发货/取消/退款标签流程（按后台可用动作）并核对库存与投影。
- 通过判定：费率与购买请求字段完整（地址、重量、尺寸、 Customs）；购买成功只产生一个 active label；失败/过期后可重试不重复扣费；取消/退款标签状态与账本一致；tracking 投影只由 projection 写入。

### TGE（Transglobal Express）

- 所需凭据：vault `tge_api_key`、`tge_api_password`；Settings 设 `tge_environment` 为 `staging` 或 `live`；`label_provider` 选 `tge`。
- 步骤：在 staging 获取费率并购买面单；核对 quote/create payload 的重量、尺寸、服务、原产国 ISO-3 与 Customs 字段；确认标签 PDF/URL 与追踪号落库；重试失败购买与查询费率的错误路径。
- 通过判定：staging 返回的费率/面单可保存；缺失 Customs 字段时行为符合适配器规则且有可操作错误；购买状态机与 Shippo 共用同一守卫，不出现双 active label；重试不重复购买。

### Click & Drop（Royal Mail）

- 所需凭据：vault `royal_mail_click_drop_api_key`；使用真实 Royal Mail Click & Drop 测试/商户账号（live API 字段要求无法由本地假服务证明）。
- 步骤：在后台订单页点击推送到 Click & Drop；核对外发 create order 载荷的收件人地址、重量（≤ 上限）、服务/格式、原产国 ISO-3、订单参考与日期格式；等待自动轮询或手动 sync 读取面单/追踪号；测试取消包裹、重新推送（dead order recovery）与单/多包裹状态。
- 通过判定：live API 接受载荷且返回 orderIdentifier/reference 保存正确；面单/追踪号与 dashboard 一致；同步轮询退避、dead 标记与恢复符合状态机；cancelled 包裹不计入多包裹摘要，重推不重复创建远端订单。

### 手动/无适配器路径

- 无外部凭据：验证 flat/weight/regional/pickup/free-shipping 配置的报价与免费阈值；pickup 与数字订单保持订单级履约路径；不调用外部 API 也能创建包裹、手填承运商/追踪号、标记发货/取消并更新投影。

## 记录模板

每次发版前逐 rail/承运商记录以下字段，结果只有通过或失败两态；失败项附提供方错误码与时间，修复后重跑对应项：

```text
日期:
提交 SHA:
主题:
环境/店铺:
操作人:
Rail 或承运商:
步骤/载荷要点:
结果: 通过 / 失败
证据: 订单号、交易 ID、提供方控制台截图路径或错误码（不含密钥）
备注:
```

## 本地与预发布负载冒烟

`scripts/load-smoke.mjs` 是可选脚本，不接入 `verify` 或默认 CI。只读默认模式测量目录 API、商品详情页与购物车页的 p50/p95；`--include-writes` 额外测量并发 demo 结账的延迟与状态分布，会创建库存预留/待处理支付，只应在隔离本地状态或经明确授权的预发布店铺执行。非 localhost 目标需要显式加 `--allow-remote`。

```sh
# 本地（使用隔离状态启动 Worker 后）
node scripts/load-smoke.mjs --base-url http://127.0.0.1:4321 --iterations 30

# 预发布只读（需明确授权）
node scripts/load-smoke.mjs --base-url https://staging.example.com --allow-remote --iterations 30

# 隔离环境写入竞态（会创建 demo 预留）
node scripts/load-smoke.mjs --base-url http://127.0.0.1:4321 --include-writes --write-requests 20
```

脚本输出 p50/p95/max、状态码分布与错误率，并按传入阈值给出通过/失败（默认阈值：目录/购物车 p95 ≤ 500ms、商品详情 p95 ≤ 1000ms、结账 p95 ≤ 2000ms、读错误率 0；可用 `--catalog-p95-ms`、`--product-p95-ms`、`--cart-p95-ms`、`--checkout-p95-ms`、`--max-error-rate` 覆盖）。这些数字只代表本次运行环境与基线趋势，不构成生产边缘网络的延迟承诺；生产边缘表现需在授权预发布/生产环境单独记录。
