# PR #19 PayPal 评审说明

PR: `ddyy/minshop#19` — Add PayPal as a PaymentProvider adapter
作者: halcycon
状态: upstream open；fork 未合入
结论: merge after fix，当前不合并
评审日期: 2026-12-08

## 一句话

给 minshop 增加第四个真实支付通道：PayPal Checkout（Orders API v2）。它遵循现有 `PaymentProvider` 端口，与 Stripe、Lightning、OpenNode、Demo 并存，不替换任何现有通道。

## 支付流程

1. 买家在购物车选 PayPal，`POST /api/checkout` 先按现有逻辑锁库存，生成 `checkout_reservations`，TTL 是 PayPal 30 分钟 + 5 分钟宽限。
2. `createPayPalProvider().createCheckout()` 调 PayPal `POST /v2/checkout/orders`，金额、币种、items、shipping 都由服务端计算后传给 PayPal。
3. 同时在 `pending_payments` 写一行快照：`payment_hash = PayPal order id`，包含商品 JSON、运费、地址、邮箱、reservation id。然后返回 PayPal 的 approve URL。
4. 买家在 PayPal 页面批准后，PayPal 把浏览器送回 `/api/paypal/return?token=<orderId>&success=...`。这个路由调 `capturePayPalOrder()` 执行 capture。
5. 另一条并行路径是 `POST /api/webhook/paypal`。PayPal 发 `PAYMENT.CAPTURE.COMPLETED` 时，适配器用 PayPal 的 `verify-webhook-signature` API 验签，再走同一套结算。
6. 两条路径都经过：
   - `assertExpectedPayPalCapture()`：金额、币种、`COMPLETED` 状态必须与 pending 快照一致；
   - `recordPaidWebhookOrder()`：幂等写入订单，`provider_session_id` 唯一约束防止 return 与 webhook 重复下单；
   - 成功后跳订单确认页。

## 代码结构

- `src/features/payments/paypal.ts`：适配器主体，OAuth、create order、capture、webhook 验签、refund。
- `src/pages/api/paypal/return.ts`：浏览器回跳后的 capture 路径。
- `src/pages/api/webhook/[provider].ts`：加入 `paypal` 方法。
- `src/features/payments/index.ts`：工厂、`PaymentMethod` 联合类型、可用性判断。
- `src/features/secrets/store.ts`：`paypal_client_id` / `client_secret` / `webhook_id` 进入加密 vault。
- `src/features/settings/db.ts` 与后台 Settings：sandbox API URL、PayPal 配置卡片。
- `src/pages/api/checkout.ts`：PayPal 加入 in-app shipping rails，先收地址再跳转。
- `src/features/payments/paypal.test.ts`：金额/币种 gate 的单元测试。
- 没有 migration，复用 `pending_payments`。

## 做得对的部分

- 金额与币种权威完全在服务端，客户端不能传价格。
- webhook 不是“收到就信”，而是调用 PayPal verify API 验签。
- return 与 webhook 的竞态有幂等保护：先检查 pending 是否已 settled，最终订单写入也有唯一约束。
- create/capture/refund 都带 `PayPal-Request-Id`，降低重复请求风险。
- 密钥只进 vault；sandbox URL 是运行时 D1 设置。
- 运费在应用内先选，PayPal 侧用 `shipping_preference: NO_SHIPPING`，避免它自己算一套运费。
- 代码量 520 行，结构清晰，测试覆盖了最关键的金额/币种校验。

## 阻断问题：废弃结账永久占用库存

这是目前不能直接合并的原因。

`paypal.ts` 创建 pending 时写的是：

```ts
expiresAt: null;
```

`verifyWebhook` 只处理 `PAYMENT.CAPTURE.COMPLETED`；其他事件直接返回一个 `paypal.unknown`，不释放 reservation：

```ts
if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") {
  return { type: event.event_type ?? "paypal.unknown" };
}
```

而库存清扫只处理自渲染通道：

```sql
WHERE payment_method IN ('lightning', 'demo')
```

注释写得很清楚：hosted 通道只能由 provider 的权威过期/失败 webhook 释放，不能用本地 TTL 猜，因为支付可能在本地过期后才完成。

于是 PayPal 的完整链路是：

- 买家打开 PayPal，库存被锁；
- 买家放弃，不批准；
- PayPal 不会发 `PAYMENT.CAPTURE.COMPLETED`；
- pending 没有 `expiresAt`，清扫又排除 `paypal`；
- reservation 永远 active，库存永远被占；
- 后台没有“释放这笔 PayPal 预留”的入口，因为 pending 不是 order。

注意，不能简单把 `paypal` 加进清扫 SQL。PayPal 订单可能在本地 35 分钟 TTL 之后仍然可支付；如果先释放库存、买家随后 capture，就会产生“订单已付款但库存已被别人买走”的超卖。正确做法是拿到 provider 的权威信号再释放。

PayPal 提供的相关事件包括：

- `CHECKOUT.ORDER.VOIDED`
- `PAYMENT.CAPTURE.DENIED`
- `CHECKOUT.PAYMENT-APPROVAL.REVERSED`

具体订阅哪些要以当前 PayPal 文档为准，但方向是：这些事件到达时，用 `pending.reservation_id` 释放 reservation，并标记 pending 为 failed/expired。再加一个定时任务，对超过 TTL 的 PayPal pending 调 `GET /v2/checkout/orders/{id}` 查权威状态，只对 `VOIDED` 或明确 denied 的释放，作为 webhook 丢失的兜底。

## 其他问题

1. 税务与折扣绕过。`CreateCheckoutParams` 有 `automaticTax` 和 `allowPromotionCodes`，Stripe 适配器会使用；PayPal 适配器完全忽略。商店如果开启 Stripe Tax，买家选 PayPal 就不会被收税。折扣码同理，PayPal 侧没有输入口。需要至少做到：开启自动税时隐藏 PayPal，或在 PayPal 侧自行计算税额；折扣要在 UI 和文档里明确仅 Stripe 可用。
2. 未配置时的引导缺失。`OFFERED` 永远包含 PayPal，购物车会显示 “Set up PayPal”，但 `payment-setup.astro` 没有 PayPal 的 guide，`checkout.ts` 的未配置拦截列表也只有 `stripe/lightning/opennode`。点击后是通用提示；构造 POST 时还可能回退到其他通道。应补 guide 和 guard。
3. 退款只能出不能进。admin 退款会调 PayPal refund API，但 webhook 不处理 `PAYMENT.CAPTURE.REFUNDED`/`REVERSED`。在 PayPal 后台发起的退款不会同步回商店，和 Stripe 的 `charge.refunded` 行为不一致。
4. pending 写入晚于 PayPal 下单。先创建 PayPal order，再写 D1；如果 D1 写失败，买家仍有可支付链接，但本地没有 pending 记录。窗口很窄，和现有 OpenNode 模式相同，但值得记录。
5. 所有 item 都标成 `PHYSICAL_GOODS`，数字商品也是如此。当前 `NO_SHIPPING` 下大概率没问题，但语义不准确。
6. 没有 CI，也没有集成测试覆盖“放弃后释放”“return/webhook 竞态”“void 后 late capture”这些最关键的路径。

## 如果要合并，最小修复清单

- webhook 增加 `CHECKOUT.ORDER.VOIDED`、`PAYMENT.CAPTURE.DENIED` 等权威失败事件，返回 `releaseReservationId`。
- pending 写 `expiresAt`，加一个只对 PayPal 的 stale-pending 巡检，先查订单状态再释放。
- 后台能看到并手动释放卡住的 PayPal pending。
- 开启自动税时隐藏 PayPal，或实现 PayPal 侧税额；折扣规则写清楚。
- 补 `payment-setup` guide 和 `checkout.ts` 的未配置 guard。
- 处理 `PAYMENT.CAPTURE.REFUNDED`，或在文档中明确退款只在商店侧发起。
- 加 D1 集成测试：放弃 → void webhook → 库存释放；return/webhook 同时到达只产生一单。

## 结论

适配器本身的支付核心是合格的：金额权威、验签、幂等、密钥管理都做对了。问题不在“PayPal 能不能收钱”，而在“买家不付钱时库存能不能回来”。修掉这个 P1，再把税务/折扣和 setup 引导补上，#19 就可以合。

当前 fork 未合入 #19；这是一项需要重新定义范围的功能，不是一行修复。
