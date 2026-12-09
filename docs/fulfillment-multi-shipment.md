# 履约模型：一单一件包裹的现状与多包裹方案

日期：2026-12-09
状态：已选方案 B（2026-12-09），分阶段实现；方案 A 作为单包裹兼容模式保留
范围：订单履约、面单购买、发货邮件、后台订单展示与导出

## 一句话

当前系统假设：一笔订单 = 一个包裹 = 一个快递单号 = 全部商品一起发。这是数据库结构层面的假设，不是后台界面的限制。


## 决策：做 B，A 作为单包裹兼容模式（2026-12-09）

选择方案 B，但不是 A/B 双模型。B 是超集：一笔订单可以有一个或多个 shipment；单包裹订单就是只有一个 shipment 的订单。现有订单级 fulfill/tracking 接口保留为兼容门面，内部操作该订单唯一的 shipment。

原则：

- `shipments` 是唯一权威发货事实；`shipping_labels` 和 `shipping_label_attempts` 挂到 shipment。
- `orders.tracking_*` 和 `orders.fulfillment_status` 在迁移期是投影，由 shipment 在同一事务里派生，不反向写；最终是否删除投影另行决定。
- 不做按店铺切换 A/B 的模型开关；最多是 UI 是否展示多包裹操作。
- 不允许 `tracking_number_2` 或第二套事实来源。
- 退款、退货、丢件理赔 v1 仍按订单处理，后续再拆到 shipment。

### 子系统边界（2026-12-09）

多包裹履约是模块化单体里的一个子系统，不是独立部署：

- `src/features/shipments/` 拥有 shipments、shipment_items 和履约状态机；admin routes 是唯一写入口。
- storefront 不 import 该模块；顾客订单页如展示包裹，只读一个只读 projection。
- 面单继续走 `LabelProvider` port，邮件继续走 outbox port。
- 是否拆成独立服务，等出现多渠道共用履约、3PL/WMS、仓库独立应用或独立扩缩容需求时再评估。

### v1 范围

- 只覆盖 `delivery_method = 'shipping'` 的实体订单。pickup 和数字商品继续用订单级履约，不强行造 shipment。
- 新增 `shipments`，至少包含 `public_id`、`order_id`、`status`、`carrier`、`tracking_number`、`label_url`、`shipped_at`、`created_at`、`updated_at`。
- 新增 `shipment_items`：`order_item_id` + `quantity`；只允许按订单行拆数量，不允许跨订单合箱。
- 每个 shipment 最多一张当前有效面单；当前面单记录和尝试历史从 order 维度改为 shipment 维度。
- 后台订单详情显示 shipments 列表、已发/未发数量；单包裹店铺保留一键“全部发货”。
- 订单状态新增部分发货语义（例如 `partially_fulfilled` 派生值），列表、筛选和 CSV 都读派生值。
- 发货邮件 v1 每个 shipment 一封；如果实现前决定合并，再做短窗口合并，不要在数据模型里假设只发一封。
- 不实现跨订单合箱、包裹级退款、包裹级退货、第三方 WMS 同步。

### 分阶段

1. 模型与迁移：新增 `shipments`、`shipment_items`，把面单和尝试历史迁到 shipment，老订单回填“一单一个 shipment”，订单级字段开始由 shipment 派生。此阶段不改后台交互，单包裹行为不变。
2. 单包裹兼容：后台现有手动发货和买面单流程自动创建或使用唯一 shipment；现有测试保持全绿。这一步完成后，方案 A 的行为已经跑在 B 的模型上。
3. 多包裹：后台创建 shipment、分配订单行和数量、逐包裹买面单或填 tracking、部分发货状态、按包裹邮件和 CSV 明细。
4. 扩展：包裹级退款/退货、丢件重发、跨订单合箱，仅在出现明确需求后做。

### 迁移要点

- 每个已有订单回填一个 shipment；有 tracking/面单的订单复制到该 shipment，状态为 shipped/fulfilled。
- `shipping_labels` 和 `shipping_label_attempts` 改为指向 shipment；旧的 order 维度字段只作为迁移期查询便利，不能成为第二套事实。
- `orders.tracking_*` / `fulfillment_status` 继续保留，但只作为投影；所有写入集中到一个函数，确保 shipment 和投影在同一 batch。
- 订单级旧读路径（邮件、列表、CSV、Click & Drop）先改读派生投影或 shipment，确认无遗漏后再考虑删除投影。
- 迁移必须可重复、可回滚；先在本地 D1 集成和老订单回填测试上验证，再应用远程。

### v1 前仍需确认

- pickup 和数字订单是永远保持在 order 级，还是未来也进入 fulfillment unit。
- 部分发货在订单列表和 CSV 里的具体形状：一行一个订单，还是按 shipment 展开。
- 发货邮件每个 shipment 一封，还是短窗口合并。
- 退款/退货 v1 是否接受继续按订单处理。

## 当前模型

| 位置 | 现在的含义 |
|---|---|
| `shipping_labels.order_id` | 主键。一笔订单最多只有一条当前有效面单记录 |
| `shipping_label_attempts` | 追加式历史。记录买过、退过、失败过的面单尝试，主要服务于涉及钱的结果 |
| `orders.fulfillment_status` | 订单级状态，只有 `unfulfilled` / `fulfilled` |
| `orders.tracking_carrier`、`tracking_number`、`label_url`、`fulfilled_at` | 订单级发货事实，只有一份 |
| `orders.delivery_method` | `pickup` / `shipping` / `unknown`，决定是否需要买面单 |

写入和读取路径：

- 买面单成功后，`src/features/shipping/labelStore.ts` 在一个 batch 里更新面单记录、订单的 `tracking_*` 和 `fulfillment_status`，并排入发货邮件。
- 后台手动标记发货时，`src/features/orders/db.ts` 的 `fulfillOrder()` 直接写订单级 `tracking_*` 和 `fulfilled`；`unfulfillOrder()` 会清空这些字段。它和买面单路径有并发守卫，但写的仍然是同一组订单字段。
- 顾客的发货邮件在 `src/features/email/orderConfirmation.ts` 读取 `order.tracking_carrier` / `order.tracking_number`。
- 后台订单列表、详情和 CSV 导出读取订单级 `fulfillment_status` 与 `tracking_*`。

所以订单级字段是给展示和邮件用的投影，权威数据在面单记录和面单尝试历史里。当前投影只能表达“一个包裹”。

## 现在能做什么

- 一笔订单买一张当前有效面单。
- 面单失败、退款或重试时，`shipping_label_attempts` 保留历史，不会把之前那笔钱悄悄覆盖掉。
- 不买面单，手动填一个承运商和单号，把整单标记为已发货。
- 区分 pickup 和 shipping；pickup 订单不需要面单。
- 顾客收到一封发货邮件，里面有一个追踪号。

## 现在做不到什么

这些是真实存在的业务场景，不是“模型不够优雅”：

- 一个订单里有一件超尺寸商品，必须分两个箱子发。
- 两个仓库分别发同一订单的不同商品。
- 先发现货，缺货的下周补发，顾客应该收到两个不同的单号。
- 五件商品先发两件，后台应该显示“已发 2 / 5”，而不是整单“已发货”。
- 一个包裹丢了，只重发其中一部分。
- 按包裹给顾客发不同的发货邮件，或按包裹处理退货。

## 方案 A：不改模型（仅作为单包裹兼容基线）

在注释或文档里明确：

- 当前是一单一件包裹，`orders.tracking_*` 是订单级投影。
- 不要为了“先支持两个单号”去加 `tracking_number_2` 这类列，那会制造两个事实来源。
- 真要做拆单时，下一步是引入 `shipments` 表，而不是继续往 `orders` 上加列。
- 可以补一个测试或注释，说明订单级 `tracking_*` 的写入口只有买面单和手动标记发货两条，且两者有并发守卫。

这个方案风险最低，不改 schema、不改后台、不改邮件。它只防止以后有人打补丁，不会让拆单真的可用。

适合：当前店铺就是一单一箱，或者多包裹只是理论上的可能性。

## 方案 B：引入 shipments，真正支持多包裹（已选）

核心变化：

- 新增 `shipments` 表，一笔订单可以有多条包裹记录。每条有自己的状态、承运商、单号、面单和发货时间。
- 如果要按数量拆，新增 `shipment_items`，记录每个包裹装了哪些订单行、各装多少。
- `shipping_labels` 从挂 `order_id` 改成挂 `shipment_id`；`shipping_label_attempts` 也跟着指到具体包裹或面单。
- `orders.fulfillment_status` 从手写状态变成派生值：所有包裹都发了才算整单 fulfilled；订单列表需要能显示“部分发货”。
- 后台要能创建包裹、选择商品和数量、为每个包裹买面单、查看每个包裹的追踪号。
- 顾客可能收到多封发货邮件，每封对应一个包裹。
- 老订单需要迁移：已经买过面单或填过 tracking 的订单，回填成第一个 shipment；旧的 `orders.tracking_*` 可以先保留为投影，再决定是否删除。

这不是加一列，是换模型。它还会带出下面这些产品问题。

## 方案 B 的产品问题与 v1 取舍

- 拆单粒度：v1 允许按订单行拆数量；同一订单行可以跨 shipment，但不做跨订单合箱。
- 合箱：v1 不支持，一个 shipment 只属于一个订单。
- 一个包裹多张面单：v1 每个 shipment 最多一张当前有效面单。
- 部分发货显示：v1 需要部分发货状态；订单列表和 CSV 的具体形状待定。
- 邮件节奏：v1 每个 shipment 一封；是否改为短窗口合并，实现前再定。
- 数字商品和 pickup：v1 继续订单级履约；长期是否进入 fulfillment unit 待定。
- 退款和退货：v1 仍按订单处理；包裹级退款/退货后续再做。
- 承运商和面单服务：v1 每个 shipment 可有自己的 carrier；是否允许不同 LabelProvider 待定。
- 已发货后取消：v1 仍以订单级退款/取消为主；包裹级回退后续再做。

## 交付策略

- 阶段 1 和 2 先把模型和单包裹兼容跑通，这两步不改变现有店铺的界面和行为。
- 阶段 3 的多包裹入口只在阶段 1-2 稳定后开启；没有真实多包裹订单时，可以先保留单包裹入口。
- 跨订单合箱、包裹级退款/退货属于阶段 4，不因为“以后可能”提前做。
- 任何阶段都不能让订单级投影和 shipment 权威数据互相反写。

## 新会话实现入口（阶段 1）

- 迁移编号从 `0052` 开始（`0050` 和 `0051` 已被占用）。
- 第一批只做 schema + backfill + 投影写入：`shipments`、`shipment_items`、`shipping_labels` / `shipping_label_attempts` 的 `shipment_id`，以及旧订单“一单一个 shipment”的回填。
- 不改后台 UI。现有 `fulfillOrder()` / `labelStore` 内部改为操作该订单唯一的 shipment；`orders.tracking_*` 继续作为投影写入。
- 先补 D1 集成：迁移可重复、老订单回填、单包裹买面单、手动发货、退款和邮件行为保持不变。
- 关键入口：`src/features/orders/db.ts`、`src/features/shipping/labelStore.ts`、`src/features/shipping/labelProvider.ts`、`src/features/email/orderConfirmation.ts`、`src/pages/admin/orders/[id].astro`、`src/pages/admin/orders/export.csv.ts`。

## 相关文件

- `migrations/0008_fulfillment.sql`：订单级 `fulfillment_status`、`tracking_*` 的来源。
- `migrations/0034_shipping_labels.sql`：`shipping_labels.order_id` 主键，一单一条当前面单。
- `migrations/0038_shipping_label_attempt_history.sql`：面单尝试历史。
- `src/features/shipping/labelStore.ts`：买面单、写 tracking、标记 fulfilled、排发货邮件。
- `src/features/orders/db.ts`：`fulfillOrder()`、`unfulfillOrder()`，手动发货路径。
- `src/features/email/orderConfirmation.ts`：发货邮件读取订单级 tracking。
- `src/pages/admin/orders/index.astro`：订单列表的 fulfillment 状态。
- `src/pages/admin/orders/[id].astro`：订单详情与面单操作。
- `src/pages/admin/orders/export.csv.ts`：CSV 导出 tracking 与 fulfillment。

## 决策记录

- [x] 选择方案 B，并让方案 A 成为单包裹兼容模式。
- [x] v1 范围：实体 shipping 订单；`shipments` + `shipment_items`；按订单行拆数量；不跨订单合箱。
- [ ] 确定 pickup/数字订单的长期模型。
- [ ] 确定部分发货的列表/CSV 形状和邮件节奏。
- [x] 写 migration 与老订单回填实现。
- [x] 实现后台、邮件、CSV 的展示变化。

## 实现状态（2026-12-09）

阶段 1 到 3 已实现，`npm run verify` 通过：

- `migrations/0052_shipments.sql` 到 `0054_shipment_projection.sql`：shipments、shipment_items、面单迁移、订单投影、老订单回填。
- `src/features/shipments/`：数据访问、纯状态派生、分配校验、唯一投影写入。
- `src/features/shipping/labelStore.ts`：面单状态机改为 shipment 维度，旧供应商 `shipment_id` 改名 `provider_shipment_id`。
- 后台订单详情显示包裹、已发/总量、创建包裹入口；每个包裹有独立页面购买面单或填写 tracking。
- 发货邮件每个 shipment 一封（`order-shipped:<shp_id>`）；列表和 CSV 读派生状态，CSV 一行一单并附加包裹摘要列。
- 单包裹店铺保留原有“一键发货/买面单”路径。

v1 采用的产品默认：

- CSV 一行一单，附加 `shipments`、`shipped units`、`total units`、`all tracking numbers`。
- 发货邮件每个 shipment 一封；短窗口合并以后再做。
- pickup 和数字订单保持订单级履约。
- 退款/退货仍按订单处理。
- Click & Drop 只支持单包裹订单；多包裹订单在包裹页处理。
