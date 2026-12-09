# 待办与缺陷清单（2026-12-09）

来源：2026-12-07 的 fork/PR 评审报告，已对照当前 `main` 复核；另含履约产品决策、部署和仓库收尾事项。

处理方式：逐项确认后修复。未确认的条目不改代码。

## 缺陷

### 1. OpenNode webhook 被 origin guard 拒绝（P1，已修复）

状态：已批准并修复。`/api/webhook` 与 `/api/webhook/*` 的 POST 不再要求 `Origin`；新增 formOrigin 单测，覆盖 webhook、伪造的 webhook-lookalike，以及原有能力支付路径。

`src/features/auth/formOrigin.ts:29` 只豁免 `/pay/otk_*`。OpenNode 按官方方式发送 `application/x-www-form-urlencoded`，通常不带 `Origin`，请求在 `src/middleware.ts:318` 就被 403，永远到不了 `src/pages/api/webhook/[provider].ts` 的验签和结算。

修复：把 `/api/webhook` 和 `/api/webhook/*` 加入 form-origin 豁免；真正的门禁保持为 provider 验签。补 `formOrigin` 单测，覆盖 OpenNode 的 form POST 无 `Origin` 应放行、其他 form POST 仍拒绝。

### 2. OpenNode 废弃结账不释放库存（P1，已修复）

状态：已批准并修复。`createCheckout()` 现在写入 `expires_at`（provider TTL + grace）；新增 `opennodeSweep.ts`，按 provider 的 `paid`/`expired` 状态结算或释放，并在 `worker.ts` 的定时任务中运行。旧的无 `expires_at` 行按 `created_at` 回退处理。新增适配器与 sweep 单测；实际释放路径复用已有的 reservation release 集成覆盖。

### 3. 魔法链接可重放，且可当作会话 cookie（P1，已修复）

状态：已批准并修复。新增 `migrations/0051_customer_login_nonces.sql`；登录 token 只携带 nonce，兑换时用 `UPDATE … RETURNING` 原子消费；magic 与 session 分别使用 `customer-magic:` / `customer-session:` 密钥域。旧登录链接和旧会话 cookie 会失效一次。新增 `customer.test.ts`，覆盖单次兑换、登录 token 不能当 session、正常 session 可用。

### 4. 约 49 个不同商品的购物车触发 D1 参数上限（P1，已修复）

状态：已批准并修复。`reserveInventory()` 的库存检查改为两个 JSON 数组绑定（products / variants），每单固定 6 个参数，不再随商品数量增长；仍保留单条 `INSERT … SELECT` 的原子性。`test/integration/reservations.mjs` 新增 50 个不同 product 的用例，`npm run verify` 的 D1 集成门禁通过。

### 5. CSV 导出存在公式注入（P2，已修复）

状态：已批准并修复。新增 `src/features/orders/csv.ts`，对 `= + - @`、制表符和回车开头的字段加单引号前缀，再按普通规则处理逗号/引号/换行；`export.csv.ts` 改用该函数。新增 `csv.test.ts` 覆盖普通值、引号、公式前缀和 CR。

### 6. Windows 兼容残留（P3，已修复）

状态：已批准并修复。`vitest.config.ts` 的 alias 改用 `fileURLToPath()`；`deploy.mjs`、`verify-theme.mjs`、`backfill-public-ids.mjs` 在 Windows 下使用 `npx.cmd` 并启用 shell，`verify-theme` 的 node 步骤改用 `process.execPath`。`astro check` 与 scripts 测试通过。

## 产品决策

### 7. 单包裹还是多包裹履约（待决策，暂不决定）

`docs/fulfillment-multi-shipment.md` 仍标记为“待决策，未实现”。

- 方案 A：保持一单一件包裹，只把假设写进文档和代码注释；当前注释已经补过，基本可关闭。
- 方案 B：引入 `shipments` / `shipment_items`，支持部分发货、多单号、按包裹邮件。

建议：没有真实的多仓、缺货补发或超尺寸分箱需求时选 A，并勾掉该文档的决策项；有需求再单独排期 B。当前决定：暂不决定，保持现状。

## 发布与收尾

### 8. 远端 D1 迁移（部署前必须，暂不执行）

`0048_normalize_order_emails.sql`、`0049_order_snapshot_issues.sql`、`0050_query_indexes.sql`、`0051_customer_login_nonces.sql` 尚未应用到远程 D1。

执行：`npm run db:migrate:remote`。这不是代码修改，需要明确批准后才能运行。当前决定：暂不执行，部署时再应用 0048–0051。

### 9. 当前工作区未提交（已完成）

状态：已按语义拆分提交到本地分支 `fix/pending-tasks`，未 push。提交包括 magic-link、webhook、OpenNode sweep、购物车参数、CSV、Windows、索引、产品货币、后台快照、未使用参数和本文档。

### 10. 过期资料与分支清理（可选，已跳过）

- `docs/fork-review-2026-12-07.md`、`docs/pr-review-2026-12-07.md` 基于 `c964bf74`，其中多数 Wave 1/2 项已经合并，继续保留可能误导。
- 本地 `merge/pr-*` 分支和与 `main` 无独有提交的 `fix/*` 分支可以清理。

当前决定：保留全部历史评审文档、worktree 和分支，不做清理。
