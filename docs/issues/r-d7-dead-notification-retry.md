# R-D7 dead 通知行的后台重试入口

一句话：`order_notifications` 的 dead 行（5 次投递重试用尽）此前只能看不能重试；现在订单页对每个 dead 行提供 Retry，POST 到 `/api/admin/orders/<public_id>`，经 `requeueDeadNotification()` 单条守卫 SQL 复活后立即尝试一次投递。

## 背景

`src/features/email/outboxStore.ts` 的 `claimNotification` 在 attempts 用尽后把行标成 dead，`listFailedNotifications` 把它们和 skipped 一起显示在订单页。自动路径只在发货（`shipShipment` / `recordPurchasedForShipment`）时复活 skipped/sent 行，dead 明确不复活，注释写的是 "Dead stays dead (parked after retries)"。一次短暂的邮件故障或错误配置耗尽重试后，即使商家随后修好，也没有任何写入口让该行再试一次；唯一恢复办法是改 D1。

## 修复

- `outboxStore.ts` 新增 `requeueDeadNotification(db, orderId, kind)`：一条 `UPDATE`，`WHERE order_id = ? AND kind = ? AND state = 'dead'`，把 state 置回 pending，attempts=0，清空 lease、next_attempt_at、sent_at、last_error。返回 `meta.changes > 0`，并发点击只有一个成功。
- 只允许 dead。skipped 表示投递当时不适用（email 关闭、订单不再满足条件、reissue generation 已过期），重试只会再次跳过；sent 重发会造成重复邮件。
- `isNotificationKind()` 统一投递与重试接受的 kind 集合（固定三种、`order-shipped:<public id>`、`guest-link-reissue:<generation>`），`deliverOrderNotifications` 的过滤改用它。
- 订单路由 `notification_retry`：校验 kind；复活失败（不是 dead 或已被处理）返回 `notificationNotDead`；成功后立即 `deliverOrderNotifications`，异常只记录，行仍是 pending，由 scheduled sweep 接管。
- 订单页只对 dead 行渲染 Retry 表单（skipped 没有按钮），带确认文案。

## 代码位置

- `src/features/email/outboxStore.ts:70` 的 `isNotificationKind()`
- `src/features/email/outboxStore.ts:154` 的 `requeueDeadNotification()`
- `src/features/email/outbox.ts:95` 的投递过滤
- `src/pages/api/admin/orders/[id].ts:190-204` 的 `notification_retry`
- `src/pages/admin/orders/[id].astro:1056-1072` 的 Retry 表单

## 回归证据

- `src/features/email/outbox.test.ts` 的 `isNotificationKind` 用例覆盖固定、shipment、reissue 和 malformed 值。
- `test/integration/reservations.mjs` 用真实 miniflare D1 覆盖：dead 行复活后 attempts=0，lease、backoff、sent_at、last_error 清空，可再次 claim 并发送；sent 行不可复活。
- `test/scripts/order-notification-failures.test.mjs` 固定页面只为 dead 行渲染 Retry、表单携带 kind，路由经 `requeueDeadNotification` 且校验 kind。
- `npm run verify` 退出码 0，140 个测试文件、1475 个测试通过，`astro check` 549 个文件 0 错误 / 0 警告，D1 集成、迁移升级演练、MCP 和 scaffold 通过；日志 `/tmp/opencode/r-d7/verify-final.log`。

## 相关

- 评审条目：`docs/review-2026-12-09.md` 的 R-D7
- 待办：`docs/pending-tasks.md` 的 2026-12-13 重审
- 相邻恢复入口：`docs/issues/r-c6-click-drop-dead-order-recovery.md`
