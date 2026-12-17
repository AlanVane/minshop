# 单元测试缺口清单（2026-12-16）

范围：仅单元测试（`src/**/*.test.ts`、`test/storefront/**` 的纯逻辑/契约单测不受影响）。不包含 D1/R2 集成测试、E2E、构建与部署验证。

处理方式：后续按优先级逐项补测试。每项完成后勾选，并在此记录对应测试文件。

状态（2026-12-17）：清单内 P0/P1/P2 全部完成。`npm test` 177 个文件 / 1823 个测试通过，`npm run verify` 全流程通过（exit 0）。

## P0：核心逻辑与安全边界

- [x] `src/features/payments/lightning/pending.ts` 缺 `pendingToPaidOrder` 单测（2026-12-16 完成：`src/features/payments/lightning/pending.test.ts`，7 个测试）
  - 目标测试：`src/features/payments/lightning/pending.test.ts`
  - 覆盖：正常快照解析；损坏快照写入 `snapshotIssue`、`raw` 截断到 `SNAPSHOT_ISSUE_RAW_MAX` 并输出日志；非法 `ship_address` JSON 降级为 null；`delivery_method` 的 pickup/shipping/legacy 映射；`reservation_id` 缺省；`settlePaymentHash` 回填。当前其他测试均 `vi.mock` 了该函数，真实实现没有单测。

- [x] `src/features/orders/reservationItems.ts` 与 `src/features/digitalDelivery/rollout.ts`（2026-12-16 完成：`src/features/orders/reservationItems.test.ts` 4 个测试、`src/features/digitalDelivery/rollout.test.ts` 13 个测试）
  - 目标测试：`src/features/orders/reservationItems.test.ts`、`src/features/digitalDelivery/rollout.test.ts`
  - 覆盖：`reservationItems` 在 `entitlementWriterActive()` 为真且 `file_key` 存在时复制 `fileKey/fileName/fileMime/fileSizeBytes`；`file_key` 为空时省略文件字段；`requiresShipping` 的 0/1 转换；`variantId/name/priceCents/quantity` 原样保存。rollout 覆盖三个 helper 在 release 1 到 4 的阈值。

- [x] `src/features/payments/index.ts` 支付方式选择逻辑（2026-12-16 完成：`src/features/payments/index.test.ts`，23 个测试）
  - 目标测试：`src/features/payments/index.test.ts`
  - 覆盖：`isPaymentMethod`、`defaultMethod`；`isMethodAvailable` 各 rail 的密钥/配置条件（vault 不可用、Stripe 双密钥、PayPal 三密钥、SumUp merchant code、CHIP 仅 MYR 且需公钥、Paystack 币种、Lightning 按 backend、demo 永远可用）；`hasRealMethod`；`paymentsInDemoMode`；`enabledMethods` 的默认项排序、禁用列表、tax 过滤、demo 开关、全部禁用返回空；`offeredMethods` 未配置 rail 保留、额外 rail 插入、全部禁用返回空；`methodBlockedByTax` 补 CHIP/Paystack 分支。当前只有 PayPal/SumUp 的 `methodBlockedByTax` 局部分支有测试。

- [x] `src/features/payments/lightning-provider.ts`（2026-12-16 完成：`src/features/payments/lightning-provider.test.ts`，6 个测试）
  - 目标测试：`src/features/payments/lightning-provider.test.ts`
  - 覆盖：`mintLightningOrder` 的 subtotal+shipping 总额、sat 换算、invoice 参数、`/api/webhook/lightning`、过期时间、pending row 字段；`createCheckout` 使用 access token 生成 pay URL、返回 lightning 元数据；`verifyWebhook` 的未支付、未知 payment hash、已支付三种结果，并验证始终以 `backend.getIncoming` 为准。

- [x] `src/features/payments/demo.ts` provider 测试（2026-12-16 完成：`src/features/payments/demo.test.ts`，5 个测试）
  - 目标测试：`src/features/payments/demo.test.ts`
  - 覆盖：金额只取 subtotal+`selectedShipping`，未选运费时不回退 `options[0]`；pending row 的 TTL、backend、email、地址和 reservation 字段；`/pay/<accessToken>` 与 legacy publicId URL；`verifyWebhook` 必须抛错。`DemoCheckout.test.ts` 只测了 Astro 组件，不等于 provider 测试。

- [x] `src/features/email/orderConfirmation.ts`（2026-12-16 完成：`src/features/email/orderConfirmation.test.ts`，13 个测试）
  - 目标测试：补充 `src/features/email/orderConfirmation.test.ts` 或现有邮件测试
  - 覆盖：商品行金额计算；shipping/discount/tax/total 的条件展示；数字商品下载提示只在有 guest URL 时出现；guest URL 为 null 时省略按钮和链接；缩略图 URL；多语言/币种格式；`formatShipAddress` 遇到非法 JSON 的行为。另补 notification 的地址、折扣、税、总价；refunded 的 stripe/null 与 other 支付方式文案、guest link；shipped 的 tracking 链接、无 tracking、guest link footer。

- [x] `src/features/email/layout.ts`、`loginLink.ts`、`guestLinkReissue.ts`（2026-12-16 完成：`layout.test.ts` 6 个、`loginLink.test.ts` 2 个、`guestLinkReissue.test.ts` 2 个）
  - 目标测试：`src/features/email/layout.test.ts`、`loginLink.test.ts`、`guestLinkReissue.test.ts`
  - 覆盖：`escapeHtml`、`emailButton`、`emailLabel`、`emailShell` 可选 subheading/footer、`emailItemsTable` 对名称/标签转义、strong 行样式；登录链接和 guest link 重发邮件的主题、正文、链接、订单号、HTML 与纯文本输出。`customer.test.ts` 将 `loginLinkEmail` mock 掉了，没有验证真实输出。

- [x] `src/features/auth/admin.ts`（2026-12-16 完成：`src/features/auth/admin.test.ts`，13 个测试）
  - 目标测试：`src/features/auth/admin.test.ts`
  - 覆盖：`setAdminPassword` 空密码清除及清除 recovery hash；`hasAdminRecoveryCode`；`createAdminRecoveryCode` 并发 hash 不匹配返回 null、格式化为 6 位分组；`recoverAdminPassword` 超长/非法 code 拒绝、大小写与空格横线归一化、错误 code 拒绝、成功改密并删除 recovery；`changeAdminPassword` 当前 hash 不匹配拒绝；`adminCredential` 启用/禁用状态和 `tagSource`。使用 fake D1。

- [x] `src/features/cart/cart.ts` 补齐 `writeCart`/`clearCart`/`resolveCart`（2026-12-16 完成：扩展 `src/features/cart/cart.test.ts`，17 个测试）
  - 目标测试：补充 `src/features/cart/cart.test.ts`
  - 覆盖：`writeCart` 写入 v2 envelope 和 `cart_n` 计数 cookie、httpOnly/sameSite/secure/maxAge；`clearCart` 删除两个 cookie；`resolveCart` 丢弃缺失/下架商品、跨商品 variant、非 active extras；价格使用 DB 价格加 variant/extras；库存为 variant stock 或 product stock；无效 key 与空购物车返回空。

- [x] `src/features/auth/customer.ts` 补齐测试（2026-12-16 完成：扩展 `src/features/auth/customer.test.ts`，10 个测试）
  - 目标测试：补充 `src/features/auth/customer.test.ts`
  - 覆盖：`accountsEnabled`（设置覆盖、无 AUTH_SECRET、无 email provider）、`isValidEmail`、`clearCustomerSession`、无 secret 时 `requestLogin`/`verifyLoginToken` 的行为、无效/过期 token、错误用途 token、email 发送失败不抛出、`getCustomerEmail` 无 cookie/篡改 cookie。

- [x] `src/features/auth/member.ts` 补齐 DB 校验函数（2026-12-16 完成：扩展 `src/features/auth/member.test.ts`，8 个测试）
  - 目标测试：补充 `src/features/auth/member.test.ts`
  - 覆盖：`authenticateMemberCode`（禁用/过期/多个 code 中匹配/写入 `last_used_at`/无匹配返回 null）、`memberCodeIsActive`、`memberSessionIsActive`（签名有效但 DB 已禁用或过期则拒绝）、`verifyMemberCode` 的非法编码格式和低于最小迭代次数。

## P1：业务规则与用户可见行为

- [x] `src/features/shipping/destination.ts`（2026-12-16 完成：`destination.test.ts`，9 个测试）
  - 目标测试：`src/features/shipping/destination.test.ts`
  - 覆盖：`stripeDestination` 在 shipping 禁用、无需配送、Stripe 被禁用/未配置、单国家 `hiddenOnly`、多国家 `showSelect`、catch-all 展开、GeoIP 不合法回退第一个国家、国家名称排序和 `label` 输出。

- [x] `src/features/shipping/lines.ts`（2026-12-16 完成：`lines.test.ts`，9 个测试）
  - 目标测试：`src/features/shipping/lines.test.ts`
  - 覆盖：`toWeightLine` 的 variant/product 权重、`requires_shipping = 0`、显示名 fallback、qty；`shipmentWeightFor` 的混合行、variant 覆盖、未知重量记录、全数字订单。

- [x] `src/features/shipping/labelStore.ts` 补齐 `isPurchaseStale`（2026-12-16 完成：`labelStore.test.ts`，4 个测试）
  - 目标测试：`src/features/shipping/labelStore.test.ts`
  - 覆盖：非 purchasing 永远 false；purchasing 未到期 false；正好等于 lease 秒数 true；非法 `updated_at` true。其余 SQL 状态机留给集成测试。

- [x] `src/features/orders/statusLabels.ts` 与 `tracking.ts`（2026-12-16 完成：`statusLabels.test.ts` + `tracking.test.ts`，22 个测试）
  - 目标测试：`src/features/orders/statusLabels.test.ts`、`src/features/orders/tracking.test.ts`
  - 覆盖：paid/refunded/pending 标签；未知状态原样返回；`toString` 等原型键不被误判；`snapshotSourceLabel` 同理；`carrierName` 已知/other/未知/null 返回 `—`；`trackingUrl` 每个 carrier 的 URL 和号码编码、`other`/未知/null 返回 null。

- [x] `src/features/navigation/admin.ts` 纯函数（2026-12-16 完成：`admin.test.ts`，12 个测试）
  - 目标测试：`src/features/navigation/admin.test.ts`
  - 覆盖：`unavailableReason` 的 available 返回 null、`targetExists=false` 优先于自定义 label、page draft、product inactive、category 缺失、未知类型；`targetTypeLabel`。`targetChoices`/`menuReferencesFor` 的 SQL 可另行用 fake 或留给集成测试。

- [x] `src/features/pages/save.ts`（2026-12-16 完成：`save.test.ts`，11 个测试）
  - 目标测试：`src/features/pages/save.test.ts`
  - 覆盖：`saveWarning` 四个分支；`savePageBody` 未解析媒体仍然保存草稿、草稿发布被拒、已发布页面因缺失媒体保持发布、`unresolved` 列表、事务读回 `published`。可用 fake D1。

- [x] `src/features/email/resend.ts`、`cloudflare.ts`、`index.ts`（2026-12-16 完成：对应 3 个测试文件，12 个测试）
  - 目标测试：`src/features/email/resend.test.ts`、`cloudflare.test.ts`、`index.test.ts`
  - 覆盖：Resend 请求 URL、Bearer header、`idempotency-key` 仅在提供时发送、from header 拼接、非 2xx 抛出含 status 和响应文本、2xx 不抛；Cloudflare 的 `binding.send` 参数和 from 对象；`getEmailProvider` 的 disabled、provider 选择、缺 secret 返回 null、缺 binding 返回 null、传入 settings 避免重读。

- [x] `src/features/payments/checkout/settle.ts`（2026-12-16 完成：`settle.test.ts`，10 个测试）
  - 目标测试：`src/features/payments/checkout/settle.test.ts`
  - 覆盖：`settleDemoCheckout` 过期拒绝、email 校验、approve/insufficient/其他 decline 文案、是否调用 `recordPaidWebhookOrder`；`settleLightningOnLoad` 未支付 false、节点异常 false、已支付成功、已提前结算的 redelivery、缺 reservation 抛错、`waitUntil` 与同步投递分支。

- [x] `src/features/payments/stripe.ts` 与 `sumup.ts` provider 主流程（2026-12-16 完成：扩展 `stripe.test.ts`、`sumup.test.ts`；分别 33 和 21 个测试）
  - 目标测试：补充 `src/features/payments/stripe.test.ts`、`src/features/payments/sumup.test.ts`
  - 覆盖：`createStripeProvider` 的 createCheckout/webhook/refund、checkout 参数与元数据、shipping/tax 开关、webhook 验签失败路径、pending 写入失败/过期路径；SumUp 的 `createSumUpProvider`、`settleSumUpCheckout`、checkout 参数、webhook 非 JSON/缺 id、settle 分支。`sumupSweep.test.ts` 目前 mock 了整个 `settleSumUpCheckout`。

- [x] `src/features/refunds/`（2026-12-16 完成：`db.test.ts`、`providerRefund.test.ts`、`sync.test.ts`，19 个测试）
  - 目标测试：`src/features/refunds/db.test.ts`、`providerRefund.test.ts`、`sync.test.ts`
  - 覆盖：`refundableCents` 下限 0；`reversedRefundIds` 仅识别 `manual_reversal` 且 `reverses_refund_id` 非空；`syncProviderRefundWithReview` 同步失败时不打开 review；`applyRefundEvent` 的 currency mismatch、allowDecrease 修正、unmatched、no_change、processed、review 分支。可用 fake D1。

## P2：低优先或容易遗漏的边界

- [x] `src/features/shipping/labelProvider.ts`：补 `labelReference`（order only、shipment only、两者拼接、空白 trim、全空返回 null）；`defaultCarrierCodeFor` 的 royal mail、dpd、evri/hermes、tnt、大小写和 unknown；`parseParcelForm` 边界值和小数。（2026-12-16 完成：`src/features/shipping/labelProvider.test.ts`，15 个测试；`parseDimension` 的 `1e3` 是合法输入）

- [x] `src/features/shipping/regions.ts`：补 `normalizeRegion` 的 NFKC、首尾空格、连续空白、大小写。（2026-12-16 完成：`src/features/shipping/regions.test.ts`，5 个测试）

- [x] `src/features/shipping/countries.ts`：补 `isCountryCode`、`countryName`、`countryOptions` 的大小写、非字符串、无 ICU 名称回退、排序。（2026-12-16 完成：`src/features/shipping/countries.test.ts`，8 个测试；未知 code 经 Intl 渲染为 "Unknown Region" 而非回退到 code 本身，`?? cc` 分支实际不可达）

- [x] `src/features/shipping/clickDrop.ts`：补 `isClickDropPushClaimActive` 的 lease 边界、无 claim/过期 claim；补 `clickDropOrdersListUrl`。（2026-12-16 完成：扩展 `src/features/shipping/clickDrop.test.ts`，+6 个测试）

- [x] `src/features/media/text.ts`：补 `attachError` 的 `already_attached` 与 `not_in_library` 文案。（2026-12-16 完成：`src/features/media/text.test.ts`，2 个测试）

- [x] `src/features/products/imageOptimize.ts`：用 stub env 补 optimize 关闭、D1 override 开启、无 IMAGES binding、transform 返回空 buffer、transform 抛错回退原文件。（2026-12-16 完成：`src/features/products/imageOptimize.test.ts`，6 个测试）

- [x] `src/features/orders/guestAccess.ts`：补 `guestOrderUrl` 的 legacy public id、无 registry row、有 registry row 三个分支；`resolveAccessToken` 非法 token 形态。（2026-12-16 完成：`src/features/orders/guestAccess.test.ts`，7 个测试）

- [x] `src/features/shipping/effective.ts`：mocked `getConfig`/settings 覆盖 `shippingFor` 的 build-time invalid 回退、runtime 有效文档覆盖、invalid 文档 fail-closed、日志去重。（2026-12-16 完成：`src/features/shipping/effective.test.ts`，5 个测试）

- [x] `src/i18n/format.ts`：补 `createTranslator` 未知 key 返回 key 本身、`number()` 缓存与选项、`th` 转义。（2026-12-16 完成：`src/i18n/format.test.ts`，8 个测试）

## 已核对，不计入缺口

以下文件没有同名 `.test.ts`，但实际已被其他测试覆盖，不列入缺口：`media/text.ts`、`media/url.ts`、`pages/slug.ts`、`shipping/labelProvider.ts` 的部分解析函数、`shipping/countries.ts` 的常量（被 `stripeCountries.test.ts`、`iso3.test.ts` 引用）、`storefront/*`（由 `test/storefront/*` 覆盖）。

## 补充审计（2026-12-17）

按导入关系重新扫描全部 `src/**/*.ts`，补齐了清单外发现的纯逻辑缺口：

- [x] `src/features/catalog/http.ts`（`catalogJson`/`catalogPreflight`）：`catalog/http.test.ts`，3 个测试
- [x] `src/features/search/fts.ts`（直接查询、排除 id 重计数、拼写纠正回退、空查询）：`search/fts.test.ts`，7 个测试
- [x] `src/features/storefront/controls/i18n.ts`（传入 translator 透传、英文降级、仅含 storefront/common 目录）：`storefront/controls/i18n.test.ts`，4 个测试
- [x] `src/features/search/index.ts`（`getRelatedStored` 顺序/过滤、`getSearchProvider` 选择与降级、hybrid 合并/分页/错误降级、vector 辅助函数）：`search/index.test.ts`，18 个测试

其余未直接单测的模块经核对不属于单元测试缺口：

- `features/shipments/projection.ts`、`shipments/read.ts`、`shipping/sellability.ts`、`media/db.ts`、`customers/db.ts`：SQL/DB 查询，已由 `test/integration/shipping.mjs`、`category-slug-redirects.mjs`、`media.mjs` 等集成脚本覆盖。
- `features/email/provider.ts`、`search/provider.ts`、`shipments/types.ts`：仅类型定义。
- `features/storage/index.ts`、`store.config*.ts`、`worker.ts`、`pages/**`、`middleware.ts`：工厂/路由/入口，按项目约定走集成测试与构建契约（部分页面另有 `sitemap.xml.test.ts` 等契约测试）。
- `i18n/messages/**/*.ts`：由 `src/i18n/core.test.ts` 的占位符一致性与翻译完整性测试覆盖。

纯 DB/SQL 查询与 Astro 页面路由（`features/*/db.ts`、`pages/api/*` 等）按当前项目约定主要属于集成测试范围，仅在包含明确纯函数或安全状态机时列入本清单。

## 第二批补充（2026-12-17）

按导出函数是否在测试中被直接断言重新审计，补齐已有测试文件的剩余函数和带 DB 分支的纯逻辑：

- [x] `src/features/auth/memberAccess.ts`：`memberAccessEnabled`、`hideMembersOnlyProducts`、`memberLoginRedirect`（含协议相对/绝对 URL 拒绝）、`productRequiresMemberAccess`、`categoryRequiresMemberAccess` 及别名校验 —— 扩展 `memberAccess.test.ts`
- [x] `src/features/settings/home.ts`：`resolveHomePath`、`homeTargetIsValid`（默认值、草稿/下架回退、隐藏目标校验）—— 扩展 `home.test.ts`
- [x] `src/features/settings/db.ts`：`parseStoreSettings` 全量映射（默认值、布尔三态、枚举白名单、encrypted secret 收集、时区与重量单位、shipping 文档解析）、`setFeatureEnabled`、`setPaymentMethodDisabled` —— 扩展 `db.test.ts`
- [x] `src/features/categories/slug.ts`：`redirectedCategorySlug`、`uniqueCategorySlug`（碰撞、`excludeId` 自身豁免、旧 slug 保留、redirect 表缺失）—— 新增 `slug.test.ts`
- [x] `src/features/products/slug.ts`：`redirectedProductSlug`、`uniqueSlug`（同上）—— 扩展 `slug.test.ts`
- [x] `src/features/pages/slug.ts`：`pageSlugify` 回退规则、`uniquePageSlug` 碰撞与自身豁免 —— 新增 `slug.test.ts`
- [x] `src/features/navigation/admin.ts`：`targetChoices`（类型源、LIKE 过滤、60 字截断、remaining）、`menuReferencesFor`（按 90 id 分块、去重合并）—— 扩展 `admin.test.ts`
- [x] 选项/标签类纯函数：`orders/filter.ts` 的 `orderStatusOptions`/`orderMethodOptions`、`products/filter.ts` 的 `productStatusOptions`/`productStockOptions`/`productFilterParams`、`products/stock.ts` 的 `withAvailableStock`、`products/sort.ts` 的 `storeSorts`、`pages/layouts.ts` 的 `pageLayoutOptions` —— 扩展对应测试文件

## 覆盖率基线与补充（2026-12-17）

已加入 `@vitest/coverage-v8` 与 `npm run test:coverage`（报告输出到已忽略的 `coverage/`）。首次基线：Statements 74.87%、Branches 70.71%、Functions 73.47%、Lines 76.87%。

按覆盖率补测后可单元测的纯逻辑/可 mock 模块：

- [x] `src/features/shipping/labels.ts`：`getLabelProvider` 适配器选择、TGE 环境解析与缺失 secret 回退 —— 新增 `labels.test.ts`
- [x] `src/features/payments/lightning/index.ts`：`getLightningBackend` 的 phoenixd/LNbits 选择与配置错误 —— 新增 `lightning/index.test.ts`
- [x] `src/features/storefront/catalog.ts`：`buildSortModel`、`buildPaginationModel`（窗口分页/默认参数省略）、`loadCatalogPage` 接线 —— 新增 `storefront/catalog.test.ts`
- [x] `src/features/products/search.ts`：`countSearchProducts`/`searchProducts`（FTS 查询、排除 id、公开可见性、库存映射）、`suggestQuery`（编辑距离修正）—— 扩展 `search.test.ts`
- [x] `src/features/media/usage.ts`：`emptyUsage`/`isUnused`、`mediaUsageForIds` 批量查询与 logo 标记、`mediaUsage` —— 新增 `usage.test.ts`
- [x] `src/i18n/index.ts`：`storeLocale`、`adminLocale`、`isAdminPath`、`requestI18n` —— 新增 `i18n/index.test.ts`
- [x] `src/features/secrets/store.ts`：`vaultReady`、`getSecret`/`setSecret` 加解密、缺失 KEK/篡改/轮换 KEK —— 新增 `store.test.ts`
- [x] `src/features/orders/guestAccess.ts`：`claimOrderIdentity` 冲突重试、`reissueGuestAccess` 乐观锁与通知入队、`deleteGuestAccessIfUnsettled` —— 扩展 `guestAccess.test.ts`
- [x] `src/features/payments/index.ts`：`getPaymentProvider` 各 rail 装配、默认 rail、缺 secret fail-closed —— 扩展 `index.test.ts`

补测后：Statements 78.12%、Branches 73.49%、Functions 75.50%、Lines 79.87%。剩余低覆盖率主要是直接 SQL 的 DB 模块（`refunds/db.ts`、`orders/reservations.ts`、`shipping/labelStore.ts`、`products/variants.ts`、`shipments/read.ts` 等），继续由 `test:integration` 覆盖。

## 剩余 SQL 模块 fake D1 单测（2026-12-17）

新增 `test/helpers/fakeD1.ts`：基于 Node 26 内置 `node:sqlite` 的 `D1Database` 适配器，加载真实 `migrations/*.sql` 建内存库，保留 guarded UPDATE、RETURNING、UNIQUE 约束、`CASE`、`datetime('now')` 与 `batch` 事务语义。直接用 fake D1 对剩余 SQL/DB 模块逐条补测：

- [x] `shipments/read.ts`、`shipments/projection.ts`、`shipments/db.ts`（读取/投影/履约分配/发货/取消/汇总）
- [x] `shipping/sellability.ts`、`shipping/labelStore.ts`（缺重量统计、标签购买状态机及全部导出函数与 wrapper）、`shipping/clickDropSyncStore.ts`（轮询轮转、退避、dead 标记）
- [x] `customers/db.ts`、`pages/db.ts`、`categories/db.ts`、`media/db.ts`、`media/upload.ts`、`media/usage` 已有、`navigation/db.ts`（含 add/reorder/move 守卫函数）
- [x] `products/variants.ts`、`products/db.ts`（含图片/排序/乐观锁 CAS）
- [x] `orders/db.ts`、`orders/reservations.ts`、`orders/guestAccess.ts` 的 `sweepAbandonedGuestAccess`、`refunds/db.ts`（全部退款/校正/撤销/复核/事件队列函数）
- [x] `payments/lightning/pending.ts` 存储函数、`email/outboxStore.ts`、`email/outbox.ts` 的 `rememberStoreUrl`、`shipping/settings.ts` 的 guarded save 函数

覆盖率提升：Statements 91.59%、Branches 82.80%、Functions 94.67%、Lines 93.15%（197 个测试文件 / 2147 个测试）。上述 SQL 模块的行覆盖率均为 100%，Functions 覆盖率 100%。剩余低于 75% 的只有非 SQL 辅助模块（`media/text.ts`、`storage/r2.ts`、`search/vector.ts`、`config.ts`、`shipping/clickDropSync.ts`、`payments/paypal.ts`、`payments/lightning/lnbits.ts`、`pages/sitemap.xml.ts`）。

## 低覆盖模块补测与 webhook HTTP 集成（2026-12-17）

- [x] 低覆盖纯逻辑模块：
  - `features/payments/paypal.ts`：OAuth 缓存/刷新/错误、API 错误截断、capture 回退、webhook 各事件分支、refund、checkout 边界 —— 扩展 `paypal.test.ts`
  - `features/payments/lightning/lnbits.ts`：缺失字段、网络/5xx 重试与耗尽、4xx 不重试、malformed 响应、404/非 2xx getIncoming、webhook 边界 —— 扩展 `lnbits.test.ts`
  - `features/search/vector.ts`：`createVectorSearch` 阈值/排除/分页/失败，`relatedByVector` 缺失向量/查询/空结果 —— 扩展 `vector.test.ts`
  - `features/media/text.ts`：`validateUpload`、`usageLinks`、`describeUsage` —— 扩展 `text.test.ts`
  - `features/storage/r2.ts`：get 缺失/默认 contentType、delete —— 扩展 `r2.test.ts`
  - `config.ts`：默认值、env 覆盖、deepMerge、formatPrice/storeIntl/formatDate —— 新增 `config.test.ts`
  - `features/shipping/clickDropSync.ts`：未支付/明确错误/fulfill 竞态/通知投递与异常/批量 sweep 计数 —— 扩展 `clickDropSync.test.ts`
  - `pages/sitemap.xml.ts`：lastmod 边界、去重、GET 路由响应/selective 过滤/home override/canonical origin —— 扩展 `sitemap.xml.test.ts`
- [x] webhook 路由 HTTP 集成：`test/integration/d1-integration.sh` 在真实构建 Worker 上配置 vault 的 Stripe 密钥并测试 `/api/webhook` 与 `/api/webhook/stripe` 的缺签名/错误签名 400、未知/未配置 provider 404、签名合法 `checkout.session.completed` 的订单落库与重放幂等、`charge.refunded` 的退款同步与重放幂等。

覆盖率：Statements 94.37%、Branches 85.48%、Functions 96.60%、Lines 95.65%（198 个测试文件 / 2221 个测试，`npm run test:d1` 通过）。

## 关键状态机分支覆盖（2026-12-17）

针对高风险状态机补充分支测试，重点覆盖失败重试、空结果回退、生命周期开关和可选字段路径：

- [x] `shipping/labelStore.ts`：D1 空结果/缺 meta 回退，`recordPurchasedForShipment` 等 wrapper 的失败安全返回
- [x] `orders/reservations.ts`：非法快照逐项校验、缺失查询结果、public-id/批次失败重试耗尽、`lifecycleActive=false` 下 release-1 保留字段与 `released` 终态（新增 `reservations.release1.test.ts`）
- [x] `orders/db.ts`：`recordPaidOrder` 可选地址/运费/折扣/税/provider 字段、缺失字段写入 null、inventory-exception 与 order-item 重试边界、variant 无 productId、无变更的 resolver 与空批次 fulfil
- [x] `refunds/db.ts`：退款 `public_id` 冲突重试与耗尽、非冲突错误透传、无操作员关闭事件、缺失汇总行时返回 0
- [x] `shipping/settings.ts`（新增 `settings.validation.test.ts`）：文档/区域/费率/重量分档校验边界、schema-1 升级与畸形输入、表单解析、`documentToForm`/`migrationCandidate` 各定价模式、超大文档与替换冲突
- [x] `shipments/db.ts`、`orders/guestAccess.ts`、`email/outboxStore.ts`：空批次/缺失 meta/查询结果回退，guest reissue 冲突重试与非冲突透传

覆盖率：Statements 95.22%、Branches 88.50%、Functions 96.74%、Lines 96.49%（200 个测试文件 / 2276 个测试）。剩余 3 处为防御性不可达分支（表单 trim 后 `toGrams` 不会返回 blank；settled item 生成循环后必有 publicId）。

## 分支覆盖薄弱模块补测（2026-12-17）

按 `coverage-final.json` 逐文件统计分支覆盖率，对原低于 80% 的 TS 模块补齐失败重试、空结果回退、异常响应、可选字段和表单边界分支：

- [x] 纯逻辑与表单：`money.ts`、`categories/form.ts`、`products/digitalFile.ts`、`products/form.ts`、`products/image.ts`、`products/imageOptimize.ts`、`pages/markdown.ts`、`orders/fulfillmentLabels.ts`、`shipping/customs.ts`、`shipping/sellability.ts`、`http/requestBody.ts`、`catalog/query.ts`
- [x] 存储与 D1 回退：`pages/db.ts`、`categories/db.ts`、`products/db.ts`、`products/variants.ts`、`customers/db.ts`、`media/db.ts`、`media/usage.ts`、`media/dimensions.ts`、`shipments/read.ts`、`shipping/clickDropSyncStore.ts`、`seed/demo.ts`、`cache/tags.ts`、`shipping/effective.ts`
- [x] 鉴权与邮件：`auth/access.ts`、`auth/customer.ts`、`cache/purge.ts`、`email/outbox.ts`
- [x] 支付与 webhook：`payments/lightning/phoenixd.ts`、`payments/lightning/pending.ts`、`payments/lightning-provider.ts`、`payments/opennode.ts`、`payments/paystack.ts`、`payments/chip.ts`、`payments/stripe.ts`、`payments/sumup.ts`、`payments/demo.ts`、`payments/paypal.ts`、`payments/opennodeSweep.ts`、`payments/paystackSweep.ts`、`payments/stripeSweep.ts`、`payments/sumupSweep.ts`、`payments/lightningSweep.ts`、`payments/paypalSweep.ts`、`orders/recordWebhook.ts`
- [x] 物流适配器：`shipping/tge.ts`、`shipping/clickDrop.ts`、`shipping/shippo.ts`
- [x] 展示加载与组件分支：新增 `storefront/productDetail.test.ts`，补充 `checkout/DemoCheckout.test.ts`

覆盖率：Statements 98.31%、Branches 97.00%、Functions 97.93%、Lines 98.65%（201 个测试文件 / 2441 个测试）。剩余低分支项主要是防御性不可达分支、Astro 模板条件渲染分支和少量未改动的 DB/界面辅助函数。

## Admin 路由层 HTTP 集成（2026-12-17）

`test/integration/d1-integration.sh` 新增真实 Worker HTTP 集成段，覆盖：

- 管理端门禁与认证：bootstrap 重定向与 API 401、`/admin/setup` 设置密码并自动签发会话、`/admin/logout` 清除会话、错误密码不签发 cookie、正确密码登录、无 cookie/伪造 cookie 401、同源表单 CSRF 403。
- 订单路由动作：未知 action、`record_refund` 的记录/重放/零额/超余额校验与 `refund` 手记退款守卫、`void_refund` 撤销与重复拒绝、`sync_refund` 同步/无变化/超总额/超额冲突开启 review、`review_refund` 确认；`/api/admin/orders/:id/shipments` 创建包裹、`fulfill`/`unfulfill` 投影。
- 后台 CRUD 路由：商品创建/乐观锁过期拒绝/更新/删除，分类创建/更新/删除，页面草稿创建/保存发布/删除。

## 浏览器 E2E 扩展（2026-12-17）

`test/e2e/store.spec.ts` 在原有 setup/搜索购物车/demo 结账/商品 CRUD 基础上新增浏览器流程：

- 分类：storefront 分类页展示，后台分类创建、重命名、删除及 storefront 同步（含删除后 404）。
- 页面与导航：创建草稿、Markdown 预览、发布、storefront 渲染，页脚导航新增/改标签/移除及页面删除。
- 设置：内联 AJAX 保存店铺名称与公告栏，storefront 头部与公告链接即时更新，并清理恢复。
- 媒体库：上传 PNG、尺寸解析、加入回收站、永久删除及空回收站提示。
- 履约：订单创建包裹、填写承运商与追踪号、标记发货、取消发货并恢复待处理状态。
- 会员访问：selective 模式隐藏会员商品，未登录重定向、错误/正确访问码登录、禁用访问码使会话失效。

`npm run test:e2e`：10 个浏览器测试通过。

## MCP Worker 行为测试（2026-12-17）

新增 `test/integration/mcp-worker.mjs`（`npm run test:mcp`）：在隔离 D1 与假 storefront HTTP 服务上启动真实 MCP Worker，按 streamable-HTTP 协议验证：

- 无 `MCP_TOKEN` 时买家用例仍可用，带 Authorization 头返回 503；有 token 时错误 bearer 返回 401，buyer/operator 的 `tools/list` 分别为 5 / 14 个工具，buyer 会话追加 token 不会升级。
- buyer 工具通过公开 storefront 路由代理：`browse_products`、`get_product_details`（slug 编码）、`payment_methods`、`create_checkout`（JSON POST）、`check_order_status`（token 编码），以及 storefront 非 JSON 响应的 `{ error, body }` 回退和 500 字符截断。
- operator 工具对真实 D1 的行为：`list_products` 分页与 admin/sold 字段、`get_product` 的 public ID/slug/数值 ID 拒绝、`list_orders`/`get_order` 的 DTO 投影与 legacy public ID/坏地址 JSON/退款列表、`order_stats`、`daily_totals`、`create_product` 自动 slug 碰撞、`update_product` 部分更新、`fulfill_order` 的 shipped 与 pickup 路径。
- buyer 限流按 `cf-connecting-ip` 计数（30/60s），第 31 次返回 429 与 `retry-after: 60`/`no-store`，其他 IP 不受影响，带 token 的 operator 不被限流。

`npm run test:mcp` 通过（exit 0）。

## 非功能测试（2026-12-17）

新增 `test/integration/non-functional.mjs`（`npm run test:nonfunctional`，已接入 `npm run verify`），在隔离 D1 与真实构建 Worker 上执行：

- 安全：公共/私有/重定向/401/404/429 等响应均带 `x-content-type-options: nosniff`、`x-frame-options: DENY`、`strict-transport-security` 和显式 `cache-control`；跨站表单 POST 返回 403 且不写 cookie；`admin_session` 与 `cart` cookie 带 `HttpOnly`、`SameSite=Lax`、`Path=/` 和预期 `Max-Age`（`cart_n` 按设计保持脚本可读）；原生限流在 10 次/60 秒后对同一 IP 返回 429、`retry-after: 60`，其他 IP 不受影响。
- 输入与错误边界：超 64 KiB 的 JSON 结账请求返回 413 且不创建 reservation；畸形 JSON 返回 400；目录 `limit=999999&offset=-50` 被钳制为 `limit=100`、`offset=0`；404 页面不泄漏 `SQLITE_ERROR`/`D1_ERROR`/异常名或堆栈。
- 性能与稳定性：客户端 CSS 19.8 KiB gzip / 98.7 KiB raw，JS 2.4 KiB gzip / 5.5 KiB raw（预算 CSS 32 KiB gzip、JS 16 KiB gzip）；四个 storefront 页面 HTML ≤ 64 KiB；30 次顺序目录请求 p50 5.2 ms、p95 7.6 ms（预算 500 ms），20 个并发读全部 200。

新增 `test/e2e/z-non-functional.spec.ts` 并修复测试发现的后台无障碍问题：

- 无障碍语义审计覆盖 storefront 与 admin 的 `/`、商品详情、购物车、搜索、404、仪表盘、商品、订单、设置、媒体、页面、导航：`html lang`、viewport、标题、单一 `main`、单一可见非空 `h1`、标题层级不跳级、可见图片有 `alt`、表单控件有 label/aria、交互元素有可访问名称、无重复 `id`。
- 窄屏兼容：375×812 视口下 storefront 与 admin 上述页面无水平溢出。
- 修复发现的问题：`SecretField` 的标签由 `span` 改为与输入框关联的 `label`；媒体上传 file input 增加隐藏标签并新增 `adminProducts.media.uploadLabel` 四种语言文案；设置页测试邮件收件人输入框补 `label for`/`id`。

结果：`npm run test:nonfunctional` 通过；`npm run test:e2e` 13 个测试通过；`npm run verify` 退出码 0（201 个测试文件 / 2441 个测试，覆盖率为 Statements 98.31%、Branches 97.00%、Functions 97.93%、Lines 98.65%，`astro check` 0 错误 / 0 警告 / 9 hints，D1 集成、非功能、MCP、scaffold、依赖审计均通过；日志 `/tmp/opencode/nf-verify.log`、`/tmp/opencode/nf-e2e2.log`）。

残余观察（未在本轮扩大范围）：响应尚未设置 CSP、Referrer-Policy、Permissions-Policy；无障碍审计是结构/可访问名称基线，未做完整 WCAG 对比度扫描；延迟与并发数字来自本地 `wrangler dev`，不代表生产边缘网络；并发测试为 20 个只读请求，不是完整压测。
