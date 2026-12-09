# 履约模型：一单一件包裹的现状与多包裹方案

日期：2026-12-09
状态：待决策，未实现
范围：订单履约、面单购买、发货邮件、后台订单展示与导出

## 一句话

当前系统假设：一笔订单 = 一个包裹 = 一个快递单号 = 全部商品一起发。这是数据库结构层面的假设，不是后台界面的限制。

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

## 方案 A：把约定写清楚，不改模型

在注释或文档里明确：

- 当前是一单一件包裹，`orders.tracking_*` 是订单级投影。
- 不要为了“先支持两个单号”去加 `tracking_number_2` 这类列，那会制造两个事实来源。
- 真要做拆单时，下一步是引入 `shipments` 表，而不是继续往 `orders` 上加列。
- 可以补一个测试或注释，说明订单级 `tracking_*` 的写入口只有买面单和手动标记发货两条，且两者有并发守卫。

这个方案风险最低，不改 schema、不改后台、不改邮件。它只防止以后有人打补丁，不会让拆单真的可用。

适合：当前店铺就是一单一箱，或者多包裹只是理论上的可能性。

## 方案 B：引入 shipments，真正支持多包裹

核心变化：

- 新增 `shipments` 表，一笔订单可以有多条包裹记录。每条有自己的状态、承运商、单号、面单和发货时间。
- 如果要按数量拆，新增 `shipment_items`，记录每个包裹装了哪些订单行、各装多少。
- `shipping_labels` 从挂 `order_id` 改成挂 `shipment_id`；`shipping_label_attempts` 也跟着指到具体包裹或面单。
- `orders.fulfillment_status` 从手写状态变成派生值：所有包裹都发了才算整单 fulfilled；订单列表需要能显示“部分发货”。
- 后台要能创建包裹、选择商品和数量、为每个包裹买面单、查看每个包裹的追踪号。
- 顾客可能收到多封发货邮件，每封对应一个包裹。
- 老订单需要迁移：已经买过面单或填过 tracking 的订单，回填成第一个 shipment；旧的 `orders.tracking_*` 可以先保留为投影，再决定是否删除。

这不是加一列，是换模型。它还会带出下面这些产品问题。

## 做方案 B 之前要先定的产品问题

- 拆单粒度：只能按整行拆，还是允许同一商品行拆数量？
- 合箱：一个包裹能不能包含多个订单的商品？当前模型完全不支持，未来要不要支持？
- 一个包裹多张面单：一个箱子贴两张单，还是每个包裹只允许一张当前有效面单？
- 部分发货的显示：订单列表、筛选、排序、CSV 导出怎么表达“2 of 5 shipped”？
- 邮件节奏：每发一个包裹就发一封，还是合并一段时间内的包裹发一封？
- 数字商品和 pickup：数字订单没有包裹，`fulfilled` 怎么定义？pickup 订单怎么和 shipment 模型共存？
- 退款和退货：钱仍然是订单级的，但退货、重发、丢件理赔要不要指到具体包裹？
- 承运商和面单服务：允不允许不同包裹用不同承运商或不同 LabelProvider？
- 已发货后再取消：一个包裹取消或退款后，整单状态怎么回退？

## 建议与触发条件

- 如果没有明确的多仓、缺货补发、超尺寸分箱需求，先选方案 A，把假设写清楚，等真实需求出现再上 B。
- 如果已经有商户明确需要两个同时有效的追踪号，或者需要按数量部分发货，就直接规划方案 B，不要先用“多存几个单号”打补丁。
- `shipping_label_attempts` 已经解决了“面单买错、退款、重试”的历史问题，所以当前真正的缺口是“多个有效包裹”，不是“面单历史”。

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

- [ ] 选择方案 A 或方案 B。
- [ ] 如果选 B，先回答上面的产品问题。
- [ ] 如果选 B，确定 migration 与老订单回填方案。
- [ ] 如果选 B，确定后台、邮件、CSV 的展示变化。
