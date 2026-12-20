# 独立交叉评审报告：D5-CHAT-WIDGET-LEAD-BRIDGE

- **评审任务 ID**：`XR-D5-CHAT-WIDGET-LEAD-BRIDGE`
- **原任务 ID**：`D5-CHAT-WIDGET-LEAD-BRIDGE`（PR #1172，合并提交 `71bf5e2b09cd4512e14a4a57430dd0c660d00de4`，锁测清单 `.eng/test-locks/d5-chat-widget-lead-bridge-tests.json`）
- **实现作者（actor）**：`gemini-agy1`
- **评审作者（actor）**：`gemini-agy3`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/renderer/src/buyer-chat-widget.ts`
- `apps/storefront-worker/src/api.ts`
- `apps/storefront-worker/src/index.ts`
- `packages/crm-inquiries/src/spam-and-intake.ts`
- `apps/storefront-worker/tests/d5-chat-widget-lead-bridge.test.ts`
- `.eng/test-locks/d5-chat-widget-lead-bridge-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/d5-chat-widget-lead-bridge-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/storefront-worker && ../../node_modules/.bin/vitest run tests/d5-chat-widget-lead-bridge.test.ts && ../../node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`1 passed (1)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/D5-CHAT-WIDGET-LEAD-BRIDGE-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过

## 3. J2-04 六维清单

### 租户隔离
- `/_api/inquiry` 与 `/_api/chat` 始终仅通过请求 `Host` 经 `resolvePublishedSiteByHost` / `resolveTenantIdByHost` 解析权威 `tenantId` 与 `releaseId`，完全忽略客户端 JSON 载荷中的任何 `tenantId` 或 `siteId` 字段。
- `issueChatLeadHandoffToken` 与 `verifyChatLeadHandoffToken` 将 `tenantId`、规范化 `hostname`、`sessionId` 与 30 分钟过期时间戳一并纳入 HMAC-SHA256 签名载荷并以 `timingSafeEqual` 恒定时间比对，跨租户或跨域名重放令牌一律返回 `403`。

### 权限矩阵
- `verifySameOriginRequest` 对 `Sec-Fetch-Site`、`Origin` 与 `Referer` 执行严格同源主机及协议校验；`leadHandoffToken` 分支额外要求必须存在同源来源头（`hasOriginProvenance`）、仅限 `entryKind === 'AI_CHAT_HANDOFF'`，且再次经过服务端 `verifyServerTurnstileToken(runtime, tenantId, handoffProof, 'chat_lead_handoff')` 校验，未开启隐式免验证后门。
- 买家隐私同意不可推断：`parseExplicitJsonInquiryConsent(body.consent)` 在核销令牌与写入询盘前强制校验明确同意，未勾选同意时直接以 `validation_failed` 拒绝受理。

### 幂等性
- 客户端浮窗留资桥接提交强制携带满足 `IDEMPOTENCY_KEY_RE` 的 `idempotencyKey`，无论走真库 `acceptPublicInquiryInDb` 还是内存 `crmInquiries.submitInquiry`，同键重复提交均安全幂等收敛，不会重复创建线索或重复扣费。

### 错误处理
- 对超长 Turnstile 令牌、重复传入 `cf-turnstile-response` 与 `turnstileToken`、非法邮箱或超长字段，`prevalidatePublicInquiryFields` 与入参守卫均在消耗下游资源前返回结构化 `400/422/403` JSON 响应并附带 `X-Robots-Tag: noindex`。
- Turnstile 适配器缺失或异常时统一返回 `503 service_unavailable` 失败关闭。

### 敏感数据
- 运行时 HMAC 密钥通过 `WeakMap<PlatformBackendRuntime, Buffer>` 在进程内存中按实例随机生成，不落盘、不硬编码、不随响应泄漏；错误消息不含内部堆栈或密钥信息，`secret-scan.mjs` 扫描零命中。

### 规格逐条对照
- **D5 客服浮窗同意留资转询盘闭环**：买家在客服对话浮窗显式勾选隐私同意并提交联系方式后，前端携带同会话签发的 `leadHandoffToken` 提交 `AI_CHAT_HANDOFF` 询盘并展示受理回执。
- **首次渠道归因保留**：`packages/crm-inquiries/src/spam-and-intake.ts` 在非垃圾且非合成探针条件下，为 `entryKind === 'AI_CHAT_HANDOFF'`（即使未显式附带 `productIds`）保留首次 UTM / 社媒帖子归因记录，与 D1/F2 归因口径一致。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/storefront-worker/src/api.ts` (L13–22) | `runtimeHmacKeys` 采用进程内 `WeakMap` 随机密钥，单实例重启或多 Worker 进程水平扩展时跨实例交接令牌会失效并返回 403 提示重试；后续多节点部署可派生自 `PLATFORM_SIGNING_SECRET` 子密钥。 | 后续演进建议 |

## 5. 结论

经独立逐行源码审阅与本地门禁实测，`D5-CHAT-WIDGET-LEAD-BRIDGE`（PR #1172）在租户主机归属绑定、同源与服务端双重令牌校验、明确隐私同意门禁、幂等落库及 `AI_CHAT_HANDOFF` 归因上实现严密，未发现阻塞性缺陷，评审结论为 `APPROVED`。
