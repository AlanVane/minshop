# 退款对账的幂等键：correction 后的同额重同步（R-A5）

一句话：管理后台的 `sync_refund` 手动对账曾把订单、金额和备注拼成幂等键。provider 报过一次退款下降（correction）后，再同步同一个总额会被永久判为重复，账本停在较低值。现在键里带每渲染 nonce，修复在 `5e0a5b4`。

## 背景

退款账本有两个独立分量，汇总成订单的 `refunded_cents`：

- `provider_refunded_cents` 是绝对值，等于 provider 自己报的累计已退金额。同步只抬不降，重复或乱序事件都是空操作。
- `external_refunded_cents` 是增量，只由人工记录 provider 之外退回的钱。

`refunds` 表的每一行是一次账本变更。同步记录的是差额（delta），不是累计值；`idempotency_key` 唯一，一次写入的三条 SQL 靠这个键 claim、应用、消费。

`sync_refund` 的使用场景：商家在 Stripe 等 provider 后台直接退了款，webhook 没到，于是在 `/admin/orders` 手动补录“provider 那边累计已退到多少”。路由在 `src/pages/api/admin/orders/[id].ts`，写入走 `src/features/refunds/db.ts` 的 `syncProviderRefund()`。

correction 指 `correctProviderRefund()`：只有带 `allowDecrease` 的退款状态事件（`refund.failed`、`charge.refund.updated`）才会走到。它写一条负数 `provider_correction` 行，把 provider 分量降到事件给的值，并把订单标回 `paid`，同时开一条 review。

## 触发与症状

1. 商家在 provider 后台退款 10000，webhook 没来，于是在订单页 Sync refund 填 10000 和备注。账本记一条 `provider_sync`，订单已退 10000。
2. 这笔退款失败或被取消，provider 报累计降到 2000。webhook 写 correction，账本降到 2000，订单回到部分退款，review 打开。
3. 商家重试成功（或又退了一笔同额），再次 Sync refund 填 10000、同样的备注。

旧键是：

```
admin:sync:<订单id>:<金额>:<备注>
```

第 1 步的行还带着这个键，第 3 步拼出完全相同的键。claim 语句 `INSERT ... ON CONFLICT(idempotency_key) DO NOTHING` 插不进新行，应用语句找不到 pending 行，`advanced: false`。页面显示 `adminOrders.api.syncDuplicate`（“That total is already recorded — nothing was changed.”），但这次钱确实又退了出去。

后果：账本 provider 分量停在 2000，剩下的 8000 无法从这个入口记录，订单可能仍显示部分退款，客户也收不到退款通知。钱没有重复退，只是账低。

## 根因

幂等键的本意是折叠双击和并发。旧键里没有“这一次渲染”的标识，而账本行永不删除（作废也是新增一条反向行），所以键和那笔历史绑定死了：只要旧行还在，同一个金额就永远插不进去。

同一个坑在 `record_refund` 上已经修过：表单每次渲染带一个 `refund_nonce`，作废后重新提交不会和作废掉的键永久相撞。`sync_refund` 当时没跟上。

## 修复

- 退款面板每次渲染 mint 一个 `crypto.randomUUID()`，`record_refund` 和 `sync_refund` 两个表单都提交 `refund_nonce`。双击复用同一份已渲染表单，因此 nonce 相同，仍然折叠；刷新或重新渲染是新意图。
- sync 路由读取、trim、截断 64 字符，把 `:<nonce>` 追加到键尾。没有 nonce 的调用方（curl 或外部脚本）保持旧键形状和旧行为。
- 换键不会导致重复计数：sync 是绝对值，SQL 里还有 `provider_refunded_cents < ?` 和 `MAX()` 的单调守卫，第二个请求只会得到 `advanced: false`。
- 附带堵住一个 500：`refunds (provider, provider_refund_id)` 有唯一索引（`migrations/0025_refunds.sql`）。同一笔 provider 退款 id 再次提交时，claim 语句现在先用 `NOT EXISTS` 跳过，返回 `advanced: false`，不再撞索引抛异常。webhook 不写 `provider_refund_id`，只有手动同步会带这个字段。

## 代码位置（截至 5e0a5b4）

- 表单、nonce 的生成：`src/features/refunds/RefundPanel.astro`
- `sync_refund` 分支与幂等键：`src/pages/api/admin/orders/[id].ts`
- 守卫和同步语义：`src/features/refunds/db.ts` 的 `syncProviderRefund()`
- correction：`src/features/refunds/db.ts` 的 `correctProviderRefund()`，调用方在 `src/features/refunds/sync.ts`
- 测试：`test/scripts/admin-refund-route.test.mjs`、`test/integration/refunds.mjs`

## 回归证据

- `admin-refund-route.test.mjs`：sync 分支读取 `refund_nonce` 并只在存在时追加；面板的 sync 表单提交该字段。
- `refunds.mjs`：correction 之后同额重同步成功并记录 8000 的差额；同一份渲染重复提交仍为空操作；同一 provider refund id 只入账一次且不抛异常。
- `npm run verify` 在 `5e0a5b4` 上退出码 0：139 个测试文件、1437 个测试通过，`astro check` 0 错误 / 0 警告。日志 `/tmp/opencode/r-a5/verify.log`。

## 仍需人工

correction 打开的 review 不会因为重同步自动关闭，仍需人工在订单页点 Mark reviewed。这是现有设计：provider 报过一次下降，就应该有人看过。R-A5 只解决账本能否重新记上。

## 相关

- 评审条目：`docs/review-2026-12-09.md` 的 R-A5（P3 表）和“R-A5 补修”段落
- 待办状态：`docs/pending-tasks.md` 的 P3 处理
