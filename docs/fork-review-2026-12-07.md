# minshop fork 评审报告

日期：2026-12-07
评审对象：`ddyy/minshop` 的 72 个 fork
评审基线：upstream `main`，commit `c964bf74`
评审范围：默认分支领先 upstream 的 14 个 fork
评审方式：本地 clone 后逐 fork 阅读 diff、提交历史与相关源码。静态评审，未执行安装、构建、部署或测试。
逐 fork 证据报告：`/tmp/opencode/fork-review/reports/`

## 摘要

- 72 个 fork 中，14 个默认分支有 upstream 没有的提交；39 个与 upstream 完全相同；18 个落后；`nchina/minshop` 与 upstream 无共同历史。
- 真正值得进入 upstream 的内容集中在三类：上游现有缺陷的修复、支付/运费/物流的适配器、以及少量通用的数据模型与工具链改进。
- 大部分 fork 的主体是商店定制：主题、品牌文案、商品数据、区域配置。这些应留在 fork，不应合并。
- 14 个 fork 中只有 `halcycon/minshop` 已经把改动提交为 upstream PR（11 个，全部 open）。其余 13 个没有 PR，改动只存在于各自默认分支。

## PR 状态

| Fork             | 已提 upstream PR | 状态                                                                      |
| ---------------- | ---------------- | ------------------------------------------------------------------------- |
| halcycon/minshop | 11 个            | #19 #21 #23 #25 #27 #29 #31 #32 #33 #34 #35，全部 open，无 review 评论    |
| leo72321/minshop | 无               | i18n 基座来自已关闭的 PR #60（无评论、未合并），zh-TW 与后续修复未另开 PR |
| 其余 12 个 fork  | 无               | upstream 无对应 PR                                                        |

补充：`Waiel5` 有 3 个 open PR（#49 #50 #51），但该 fork 默认分支与 upstream 一致，因此不在“领先 14 个”名单内。`lgibelli` 的 i18n PR #60 已关闭。

## 逐 fork 结论

| Fork                             | 领先 | 结论              | 主要可取                                                                                                                                    | 主要风险                                                                                       |
| -------------------------------- | ---: | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| ravecreations/rave-store         |   38 | 取安全子集        | webhook Origin 豁免、CSV 注入防护、webhook body cap/503、magic-link 单次使用、D1 参数打包、部分更新 updateProduct、Stripe/OpenNode 权威校验 | 提交了疑似有效的 MCP bearer token；生产 D1/域名/bucket ID 入库                                 |
| halcycon/minshop                 |   20 | 分阶段合并        | #21 #25 #27 #31 #32 #33 #35 可取；#19 #29 #34 适配；#23 暂缓                                                                                | #23 成员门禁绕过与共享缓存泄漏；#19 PayPal 废弃结账永久占用库存                                |
| hermanfenderson/minshop          |  155 | 大子集适配        | i18n 引擎、mount path、内容翻译、SEO、订单语言/邮件、失败支付跟进、Printful、两轴 variant、track_inventory                                  | `wrangler.jsonc` 设置 `main`；`'lang'` 写死忽略配置；大量商店功能耦合                          |
| leo72321/minshop                 |   33 | i18n 第一阶段     | 引擎 + en/pl/it/zh-TW 目录 + 207 文件翻译 + 金额/日期格式化 + 完整性测试                                                                    | 无迁移、无 URL 变更，风险低；但上游是否要 i18n 仍是产品决策                                    |
| awonboro/missyshop               |    8 | 子集适配          | 区域运费 + 免邮策略、Paystack、COD、pendingCheckout helper、店铺货币显示、Windows 修复                                                      | COD 7 天 TTL 是死代码；默认值翻转所有商店到 Paystack/COD；pending 写入晚于 provider 调用       |
| qhkm/minshop                     |    4 | 子集适配          | CHIP 适配器、specs 字段、ProductDetailModel.reviews 形状、dev purge 保护                                                                    | verified-buyer 可冒用邮箱伪造；express 结账丢数量；ClientRouter 破坏交互；CHIP 未校验 MYR      |
| fangege01/jersey-catalog         |  158 | 约 10 个小 PR     | check-built-css 边界、跨平台路径、deploy bin、keep_vars、sitemap xmlUrl、分类 robots_index、爬虫控制、slug 别名、媒体回收站、管理员改密     | 硬编码生产 account/D1 ID 与 fxfsource.com origin；商品正文 html:true；未限流的 25 MiB 导入 API |
| lll33lll/minshop                 |   50 | 取 2 项           | media:selected 多选择器修复、人工收款 rail（需重构）                                                                                        | deploy workflow 把 API token 暴露给 npm ci；QR 确认可生成无邮箱订单                            |
| murpheyventures/event-day-signs  |   33 | fork-local + 小修 | 可移植 dist、Windows deploy bin、zip MIME、sitemap lastmod、robots/noindex                                                                  | 评论 token bind 顺序错误，邀请永远发不出；Printify 无调用方；catalog union 回归                |
| sco7ank/minshop                  |    1 | 小子集            | Windows 路径、boundary 超时、D1 transport retry；文章/品牌模型加开关                                                                        | 新 #theme slot 只在 default 存在，market/studio 构建断开；HYPEBEN/zh-CN 写入上游默认值         |
| XMendylo/minshop                 |    1 | 取思路            | 显式 cache 能力检查 + 日志                                                                                                                  | 静默 return 违反 purge 的 fail-closed 契约                                                     |
| InTheBlacq-HQ/mzansi-grooming-co |    4 | 取 1 项           | cache-purge 容错，按真实 cache 启用信号判断                                                                                                 | Stripe sandbox 绑定无人读取，模式开关是装饰性的；提交 account/D1/analytics ID                  |
| R5Industries/shelfie-store       |    4 | 跳过              | 仅 astro.config 的 Windows 路径修复                                                                                                         | 删除两个 lockfile，CI npm ci 直接失败；生成类型与 env.d.ts 冲突                                |
| toredo13/plus-thirty-minshop     |    2 | 跳过              | 无                                                                                                                                          | 净零 diff；删除的 route 本身引用了不存在的模块                                                 |

## 优先修复的上游缺陷

以下六项都有明确的现有缺陷证据和对应修复来源，建议先各开一个带回归测试的小 PR。

1. OpenNode webhook 在验签前被 403。上游 `src/features/auth/formOrigin.ts` 拒绝所有无 `Origin` 的 form-encoded POST，而 OpenNode 按官方文档正是 `application/x-www-form-urlencoded` 的服务端回调。应豁免 `/api/webhook` 与 `/api/webhook/*`，真正的门禁是 provider 验签。来源：ravecreations。
2. magic-link 可重放，且与 session cookie 共用同一密钥和同一 payload。15 分钟登录链接可直接作为会话令牌使用。应取 nonce 表 + `customer-magic:` / `customer-session:` 密钥域分离，并补 D1 竞态测试。来源：ravecreations。
3. 50 行购物车超过 D1 100 参数上限。上游 `src/features/orders/reservations.ts` 每个库存目标绑定 2 个占位符，加 insert 参数后 49 至 50 行即 500。应改用 `json_each(?)` 打包，并加 50 行集成用例。来源：ravecreations。
4. CSV 导出可被公式注入。`src/pages/admin/orders/export.csv.ts` 只处理逗号、引号、换行，不处理以 `= + - @` 开头的值。客户邮箱与 tracking 会变成表格公式。来源：ravecreations。
5. Workers Caching 不可用时 purge 让已提交的写操作 500。上游 `src/features/cache/purge.ts` 无条件调用 `purger.purge`。应统一为一个机制：能力缺失时记录并跳过，缓存启用时仍保留抛错。不要同时引入静默 return 与全局 soft-fail。来源：XMendylo、InTheBlacq、halcycon #25、murphey、hermanfenderson。
6. Windows 路径处理普遍有问题。`astro.config.mjs` 与 `vitest.config.ts` 使用 `new URL(...).pathname`，在 Windows 上得到 `/C:/...`；`scripts/deploy.mjs` 通过 `npx` 启动；`scripts/check-themes.mjs` 混用分隔符。应改用 `fileURLToPath` / URL 对象、`node:path/posix` 做策略匹配、package bin 解析。来源：awonboro、fangege01、murphey、rave、R5、sco7ank。

## 可直接排期的合并项

- halcycon：#21 履约标签、#25 purge 软失败、#27 店铺货币标签、#31 按公斤运费与后台金额缩放、#32/#33/#35 物流 LabelProvider 栈。
- ravecreations：Wave 0 的 webhook 豁免、CSV 防护、magic-link 单次使用、D1 参数打包，以及 webhook body cap、`updateProduct` 白名单部分更新、邮件归一化。
- fangege01：`check-built-css` 类名边界匹配、跨平台路径、deploy bin、`keep_vars`、sitemap XML 转义、分类 `robots_index`、爬虫/验证控制、slug 别名、媒体回收站、管理员改密。
- murpheyventures：可移植 `dist`、Windows deploy bin、`application/x-zip-compressed`、sitemap `lastmod`、robots/noindex。
- lll33lll：`media:selected` 多选择器路由修复。
- sco7ank：boundary 超时、D1 transport retry（去掉无差别重启与日志截断）。
- R5Industries：`astro.config.mjs` 的 `fileURLToPath`。

## 需要产品决策的适配项

### i18n

两个重叠实现，不要同时合并。

- `leo72321`：已关闭 PR #60 的干净移植。单语言、构建时决定、无迁移、无 URL 变更、完整 en/pl/it/zh-TW 目录、完整性测试强。建议作为第一阶段。
- `hermanfenderson`：更完整的多语言引擎。运行时语言集、前缀路由、内容翻译表、hreflang、订单语言邮件、mount path。建议作为第二阶段设计参考，只有在上游明确要做多语言 URL 时再落地。

### 支付

- awonboro Paystack：验签符合 v2 规范，金额与货币权威在服务端，幂等结算。应以“与 Stripe 并存”的方式适配，不替换 Stripe。
- qhkm CHIP：适配器结构可用，需补货币校验、payment-setup 守卫、购物车标签和集成测试。
- halcycon PayPal / SumUp：必须先在 reservation sweep 中补废弃结账释放，否则 PayPal 会永久占用库存。

### 运费与履约

- awonboro 区域 zone + 免邮策略：最完整的通用件，schema 4，测试充分。
- halcycon 按公斤运费与 LabelProvider 栈：#32 的 port 重构符合上游 ports/adapters 方向。
- hermanfenderson Printful：webhook 作为不可信 nudge + read-back，幂等提交，符合现有 Lightning 先例。

### 评论

qhkm 与 murphey 的模型都可用但都不可直接合并。

- qhkm：邮箱匹配即自动给 verified 标记，可冒用买家邮箱；公开接口无 rate limit；审核通过不 purge PDP 缓存。
- murphey：token 参数 bind 顺序错误，邀请永远发不出；token 明文列；需改为按 product 绑定。

### 内容与媒体

- sco7ank 的 article/brand 表、缓存标签、媒体删除保护可做成开关特性，但所有主题都要补 slot。
- fangege01 的媒体回收站可用，但会引入第二个 R2 binding 与恢复/再删除的边界情况。

### 管理端

- fangege01 的管理员改密 + 一次性恢复码可适配。
- halcycon 成员访问 #23 最后处理：先关闭 JSON checkout 绕过，再为成员可见响应建立独立缓存策略，过滤 `/search`，并决定明文 code 与 Turnstile 策略。

## 不应合并的内容

- hermanfenderson：Benefit Mode、捐赠收据/PDF、Monopolele 主题、WooCommerce 导入、商店运维文档。
- murpheyventures：Event Day Signs 商品目录、会员定价、Printify 脚手架（无调用方）。
- qhkm：QIMI 主题、roast log/newsletter、马来西亚店铺配置、硬编码 KV namespace。
- sco7ank：HYPEBEN 主题与默认值、`/` 改为编辑首页、`/products` 唯一目录入口、复制的后台编辑器。
- fangege01：catalog-only 模式、`/zh` i18n、`/collections` URL 重构、teal 主题、AI 商品工作流、导入 API。
- ravecreations：RAVE 主题、第三方身份服务、bun lockfile 切换、删除 create-minshop、全仓格式化。
- lll33lll：硬编码中文化、patch bot 工作流、实例 wrangler 配置、EdgeChat、主题来回切换。
- awonboro：Stripe 降级、折扣/税删除、目的地选择器删除、Ghana 店铺配置与文案。
- R5Industries：整体 BFF 架构与生成物。
- toredo13：默认分支净零，无可合并内容。

## 密钥与卫生问题

- `ravecreations/rave-store` 在 `scripts/sync-products.mjs:27` 提交了疑似有效的 MCP bearer token，并带作者本机路径、生产 D1 ID、自定义域名和 bucket 名。应先让作者轮换，任何情况下不要合并该文件。
- `fangege01/jersey-catalog` 在 `wrangler.jsonc` 提交生产 account ID 与 D1 UUID，并有硬编码 `fxfsource.com` origin 重写。
- `InTheBlacq-HQ` 提交共享 Secrets Store `store_id`、D1/account/analytics ID；Stripe sandbox 绑定没有任何代码读取。
- `lll33lll` 的 deploy workflow 在 job 级 env 暴露 `CLOUDFLARE_API_TOKEN`，`npm ci` 也继承该环境；先迁移再构建。
- `sco7ank` 把 `HYPEBEN` 与 `zh-CN` 写入上游默认值；`R5Industries` 删除 lockfile 导致 CI 无法通过。

## 建议推进顺序

1. Wave 0：上述六个上游缺陷修复，每项单独 PR + 回归测试。
2. Wave 1：halcycon #21/#25/#27/#31/#32/#33/#35；fangege01 工具链；murphey/sco7ank 小修；lll33lll 媒体选择器。
3. Wave 2：i18n 第一阶段（leo72321），作为产品决策。
4. Wave 2：Paystack、CHIP、区域运费、LabelProvider 栈。
5. Wave 2：评论模型、article/brand 模型、管理员改密、媒体回收站。
6. Wave 3：hermanfenderson 的路由/内容翻译/Printful、PayPal/SumUp、成员访问，只有在明确产品需求后再做。

## 附录

- 汇总文档：`/tmp/opencode/fork-review/SUMMARY.md`
- 逐 fork 报告：`/tmp/opencode/fork-review/reports/`
- fork 本地副本：`/tmp/opencode/fork-review/repos/`
- 评审基准：`c964bf74`，即本仓库当前 `main`
