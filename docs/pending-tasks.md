# 待办与缺陷清单（2026-12-09）

来源：2026-12-07 的 fork/PR 评审报告，已对照当前 `main` 复核；另含履约产品决策、部署和仓库收尾事项。

处理方式：逐项确认后修复。未确认的条目不改代码。

## 2026-12-10 P1 修复批次

`docs/review-2026-12-09.md` 的 7 个 P1 已修复并通过完整 `npm run verify`，逐项修复与回归证据见该报告的“P1 修复状态”。3.2-3、4.1-2、4.2-2、B-F2 随本批关闭。

P2 也已在 2026-12-10 全部处理，详见报告的“P2 处理结果”：A1-2、A1-3、A2-4、A2-5、2.3-1、2.3-2、3.2-2、4.2-1、5.2-2、5.2-3 修复；A2-3、B-F1 接受；B-F2、3.2-3、4.1-2、4.2-2 随 P1 关闭。完整 `npm run verify` 通过。

接受的风险：SumUp Checkout webhook 官方没有签名，匿名请求仍可触发一次 API 复核；管理员恢复码一次性但不过期，改密即清除。部署前注意：A2-1 只覆盖修复后新产生的 Stripe hold；历史无 pending marker 的废弃 reservation 仍需手工检查。

P3 同日处理 62/62：57 项修复、5 项接受，逐项见 `docs/review-2026-12-09.md` 的“P3 处理结果”。第四批补了 purchased label 本地退款、reship 通知复活、0052/0053 部分应用守卫、迁移哈希基线、cron 15s 超时、C&D 申报字段/重量/格式 band、C&D deleted-order terminal；随后补了 C&D 原产国 ISO-3 转换、已有数据库的迁移升级演练和 `css-what` override。完整 `npm run verify` 通过（136 文件 / 1406 测试）。

残留：生产 audit 已归零（`css-what` 通过 `overrides` 升到 8.1.0）；完整依赖树也已归零：`miniflare` 升到 5.20261208.0，14 个使用 Miniflare 的测试文件改到新的 `workers[].config` API，公共 fixture 在 `test/helpers/miniflare.ts`；`wrangler` 升到 4.173.0。sharp/ws/undici override 已移除，只保留 css-what。4.2-4 的原产国编码已在 C&D 适配器转成 ISO-3，未知值不发送；C&D live API 的字段要求仍需真实订单验证。等 `svgo` 升级到依赖 `css-select 7` 后可移除 css-what override。

2026-12-10 工具链：Node 支持线从 22 升到 26。`.nvmrc`、verify/publish workflows、AGENTS/README/CONTRIBUTING、根 `engines` 和 `create-minshop` 的 `engines`/门槛已同步；完整 `npm run verify` 在 Node 26.13.0 通过（136 文件 / 1406 测试），日志 `/tmp/opencode/minshop-verify-node26-final.log`。`create-minshop` 仍是 0.2.0，发布时按 breaking change 升版本。

## 缺陷

### 1. OpenNode webhook 被 origin guard 拒绝（P1，已修复）

状态：已批准并修复。`/api/webhook` 与 `/api/webhook/*` 的 POST 不再要求 `Origin`；新增 formOrigin 单测，覆盖 webhook、伪造的 webhook-lookalike，以及原有能力支付路径。

`src/features/auth/formOrigin.ts:29` 只豁免 `/pay/otk_*`。OpenNode 按官方方式发送 `application/x-www-form-urlencoded`，通常不带 `Origin`，请求在 `src/middleware.ts:318` 就被 403，永远到不了 `src/pages/api/webhook/[provider].ts` 的验签和结算。

修复：把 `/api/webhook` 和 `/api/webhook/*` 加入 form-origin 豁免；真正的门禁保持为 provider 验签。补 `formOrigin` 单测，覆盖 OpenNode 的 form POST 无 `Origin` 应放行、其他 form POST 仍拒绝。

### 2. OpenNode 废弃结账不释放库存（P1，已修复）

状态：已批准并修复。`createCheckout()` 现在写入 `expires_at`（provider TTL + grace）；新增 `opennodeSweep.ts`，按 provider 的 `paid`、`expired`、`failed`、`underpaid` 状态结算或释放，并在 `worker.ts` 的定时任务中运行。旧的无 `expires_at` 行按 `created_at` 回退处理。新增适配器与 sweep 单测；实际释放路径复用已有的 reservation release 集成覆盖。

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

`0048_normalize_order_emails.sql` 到 `0056_click_drop_sync_dead.sql` 尚未应用到远程 D1。

执行：`npm run db:migrate:remote`。这不是代码修改，需要明确批准后才能运行。当前决定：暂不执行，部署时按顺序应用 0048–0056。C-F1 已在本批修复，因此修复后的 0052–0056 可以一起应用；`0055` 必须先于产品编辑 CAS 的代码部署，`0056` 必须先于 C&D terminal 状态的代码部署。`bash test/integration/migration-upgrade.sh` 已在本地演练“已有数据的库升级”，首次部署步骤见 README 的 Database migrations 一节。

### 9. 当前工作区未提交（P1–P3 评审修复）

状态：2026-12-10 的 P1/P2/P3 修复仍在工作区，未提交、未 push、未部署；当前有 162 个变更（125 modified、36 untracked、1 deleted）。此前 magic-link、webhook、OpenNode sweep 等批次已按语义提交并合并到本地 `main`；本轮修复需要单独按语义分组提交。

### 10. 过期资料与分支清理（部分处理）

- `docs/fork-review-2026-12-07.md`、`docs/pr-review-2026-12-07.md` 基于 `c964bf74`，其中多数 Wave 1/2 项已经合并，继续保留可能误导。
- 本地 `merge/pr-*` 分支和与 `main` 无独有提交的 `fix/*` 分支可以清理。

状态：保留三份历史评审文档。`fix/pending-tasks` 已合并到 `main` 并删除；`fix/astro-file-url`、`fix/zip-mime` 已删除；干净的 `merge/pr-*` worktree 和分支已删除。其余 23 个 worktree 有 staged 变更，未强制删除，对应分支保留。
