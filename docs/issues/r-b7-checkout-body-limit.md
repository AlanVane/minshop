# R-B7 结账表单先有界读取再解析

一句话：`/checkout`、`/express` 和 `/api/checkout` 的表单分支曾直接调用 `request.formData()`，在读到第一个字段前把整个 body 缓冲进内存。现在先用 `readBoundedText` 限 64 KiB，再用 `URLSearchParams` 解析 urlencoded；超限返回 413，multipart 返回 415。修复在 `78f8dea`。

## 背景

结账有两段表单：

- `/checkout` 的地址和运费步骤把字段 POST 回 `/checkout` 自身；
- `/express` 的方法选择器把 buy-now 或购物车字段 POST 给 `/api/checkout`；
- `/api/checkout` 的表单分支与 JSON 分支共用同一个入口，JSON 早已有 `MAX_JSON_BYTES` 的声明长度检查。

这三个入口只需要文本字段：`method`、`product_id`、`variant_id`、`extra`、地址、`shipping_label` 等。代码只用 `get` / `getAll` 读取，不处理文件。

`request.formData()` 会按 content-type 完整缓冲 body，之后才返回字段。请求大小只受平台限制和 checkout 限流（20/60s）兜底；并发的大 body 仍能在限流窗口内占用 Worker 内存和解析时间。

## 修复

`src/features/http/requestBody.ts` 新增 `readUrlEncodedForm(request, maxBytes)`：

1. 只接受 `application/x-www-form-urlencoded`（允许 `; charset=...`）。multipart 和缺失 content-type 直接返回 `unsupported_content_type`，不读取 body。
2. 交给已有的 `readBoundedText()`：`content-length` 先行拒绝，缺失或说谎时按流累计，超过 64 KiB 立即取消读取并返回 `null`。
3. 用 `URLSearchParams` 解析文本，重复键仍通过 `getAll` 读取。

三个路由把结果映射为：

- `too_large` → 413，正文用已有的 `checkout.pay.bodyTooLarge` 文案；
- `unsupported_content_type` → 415，空正文。正常浏览器表单从不发 multipart，这条路径只拦截非标准客户端。

`MAX_FORM_BYTES = 64 * 1024`，与 demo `/pay` 和 JSON checkout 的上限一致。GET 路径、字段校验、库存预留和 provider 跳转都没有改动。

## 代码位置（截至 78f8dea）

- `src/features/http/requestBody.ts:1-27` 的 `MAX_FORM_BYTES`、`readUrlEncodedForm()`
- `src/features/http/requestBody.ts:29-52` 的 `readBoundedText()`
- `src/pages/checkout.astro:46-62` 的 POST 分支
- `src/pages/express.astro:21-39` 的 POST 分支
- `src/pages/api/checkout.ts:73-77,198-205` 的表单分支

## 回归证据

- `src/features/http/requestBody.test.ts`：urlencoded 字段与重复键、带 charset、声明超限、流式超限、multipart、缺失 content-type。
- `test/scripts/checkout-form-body.test.mjs`：三个路由都先读 body 再取字段，413/415 存在，且不再出现 `formData()`。
- `test/integration/d1-integration.sh`：真实 Worker 上三个路由的超限 POST 都返回 413，multipart 返回 415；正常的 urlencoded POST 仍分别返回 200 的地址表单、200 的 express picker、303 到 `/checkout`。
- `npm run verify` 退出码 0：140 个测试文件、1464 个测试通过，`astro check` 548 个文件 0 错误 / 0 警告；日志 `/tmp/opencode/r-b7/verify.log`。

## 相关

- 评审条目：`docs/review-2026-12-09.md` 的 R-B7（P3 表）和“P3 处理状态”
- 待办：`docs/pending-tasks.md` 的 2026-12-13 重审
- 修复提交：`78f8dea`
- 相邻条目：`docs/issues/r-a7-opennode-hmac-timing.md`
