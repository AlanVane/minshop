# R-A6 OpenNode 少付（underpaid）不再自动释放库存

一句话：OpenNode 报 `underpaid` 时，旧代码把它当成 `expired`/`failed`，释放 reservation 并让 pending 行过期。客户已经付了的 sats 没有订单、没有记录、没有人工复核，库存还可能被再次卖出。现在把该 charge 停在 `pending_payments.status = 'review'`，后台 `/admin/orders` 列出，由商家选择“已线下退款并释放库存”或“接受差额，按实收金额建单”。行为修复在 `e2f1a2d`，后台入口在 `c8a37e3`。

## 背景

OpenNode 是托管 Lightning 支付，charge 的状态决定了这笔钱的去向：

- `paid`：足额，正常结算。
- `underpaid`：客户付了，但少于请求金额。
- `expired` / `failed`：终止的非支付，没有钱可收。
- `processing`：还可能支付，继续保留库存。

权威状态来自回查 OpenNode API。webhook body 只是提示，`settleOpenNodeCharge()` 总是重新 `retrieveCharge()`，不信任回调里的 status。webhook 路由和 cron 的 `sweepExpiredOpenNodeCharges()` 都走这个函数。

`pending_payments` 是支付前的占位，不是订单。代码里使用的状态是 `pending` / `settled` / `expired` / `review` / `refunded`。hosted charge 通过 `reservation_id` 关联 `checkout_reservations`；reservation 在创建 charge 时已经扣减库存。

## 触发与症状

1. 客户打开 OpenNode charge，reservation 已经占住库存。
2. 客户少付，OpenNode 报 `underpaid`。
3. 旧代码与 `expired`/`failed` 共用同一个分支，返回 `releaseReservationId`：
   - webhook 路径立即把 reservation 标为 failed，库存回到可售；
   - 到期后的 sweep 再把 `pending_payments` 行标为 `expired`。
4. 后果：
   - 收到的 sats 在店里没有记录，只能去 OpenNode dashboard 查；
   - 订单不存在，客户没有确认邮件；
   - 库存已经回到可售，可能卖给下一个客户，商家既收了少付的钱又卖了货；
   - 没有进入任何人工队列，退款还是接受差额无人知道。

这不是“没付钱”，而是“付少了”。钱的归属已经发生变化，不能按终止非支付自动处理。

## 根因

- 状态判断把 `underpaid` 和 `expired`/`failed` 归为同一类终止状态。旧注释写的是 `failed/underpaid mean the charge will not settle at the expected amount`，把商业判断压成了自动释放。
- `pending_payments` 有状态字段，但没有表示“需要人处理”的终态，后台也没有列表和动作。
- 结果是：既没有账，也没有库存，还没有人知道。

## 修复

- `settleOpenNodeCharge()`：`underpaid` 不再返回 `releaseReservationId`，改为条件更新 `pending_payments.status = 'review' WHERE status = 'pending'`，返回 `opennode.underpaid`。webhook 和 sweep 都不会自动建单或释放。
- sweep 只扫 `status = 'pending'`，所以 `review` 行不会被再次处理。若 OpenNode 后续报 `paid`，仍然按正常结算处理，`settled` 优先。
- 后台查询：`listReviewPendingPayments()` 读取最多 50 条 `review` 行。
- 后台展示：`/admin/orders` 顶部显示 payment hash、原金额、邮箱、创建时间、reservation id，并提供两个动作。
- 动作 release：确认已在 OpenNode 线下退款后，`releaseInventoryReservation()` 释放库存。reservation 已经结算或释放时失败并保留 review，不会盲目关闭；成功后 `markPendingReviewed(..., 'refunded')`。
- 动作 accept：输入实收金额，`parseUnderpaidReceivedCents()` 校验货币小数位、必须大于 0、不能超过原金额，然后用 `recordPaidWebhookOrder()` 按 `amountTotalCents = 实收` 建单。商品行保持原价，后台订单详情的 `totalMismatch` 会提示行项目合计与订单总额不一致。
- 幂等与并发：
  - 两个动作都先确认行仍然是 `review`；
  - 建单以 `provider_session_id` 唯一，重复提交不会生成第二张订单；
  - reservation 释放走条件终态，重复点击不会二次加库存。
- 没有迁移：`status` 是自由文本，0014 的注释只列了 `pending`/`settled`/`expired`，但没有 CHECK 约束。

## 操作流程

1. 在 `/admin/orders` 看到 Underpaid charges。
2. 去 OpenNode dashboard 核对 charge 的实收和状态。
3. 如果已经退款：点“已退款，释放库存”。这个动作不会替你退款，只是记录决定并释放库存。
4. 如果决定接受差额：填实收金额，点“接受差额并建立订单”。订单金额是实收，商品行仍是原价，差额保留可见。
5. 需要盯这个队列：`review` 行不参与通用 reservation 过期清理（通用清理只处理 `lightning` 和 `demo`），OpenNode sweep 也不会再处理它。除非后续 webhook 把 charge 改成 `paid`/`expired`/`failed`，否则 reservation 会一直占着库存，直到人工释放或接受。

## 代码位置（截至 c8a37e3）

- 状态判定：`src/features/payments/opennode.ts` 的 `settleOpenNodeCharge()`
- sweep：`src/features/payments/opennodeSweep.ts`
- review 查询与关闭：`src/features/payments/lightning/pending.ts` 的 `listReviewPendingPayments()` / `markPendingReviewed()`
- 后台展示与表单：`src/pages/admin/orders/index.astro`
- 动作路由：`src/pages/api/admin/payments/review.ts`
- 金额解析：`src/features/payments/underpaid.ts`
- 建单与库存消费：`src/features/orders/recordWebhook.ts` → `recordPaidOrder()`
- 差额提示：`src/pages/admin/orders/[id].astro` 的 `totalMismatch`

## 回归证据

- `src/features/payments/opennode.test.ts`：underpaid 不返回 order 也不返回 release；expired/failed 仍然释放；webhook body 说 paid 时以 API 的 underpaid 为准。
- `src/features/payments/underpaid.test.ts`：小数、逗号、JPY 整元、0、超过原额、非数字。
- `test/scripts/underpaid-review.test.mjs`：后台列表、两个动作、路由的 `review` 前置检查。
- `npm run verify` 在 `c8a37e3` 上退出码 0：139 个测试文件、1436 个测试；日志 `/tmp/opencode/review-2026-12-13/verify-underpaid-review.log`。

## 仍需人工

- 退款发生在 OpenNode，不在本店后台。release 只记录决定并释放库存。
- accept 不修改商品行价格，订单总额会低于行项目合计。这是有意的审计痕迹。
- review 队列最多显示 50 条，且 reservation 不会自动过期，需要商家定期处理。
- 少付本身不会自动通知客户。accept 会走正常的订单确认邮件，release 不会发邮件。

## 相关

- 评审条目：`docs/review-2026-12-09.md` 的 R-A6（P3 表）和“P3 处理状态”
- 待办：`docs/pending-tasks.md` 的“已补（2026-12-13）”
- 修复提交：`e2f1a2d`（行为）、`c8a37e3`（后台入口）
