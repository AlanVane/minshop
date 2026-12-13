# R-A7 OpenNode webhook 的 HMAC 改为常量时间比较

一句话：OpenNode webhook 曾用 `hashed_order !== expected` 校验 HMAC，字符串比较在首个差异处短路，理论上留出逐字节试探签名前缀的 timing 信号。现在改用代码库已有的 `constantTimeEqual()`，修复在 `e2f1a2d`。

## 背景

OpenNode 的 webhook 是 `application/x-www-form-urlencoded`，签名规则为 `hashed_order = hex(HMAC-SHA256(api_key, charge_id))`。签名只覆盖 charge id，所以它证明的是“这次回调可信”，不是“body 里的 status 可信”。

`verifyWebhook()` 验签后不采用 body 的 status，而是调用 `settleOpenNodeCharge()` 重新查 OpenNode API，以 API 返回的状态结算。webhook 路由和过期 sweep 共用这条路径，这一点与 R-A6 的背景相同。

校验逻辑在 `src/features/payments/opennode.ts`：

1. 从 body 取 `id` 和 `hashed_order`；
2. 用 `hmacSha256Hex(apiKey, id)` 算出 expected；
3. 比较两者，不等则抛 `OpenNode: bad webhook signature`。

## 触发与症状

旧代码：

```ts
if (hashedOrder.toLowerCase() !== expected) {
  throw new Error("OpenNode: bad webhook signature");
}
```

`!==` 的规范语义是逐个 UTF-16 code unit 比较，遇到第一个不同就返回。远程攻击者构造不同前缀的 `hashed_order` 并测量响应时间，理论上可以逐字节确定 expected 的 64 个 hex 字符，最终伪造任意已知 charge id 的签名。

实际影响有限：

- 伪造的签名只能让服务器对某个 charge 提前回查一次，结算与否仍由 OpenNode API 决定，无法把未付 charge 变成 paid；
- 探针每次都会触发一次真实的 OpenNode API 调用，需要大量样本；网络抖动、Worker 调度和上游延迟远大于字符串比较的耗时；
- JS 引擎可能按块而不是逐字节比较，前缀信号能否稳定观测取决于实现。

结论是“可利用性低”，不是“没有漏洞”。常量时间比较几乎没有成本，没有理由保留差异。

## 根因

`verifyWebhook()` 手写了字符串比较，没有复用 `src/features/auth/session.ts` 里已有的 `constantTimeEqual()`。同一个 helper 已经用于会话签名和登录凭据校验，OpenNode 适配器漏掉了。

## 修复

- `verifyWebhook()` 改为 `if (!constantTimeEqual(hashedOrder.toLowerCase(), expected))`。
- `constantTimeEqual()` 先比较长度（HMAC 输出定长，不泄露秘密），再对每个 code unit 做 `|=` 累积，循环不提前退出。
- 签名算法、body 解析、错误信息和结算路径都没有改，正常请求的行为不变。

## 代码位置（截至 c8a37e3）

- `src/features/payments/opennode.ts:189-204` 的 `verifyWebhook()`
- `src/features/payments/opennode.ts:102-111` 的 `hmacSha256Hex()`
- `src/features/auth/session.ts:31-36` 的 `constantTimeEqual()`

## 回归证据

- `src/features/auth/session.test.ts`：`constantTimeEqual` 的相等、不等、长度不等用例。
- `src/features/payments/opennode.test.ts`：伪造的 `hashed_order` 被拒且不调用 OpenNode API；合法签名继续走结算。
- 常量时间性质本身不适合用单测断言，回归靠复用已有测试的 helper 加代码评审。
- `npm run verify` 在 `c8a37e3` 上退出码 0：139 个测试文件、1436 个测试；日志 `/tmp/opencode/review-2026-12-13/verify-underpaid-review.log`。

## 相关

- 评审条目：`docs/review-2026-12-09.md` 的 R-A7（P3 表）和“P3 处理状态”
- 待办：`docs/pending-tasks.md` 的 2026-12-13 重审
- 修复提交：`e2f1a2d`（与 R-A6 等 P3 同批）
- 相邻条目：`docs/issues/r-a6-opennode-underpaid-review.md`
