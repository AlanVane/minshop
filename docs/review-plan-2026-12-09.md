# 评审工作计划

日期：2026-12-09
来源：`docs/review-risk-map.md`
目标：把 282 个提交的高风险面收敛成可执行、可验收的评审批次，不重读历史。

## 基线与范围

- 评审目标：`d8c7b7a` 加上当前暂存的 49 个多包裹履约文件（`+4488/-338`）。
- 已评审：簇 8（暂存的多包裹改动）。P0/P1 已修，`npm run verify` 绿。不重复深审，只核对其与簇 3、4、5 的重叠面。
- 纳入：高风险簇 1 到 7 全部；中风险只做自动门禁和抽查；低风险跳过。
- 不纳入：初始提交逐行审阅、文档/测试/主题/i18n/样式深审、依赖升级的模型审阅、远程迁移和部署执行。

## 与风险图推荐顺序的差异

1. 先冻结基线。当前 49 个文件处于 staged 状态。直接审 HEAD 会漏掉 shipments 代码，而簇 4/5 的 `labelStore` 已被这批改动重写，文件行号和结论都会漂移。阶段 0 先提交到本地，记录 SHA。
2. 补上风险图推荐顺序漏掉的两个面：簇 3 的 outbox 与 public-ID 边界，簇 5 的运输适配器与 customs。前者只在“deployment and cron”里被隐含提到，后者没有进入推荐顺序。
3. 现状审计与 diff 审阅分开。现状审计回答“今天的代码是否守住不变量”；diff 审阅回答“这些提交有没有把原来的守卫改掉”。两者不能互相替代。
4. P0 立即停线修复并补回归测试；P1 按簇批量修；P2/P3 写入 `docs/pending-tasks.md`。

## 簇与阶段映射

|  簇 | 主题                     | 阶段     | 状态         |
| --: | ------------------------ | -------- | ------------ |
|   1 | 基础设施与部署           | 3.2      | 待审         |
|   2 | 退款账本与资金           | 1A1, 2.1 | 待审         |
|   3 | outbox、public ID、purge | 2.3, 3.2 | 待审（补充） |
|   4 | 标签状态机               | 1C, 2.2  | 待审         |
|   5 | 运输适配器与 customs     | 4        | 待审（补充） |
|   6 | 支付扩展与 webhook       | 1A2, 2.1 | 待审         |
|   7 | 认证与客户身份           | 1B, 3.1  | 待审         |
|   8 | 多包裹履约（暂存）       | 0        | 已审，待提交 |

## 阶段 0：冻结评审基线

动作：

- 确认暂存 diff 就是已评审的簇 8，记录 `git diff --cached --stat`。
- 记录一次 `npm run verify` 的结果作为基线证据。它不构成 money/concurrency 的证明。
- 把暂存改动提交到本地分支 `feat/multi-shipment`（`main` 受保护，不直接提交），语义提交，不 push。优先拆分：履约功能、i18n、测试、文档；拆分成本高时允许一个提交，但要在报告里注明。
- 记录 `REVIEW_BASE=$(git rev-parse HEAD)`，确保工作区干净。

验收：`git status --short` 为空；`REVIEW_BASE` 写入评审报告；`npm run verify` 输出留档。

## 阶段 1：现状高风险审计

在 `REVIEW_BASE` 上审当前代码，不追提交。四条 lane 只读，不改代码，结论汇总到同一份报告。评审使用独立模型，不复用实现会话；同一簇的测试断言要一起读，绿色测试可能掩盖错误的不变量。报告由协调者持有，lane 只回传 findings，避免并发写同一文件。

Lane A1，退款与结算。

- 文件：`src/features/refunds/{db,sync,notify}.ts`、`src/pages/api/admin/refunds.ts`、`src/features/orders/{recordWebhook,db}.ts`。
- 检查：退款幂等；`provider_refunded_cents` 绝对值与 `external_refunded_cents` 增量的写入点；并发退款；超额退款复核；void/reverse；provider sync；净收入不为负；重复结算；退款守卫。
- 关键不变量：`refunded_cents = provider_refunded_cents + external_refunded_cents`，任何路径不能让净收入为负。

Lane A2，支付适配器与 webhook。

- 文件：`src/features/payments/*`、`src/pages/api/webhook/*`、`src/pages/api/checkout.ts`。
- 检查：各适配器的验签与 origin 规则；幂等键；废弃结账清扫；失败、少付、过期 charge 的释放路径；退款入口；Lightning 以节点查询为准而不是 webhook。
- 关键不变量：webhook 只是不可信提示，结算以 provider 查询或验签结果为准。

Lane B，身份与门禁。

- 文件：`src/features/auth/*`、`src/middleware.ts`、`src/pages/admin/setup*`、`src/features/customers/*`。
- 检查：magic link 单次消费；magic 与 session 密钥域分离；generation fencing；cookie scope；rate limit；admin fail-closed；recovery code 窗口；member access 过期。
- 关键不变量：token 不能跨用途；生产环境无配置时 admin 必须关闭。

Lane C，履约状态机与 schema。

- 文件：`src/features/shipping/{labelStore,labels,labelProvider}.ts`、`src/features/shipments/*`、`src/features/orders/{fulfillmentLabels,reservationItems}.ts`、`migrations/0052` 到 `0054`。
- 检查：每包裹一个 active label；条件 claim；late success；uncertain；force discard；paid label 始终可见；projection 只由 `projection.ts` 写；迁移 additive 且回填幂等；pickup/digital 保持订单级路径。
- 关键不变量：`shipments` 是履约事实，`orders.tracking_*` 只是投影。

输出：`docs/review-2026-12-09.md` 每条 lane 一节。findings 表字段：ID、severity、file:line、触发条件、影响、复现或证据、建议修复、回归测试。P0/P1 必须有可执行复现或明确代码路径；没有证据的疑点标 P3 并说明。

## 阶段 2：最高金额风险的 diff 审阅

按风险图顺序：退款账本、标签状态机、outbox 与 public-ID。

2.1 退款账本与支付。

- 用 `git log --oneline -- src/features/refunds src/features/payments src/features/orders` 定位簇 2 和簇 6 的提交，逐段 `git diff`。
- 重点：绝对/增量两套字段的写入点；批量写入的原子性；Stripe webhook 与后台手动退款的交叉；over-refund review；void；失败/少付/过期 charge 的释放路径。
- 核对阶段 1 Lane A1/A2 的每个不变量是否在 diff 里被弱化。

2.2 标签状态机。

- diff 覆盖 `labelStore` 与 shipment 作用域改造。重点：主键从 order 改 shipment 后的 claim 条件；attempts 复制时机；claim token；late success 落库；force discard 是否可能丢钱；paid label 是否仍可见。

2.3 outbox 与 public-ID（补充项）。

- 文件：`src/features/email/outbox*.ts`、`src/features/ids/publicId.ts`、`src/pages/api/internal/cache-purge.ts`、`scripts/deploy.mjs` 的 purge 调用。
- 重点：claim 独占；retry/skip/dead 转换；idempotency key；行 ID 不跨应用边界；public ID 前缀与截断；cache purge 签名与失败策略。purge 只抽查。

验收：每条 diff 结论能回指阶段 1 的不变量；新增 finding 进入同一张表。

## 阶段 3：身份 diff 与部署/定时任务

3.1 身份 diff。按阶段 1 Lane B 的不变量核对簇 7 提交，重点单次 token、generation fencing、cookie scope、rate limit、recovery。

3.2 部署与 cron。

- 文件：`wrangler.jsonc`、`scripts/deploy.mjs`、`.github/workflows/*`、`src/worker.ts`、`src/pages/api/internal/cache-purge.ts`。
- 检查：迁移与 deploy 的顺序；D1 binding 解析；secret 占位符；CI 门禁是否真的会失败；setup wizard 的 bootstrap 窗口；`*/5` cron 的重叠与幂等；OpenNode sweep 与 outbox retry 的边界；cache purge 失败策略。
- 远程迁移 `0048` 到 `0054` 只审顺序和幂等，不执行。

两条 lane 可并行，互不写文件。

## 阶段 4：运输适配器、customs、C&D、pickup

- 适配器：Shippo、TGE、Click & Drop。支付适配器已在阶段 1 覆盖，这里只看运输相关。
- 检查：provider payload 字段完整；缺少 customs 字段时的行为；C&D create/sync 的幂等；pickup 走订单级路径；member access 只做抽查。
- 依赖阶段 1/2 的标签状态机结论。适配器不得绕过 `labelStore` 的条件写。

## 阶段 5：中风险抽查与自动门禁

| 面                   | 门禁                          | 抽查点                                |
| -------------------- | ----------------------------- | ------------------------------------- |
| 依赖（23）           | `npm audit`，lockfile diff    | 不做模型审                            |
| Admin UI（22）       | auth gate 覆盖 `/api/admin/*` | 破坏性操作确认、金额格式化            |
| Storefront（23）     | 构建与基线                    | cache header、cart/checkout           |
| Catalog（21）        | 单测与 D1 集成                | media 删除守卫、partial update、stock |
| Shipping/orders（5） | 只在触及 label 或 stock 时看  | 其余跳过                              |

每个面只记录“通过/不通过 + 证据命令”，不写长篇。

## 阶段 6：修复与复验

- P0：立即停线。一个修复者，补回归测试，跑该簇的 focused test，修完再继续。
- P1：按簇批量修。同一文件区域串行，避免并行写 `labelStore.ts` 或 `shipments/*`。
- P2/P3：写入 `docs/pending-tasks.md`，带决定（修/接受/延后）。
- 最终：所有写入者停止后跑一次 `npm run verify`；对 P0/P1 的原始复现再跑一遍，确认被挡住。
- 报告更新为“已关闭/残留风险”，不把绿色 verify 当作关闭依据。

## 交付物

- `docs/review-2026-12-09.md`：分簇结论、findings 表、证据、修复状态。
- `docs/pending-tasks.md`：P2/P3 与接受的风险。
- 回归测试：每个 P0/P1 一个，放在对应 feature 的 `*.test.ts` 或 `test/integration/`。
- 基线 SHA 与 `npm run verify` 输出记录。

完成标准：簇 1 到 7 都有结论；P0/P1 已修复并有回归测试，或明确记录接受；中风险门禁有证据；报告归档。簇 8 不重复审，只记录与 3/4/5 的重叠核对结果。

## 明确不做

- 不逐行审初始提交，只看当前代码。
- 不为文档、测试、主题、i18n、样式花模型时间。
- 不对依赖升级做模型审，只跑 `npm audit` 和 lockfile diff。
- 不把 `npm run verify` 绿当作 money/concurrency 的证明。
- 不重复深审簇 8，只核对它与簇 3/4/5 的重叠。
- 不执行 `db:migrate:remote`、deploy、push。

## 执行批次

1. 阶段 0，直接做。
2. 阶段 1 的 A1/A2/B/C 四条 lane 并行，只读；协调成本高时按 A1+B、A2+C 两批跑。
3. 阶段 2 的 2.1/2.2/2.3 串行，依赖阶段 1 结论。
4. 阶段 3 的 3.1/3.2 并行。
5. 阶段 4。
6. 阶段 5。
7. 阶段 6 收口。
