# 待办与缺陷清单（2026-12-09）

来源：2026-12-07 的 fork/PR 评审报告，已对照当前 `main` 复核；另含履约产品决策、部署和仓库收尾事项。

处理方式：逐项确认后修复。未确认的条目不改代码。

## 2026-12-13 重审新增事项

来源：`docs/review-2026-12-09.md` 的“2026-12-13 重审”。基线 `db4ed74`，先做只读复核（`npm run verify` 136 文件 / 1406 测试），随后修复全部 11 个 P2 和 20 个 P3（含补修的 R-A5 和延后后修复的 R-B6、R-B7、R-C5、R-C6、R-D5、R-D7）；1 个接受。修复后 `npm run verify` 通过（140 文件 / 1476 测试，日志 `/tmp/opencode/review-2026-12-13/verify-p3-leftovers-fixed.log`）。7 个旧 P1 仍关闭；没有新 P0/P1。

P2（已修，2026-12-13；逐项修复与证据见评审报告的“P2 修复状态”）：

- R-A1（A1-3 残留）：`refund.failed` 事件在后台重试时丢失 `allowDecrease`，累计不降且事件标 processed，账本永久偏高。修 `refund_sync_events` 持久化该标志（0057）。
- R-A2（A1-9/A1-3 残留）：Stripe 同一 session 的退款幂等键固定，失败后 24h 内再次退款无效；`pending`/`requires_action` 仍按全额同步并发完成邮件。按意图派生键，`refund()` 返回状态。
- R-A3（A2-1 残留）：`complete+unpaid` 的 Stripe 异步 session 永不变 expired，sweep 永久保留库存。查 PaymentIntent 终态或超期 review。
- R-B1（B-F2 邻接）：selective 模式下 `/cart` 与 `/partials/cart` 仍渲染 gated 商品字段。复用 `/express` 的 member gate。
- R-B2（B-F4 残留）：settings 读失败时全站与 `/api/webhook/*` 都 503，文案误导。保留 fail-closed，改通用文案并只探测 member 配置。
- R-C1（4.2-2 残留）：C&D sync 仍把 cancelled 包裹计入 multi/partial，订单永久 skipped。过滤 cancelled。
- R-C2（4.2-2 残留）：一个 cancelled 包裹让 order-level unfulfill/fulfill 静默无效。两个函数都过滤 cancelled。
- R-C3（2.3-1 残留）：reship 复活的 outbox 行仍用固定 Resend 幂等键，客户收不到新 tracking。键加 `shipped_at`/generation。
- R-C4（4.2-1 残留）：uncertain C&D push 只有 10 分钟 lease，过期可重推且无 adopt。持久 uncertain 状态或按 reference 查询。
- R-D1（3.2-3 残留）：Lightning 节点错误或超出 sweep limit 时，worker 的 generic sweep 和 `reserveInventory` 预清理仍会释放其 reservation。只对 Lightning 行加 pending_payments 守卫（Demo 仍需 generic 释放），并给 retired backend 超时回退。
- R-D2（3.2-1 残留）：`npm run db:migrate:remote` 绕过 `migrations/DO-NOT-APPLY`。加 guarded wrapper。

P3 处理（2026-12-13）：

- 已修 15 项（本批）：R-A4、R-A6、R-A7、R-B3、R-B4、R-B5、R-B7、R-C7、R-C8、R-C9、R-D3、R-D4、R-D5、R-D6、R-D8。逐项见评审报告的“P3 处理状态”；R-A7 的详情见 `docs/issues/r-a7-opennode-hmac-timing.md`，R-B7 的详情见 `docs/issues/r-b7-checkout-body-limit.md`。
- 补修 R-A5：`sync_refund` 幂等键加 per-render nonce，同额重同步在 correction 后不再被拒为 duplicate；`syncProviderRefund` 对已记录的 `provider_refund_id` 不再撞唯一索引。详见 `docs/issues/r-a5-refund-resync-idempotency.md`。
- 补修 R-B6：`rateLimitBucket` 只把 `GET /checkout?method=demo` 计入 checkout 预算，地址页 GET 不再消耗 POST 额度；非 `/api/*` 的 429 改为本地化 HTML 页面，API 仍是 JSON。`npm run verify` 通过（139 文件 / 1450 测试，日志 `/tmp/opencode/r-b6/verify-final.log`）。
- 补修 R-C5：C&D 同步队列按 `click_drop_synced_at` 轮转，pending/error/multi-package 按 attempts 退避，手动 sync 重置退避（0060）；不再被最早 push 的 25 条永久占住。`npm run verify` 通过（140 文件 / 1468 测试，日志 `/tmp/opencode/r-c5/verify-final.log`）。
- 补修 R-C6：C&D 死单可在后台 re-push（先清除失效的远端 id、租约和轮询账本）；一次成功的远端查询会清死标记并恢复自动轮询。详见 `docs/issues/r-c6-click-drop-dead-order-recovery.md`。
- 修复 R-D5：guest-access GC 只由 `src/worker.ts` 的 scheduled pass 驱动，不再嵌套在通知 sweep 里（此前每轮 cron 重复一次、每次结算再跑一次）；同步清理“还没有 cron”等过期注释。`npm run verify` 通过（140 文件 / 1471 测试，`astro check` 549 文件 0 错误 / 0 警告，日志 `/tmp/opencode/r-d5/verify.log`）。
- 修复 R-D7：dead 通知行可在订单页 Retry；`requeueDeadNotification` 只复活 `state='dead'`，重置 attempts/backoff 后立即尝试投递，skipped/sent 不可重试。详见 `docs/issues/r-d7-dead-notification-retry.md`。
- 补修：outbox sweep 只选 `next_attempt_at` 到期的行，退避中的订单不再占满 `SWEEP_BATCH`；`/api/checkout` 的 JSON body 改用有界读取，超限在解析前返回 413。`npm run verify` 140 文件 / 1476 测试通过，日志 `/tmp/opencode/review-2026-12-13/verify-p3-leftovers-fixed.log`。
- 接受 1 项：R-C10（0036 明确 NULL 不发货；如出现真实无地址 legacy 订单再加修复入口）。
- 全部修复后 `npm run verify` 退出码 0，140 个测试文件、1476 个测试通过，`astro check` 549 个文件 0 错误 / 0 警告，D1 集成、迁移升级演练、MCP 和 scaffold 通过；日志 `/tmp/opencode/review-2026-12-13/verify-p3-leftovers-fixed.log`。

已补（2026-12-13）：

- OpenNode underpaid 人工复核入口：`/admin/orders` 现在显示 status=`review` 的 charge，列出 charge id、金额、客户、创建时间和 reservation；支持“已在 OpenNode 退款并释放 reservation”和“接受差额，按实收金额记录订单”。API 在 `/api/admin/payments/review`，接受金额由 `parseUnderpaidReceivedCents` 校验，订单金额与商品小计的差额会继续显示在订单页。详见 `docs/issues/r-a6-opennode-underpaid-review.md`。

逐项位置、触发和证据见评审报告的“2026-12-13 重审”。

## 2026-12-10 P1 修复批次

`docs/review-2026-12-09.md` 的 7 个 P1 已修复并通过完整 `npm run verify`，逐项修复与回归证据见该报告的“P1 修复状态”。3.2-3、4.1-2、4.2-2、B-F2 随本批关闭；2026-12-13 重审保留 3.2-3 的 R-D1、4.2-2 的 R-C1/R-C2 和 B-F2 邻接的 R-B1 残留。

P2 也已在 2026-12-10 全部处理，详见报告的“P2 处理结果”：A1-2、A1-3、A2-4、A2-5、2.3-1、2.3-2、3.2-2、4.2-1、5.2-2、5.2-3 修复；A2-3、B-F1 接受；B-F2、3.2-3、4.1-2、4.2-2 随 P1 关闭。完整 `npm run verify` 通过。2026-12-13 重审把 2.3-1、4.2-1、4.2-2 降为部分，见本节顶部 R-C3、R-C4、R-C1/R-C2。

接受的风险：SumUp Checkout webhook 官方没有签名，匿名请求仍可触发一次 API 复核；管理员恢复码一次性但不过期，改密即清除。部署前注意：A2-1 只覆盖修复后新产生的 Stripe hold；历史无 pending marker 的废弃 reservation 仍需手工检查。

P3 同日处理 62/62：57 项修复、5 项接受，逐项见 `docs/review-2026-12-09.md` 的“P3 处理结果”。第四批补了 purchased label 本地退款、reship 通知复活、0052/0053 部分应用守卫、迁移哈希基线、cron 15s 超时、C&D 申报字段/重量/格式 band、C&D deleted-order terminal；随后补了 C&D 原产国 ISO-3 转换、已有数据库的迁移升级演练和 `css-what` override。完整 `npm run verify` 通过（136 文件 / 1406 测试）。2026-12-13 重审发现 reship 的 outbox 行虽会复活，但固定 Resend 幂等键会让重发无效（R-C3）。

残留：生产 audit 已归零（`css-what` 通过 `overrides` 升到 8.1.0）；完整依赖树也已归零：`miniflare` 升到 5.20261208.0，14 个使用 Miniflare 的测试文件改到新的 `workers[].config` API，公共 fixture 在 `test/helpers/miniflare.ts`；`wrangler` 升到 4.173.0。sharp/ws/undici override 已移除，只保留 css-what。4.2-4 的原产国编码已在 C&D 适配器转成 ISO-3，未知值不发送；C&D live API 的字段要求仍需真实订单验证。等 `svgo` 升级到依赖 `css-select 7` 后可移除 css-what override。

2026-12-10 工具链：Node 支持线从 22 升到 26。`.nvmrc`、verify/publish workflows、AGENTS/README/CONTRIBUTING、根 `engines` 和 `create-minshop` 的 `engines`/门槛已同步；完整 `npm run verify` 在 Node 26.13.0 通过（136 文件 / 1406 测试），日志 `/tmp/opencode/minshop-verify-node26-final.log`。`create-minshop` 仍是 0.2.0，发布时按 breaking change 升版本。

## 缺陷

### 1. OpenNode webhook 被 origin guard 拒绝（P1，已修复）

状态：已批准并修复。`/api/webhook` 与 `/api/webhook/*` 的 POST 不再要求 `Origin`；新增 formOrigin 单测，覆盖 webhook、伪造的 webhook-lookalike，以及原有能力支付路径。

`src/features/auth/formOrigin.ts:29` 只豁免 `/pay/otk_*`。OpenNode 按官方方式发送 `application/x-www-form-urlencoded`，通常不带 `Origin`，请求在 `src/middleware.ts:318` 就被 403，永远到不了 `src/pages/api/webhook/[provider].ts` 的验签和结算。

修复：把 `/api/webhook` 和 `/api/webhook/*` 加入 form-origin 豁免；真正的门禁保持为 provider 验签。补 `formOrigin` 单测，覆盖 OpenNode 的 form POST 无 `Origin` 应放行、其他 form POST 仍拒绝。

### 2. OpenNode 废弃结账不释放库存（P1，已修复）

状态：已批准并修复。`createCheckout()` 现在写入 `expires_at`（provider TTL + grace）；新增 `opennodeSweep.ts`，按 provider 的 `paid`、`expired`、`failed` 状态结算或释放；`underpaid` 转 `review` 等人工处理，不再自动释放。它在 `worker.ts` 的定时任务中运行。旧的无 `expires_at` 行按 `created_at` 回退处理。新增适配器与 sweep 单测；实际释放路径复用已有的 reservation release 集成覆盖。

### 3. 魔法链接可重放，且可当作会话 cookie（P1，已修复）

状态：已批准并修复。新增 `migrations/0051_customer_login_nonces.sql`；登录 token 只携带 nonce，兑换时用 `UPDATE … RETURNING` 原子消费；magic 与 session 分别使用 `customer-magic:` / `customer-session:` 密钥域。旧登录链接和旧会话 cookie 会失效一次。新增 `customer.test.ts`，覆盖单次兑换、登录 token 不能当 session、正常 session 可用。

### 4. 约 49 个不同商品的购物车触发 D1 参数上限（P1，已修复）

状态：已批准并修复。`reserveInventory()` 的库存检查改为两个 JSON 数组绑定（products / variants），每单固定 6 个参数，不再随商品数量增长；仍保留单条 `INSERT … SELECT` 的原子性。`test/integration/reservations.mjs` 新增 50 个不同 product 的用例，`npm run verify` 的 D1 集成门禁通过。

### 5. CSV 导出存在公式注入（P2，已修复）

状态：已批准并修复。新增 `src/features/orders/csv.ts`，对 `= + - @`、制表符和回车开头的字段加单引号前缀，再按普通规则处理逗号/引号/换行；`export.csv.ts` 改用该函数。新增 `csv.test.ts` 覆盖普通值、引号、公式前缀和 CR。

### 6. Windows 兼容残留（P3，已修复，Windows 未实机验证）

状态：已批准并修复。`vitest.config.ts` 的 alias 改用 `fileURLToPath()`；`deploy.mjs`、`verify-theme.mjs`、`backfill-public-ids.mjs` 在 Windows 下使用 `npx.cmd` 并启用 shell；`verify-theme` 的 node 步骤改用 `process.execPath` 且不启用 shell，避免路径含空格被拆分。Linux 上的 `astro check` 与 scripts 测试通过；未在 Windows 实机运行。

## 产品决策

### 7. 单包裹还是多包裹履约（已决定：方案 B）

状态：已选方案 B，方案 A 作为单包裹兼容模式保留。v1 范围、迁移阶段和仍待确认的产品问题已写入 `docs/fulfillment-multi-shipment.md`。实现已完成（`09adf47`）；2026-12-10 修复了 C-F1、order-level partial 标签等 P1，详见 `docs/review-2026-12-09.md`。

## 发布与收尾

### 8. 远端 D1 迁移（部署前必须，暂不执行）

`0048_normalize_order_emails.sql` 到 `0060_click_drop_sync_rotation.sql` 尚未应用到远程 D1。

执行：`npm run db:migrate:remote`（已改为 guarded wrapper，`migrations/DO-NOT-APPLY` 存在时会拒绝）。这不是代码修改，需要明确批准后才能运行。当前决定：暂不执行，部署时按顺序应用 0048–0060。C-F1 已在本批修复，因此修复后的 0052–0056 可以一起应用；`0055` 必须先于产品编辑 CAS 的代码部署，`0056` 必须先于 C&D terminal 状态的代码部署，`0057` 必须先于退款事件重试的代码部署，`0058` 必须先于 C&D uncertain 标记的代码部署，`0059` 必须先于 outbox 退避的代码部署，`0060` 必须先于 C&D 同步轮转/退避的代码部署。`bash test/integration/migration-upgrade.sh` 已在本地演练“已有数据的库升级”，首次部署步骤见 README 的 Database migrations 一节。

### 9. P1–P3 评审修复已提交并合并（完成）

状态：2026-12-10 的修复按语义提交落到 `feat/multi-shipment`，PR #18 已合并到 `main`（`db4ed74`）并 push；Verify workflow 在 `db4ed74` 上通过。2026-12-13 重审的 11 个 P2 已修，20 个 P3 已修、1 个接受，见本节顶部。修复提交在 `fix/review-p2-p3` 并已 push；PR #20 已创建，等待合并。未部署、未执行远程迁移。

### 10. 过期资料与分支清理（部分处理）

- `docs/fork-review-2026-12-07.md`、`docs/pr-review-2026-12-07.md` 基于 `c964bf74`，其中多数 Wave 1/2 项已经合并，继续保留可能误导。
- 23 个旧 `merge/pr-*` worktree 已清理，当前只有主 worktree。
- `chore/post-merge-wrap-up` 已通过 PR #19 合入 `main`，`create-minshop` 升到 0.3.0。
- 远端 `fix/lockfile-registry` 仍保留，未合并。

状态：保留三份历史评审文档。PR #20 合并后删除 `fix/review-p2-p3`；`chore/post-merge-wrap-up` 可清理。
