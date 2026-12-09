# 待办清单（2026-12-09）

这里只记录还没做的容易任务。本次系列已完成的修复见 `git log`；履约模型的大改动单独记录在 `docs/fulfillment-multi-shipment.md`，状态是待决策、未实现。

## 待办

- [ ] 清掉 `verify` 的两个 hint。工作量 S。
  `create-minshop/src/scaffold.js` 里 `readdirSync` 未使用；`memberLoginRedirect()` 的 `requestUrl` 参数未使用，4 个调用点一起改。零行为变化，`astro check` 会从 2 hints 变成 0。

- [ ] 补两个查询索引，一个迁移。工作量 S。
  `order_inventory_exceptions(order_id)`：后台订单详情的异常列表现在按订单扫全表。
  `product_images(image_key)`：媒体删除前的引用检查按 `image_key` 查，没有索引。
  可选再加 `products(image_key)`，但产品表通常不大，收益低。

- [ ] 后台快照问题的两个小打磨。工作量 S。
  订单列表和详情现在直接显示 `stripe` / `pending_payment` 原始代码，可以加映射和四语言文案，未知值回退原文。
  `resolved_by` 现在实际是 null：API 读 `form.get('_admin')`，但页面没有这个字段。可以在表单里加 `Astro.locals.adminEmail ?? ''`，或在 API 里用 `locals.adminEmail ?? 'admin'`。退款操作的 `admin` 也是同样情况。

- [ ] 把履约文档链接到代码注释。工作量 S。
  在 `labelStore.ts` 和 `fulfillOrder()` 的注释里指向 `docs/fulfillment-multi-shipment.md`，明确“一单一件包裹、不要加第二个 tracking 列”。纯文档，防止以后有人打补丁。

- [ ] 给 `products.related_ids` 补缓存语义。工作量 S/M。
  现在注释说 “precomputed”，但没说过期时间。可以加一个 `related_ids_at` 列，在 `setRelatedIds` 时写 `datetime('now')`；或者只把“这是缓存、可能过期”写清楚。前者多一个迁移，后者只改注释。

- [ ] 把 `products.currency` 的写入也收掉。工作量 M。
  上次只停了读，后台表单和 MCP 创建还在写这个 denormalized 列。可以从 `ProductInput`、`parseProductForm`、MCP `create_product` 和数据库 insert/update 里删掉，保留列做兼容。会碰几处测试和 MCP 工具，所以算 M。

- [ ] 统一 `member_access_codes.expires_at` 的存量格式。工作量 S，需要先确认语义。
  旧的 `YYYY-MM-DDTHH:MM` 行现在靠 `datetime()` 读取，能工作但存储不统一。可以加迁移规范成 SQLite UTC；代价是旧码的实际到期时刻会被重新解释，因为当初是按 UTC 解释的。这个不是纯安全清理。

- [ ] `pending_payments` 的过期扫描索引。工作量 S，收益低。
  `(status, expires_at)` 上一个索引，当前表很小，主要防止以后在途支付变多。`datetime(expires_at)` 是表达式，索引只能先过滤 `status`。

- [ ] 给 `orders.status` 加一句注释。工作量 S，纯文档。
  明确它是结算状态，退款状态由金额派生，不要拿它当完整的退款状态。`filter.ts` 已经有说明，但 `Order` 接口上没有。

## 部署前

- [ ] 把 `migrations/0048_normalize_order_emails.sql` 和 `migrations/0049_order_snapshot_issues.sql` 应用到远程 D1：`npm run db:migrate:remote`。这不是代码任务，但部署前必须做。

## 建议顺序

先做 1 和 2，几乎零风险；3 和 4 次之；6 能把货币这条线彻底收干净，但改动面稍大；7 涉及历史数据语义，先别动；8 和 9 可以等有需要时再做。
