# R-C6 Click & Drop 死单恢复：重新推送与成功轮询复活

一句话：C&D 订单在远端被删除后，`click_drop_sync_dead_at` 是终态，`click_drop_order_id` 又阻断普通 push，订单既不会被 cron 轮询，也无法重新推送。现在后台在死单上提供明确的 re-push：先确认并清除已失效的远端指针和轮询状态，再走原有 push 流程；另外，一次成功的远端 GET 会清掉死标记，让恢复的 API 可以自动续上轮询。

## 背景

`syncOneClickDropOrder` 在远端 `GET /orders/{id}` 返回 404/410 时调用 `markClickDropSyncDead`。这个标记让 cron 不再轮询该订单，避免一条永远失败的记录占住队列。但它是单向的：

- `click_drop_push` 看到 `click_drop_order_id != null` 直接返回 “already pushed”；
- 死标记只阻止轮询，不会清掉 `click_drop_order_id`；
- 后台只显示 “sync stopped: order missing”，没有恢复入口。

触发不限于商家在 C&D 后台删单。如果 Royal Mail 改了 API 路由或部署了错误版本，所有订单的 GET 都会 404，全部被标记为死单。路由恢复后，手动 sync 能成功一次，但 `recordClickDropSyncAttempt` 被死标记守卫挡住，订单仍停在 cron 队列之外，直到有人逐单处理。此时如果直接清掉 id 再推送，又可能在远端已有订单的情况下制造重复。

## 修复

1. `forgetDeadClickDropOrder(db, id)`（`src/features/orders/db.ts`）用一条守卫 SQL 清除死单的远端指针和轮询账本：

   ```sql
   UPDATE orders
      SET click_drop_order_id = NULL,
          click_drop_pushed_at = NULL,
          click_drop_sync_dead_at = NULL,
          click_drop_synced_at = NULL,
          click_drop_sync_attempts = 0,
          click_drop_next_sync_at = NULL
    WHERE id = ?1
      AND click_drop_order_id IS NOT NULL
      AND click_drop_sync_dead_at IS NOT NULL
      AND click_drop_push_uncertain_at IS NULL
      AND fulfillment_status = 'unfulfilled'
   ```

   守卫保证它不能抹掉一个仍然有效的远端 id，也不能给已履约订单重新造包裹。后台只有在所有 push 前置条件（paid、shipping、地址、包装状态）通过后才调用它，因此被拒绝的 re-push 不会破坏原有的死标记。

2. 管理端 `click_drop_repush` 与 `click_drop_push` 共用同一段推送代码：先 `forgetDeadClickDropOrder`，再 `claimClickDropPush` 拿租约、调用远端、记录新 id。死单卡片上新增 re-push 表单，带确认文案，提示先检查 C&D 是否仍有该订单，避免重复打标。

3. `clearClickDropSyncDead(db, id)`（`src/features/shipping/clickDropSyncStore.ts`）在远端 GET 成功后清除死标记并把 attempts 归零。一次成功的查询证明之前的终态判断已经过期（API 路由恢复或远端订单回来了），轮询应继续，而不是等人工逐单点击。守卫生效时这是一次 no-op 写。

4. `syncDead` 的英文和后端文案改为说明两条出路：API 恢复后重新 sync，或确认远端不存在后 re-push。

## 代码位置（截至本轮）

- `src/features/orders/db.ts` 的 `forgetDeadClickDropOrder()`
- `src/features/shipping/clickDropSyncStore.ts` 的 `clearClickDropSyncDead()`
- `src/features/shipping/clickDropSync.ts` 成功查询后的复活调用
- `src/pages/api/admin/orders/[id].ts` 的 `click_drop_repush` 分支
- `src/pages/admin/orders/[id].astro` 的死单警告与 re-push 表单
- `src/i18n/messages/{en,zh-TW,pl,it}/adminOrders.ts` 的新文案

## 回归证据

- `src/features/shipping/clickDropSync.test.ts`：死标记订单在一次成功查询后发出清标记和 attempts 归零写入，并继续记录轮询。
- `test/scripts/click-drop-route.test.mjs`：re-push 先 `forgetDeadClickDropOrder` 再 `claimClickDropPush`，且保留“已推送不再普通 push”的守卫。
- `test/integration/clickdrop-claim.mjs`：真实 D1 上死单可被 forget（清 id、租约、死标记、轮询账本），健康订单不会被 forget，成功轮询清死标记后订单重新进入队列。
- `npm run verify` 退出码 0：140 个测试文件、1470 个测试通过，`astro check` 549 个文件 0 错误 / 0 警告，D1 集成、迁移升级演练、MCP 和 scaffold 通过；日志 `/tmp/opencode/r-c6/verify-r-c6.log`。

## 相关

- 评审条目：`docs/review-2026-12-09.md` 的 R-C6（P3 表）、“P3 处理状态”
- 待办：`docs/pending-tasks.md` 的 2026-12-13 重审
- 相邻条目：R-C5（C&D 同步队列轮转）、R-C4（uncertain push）
