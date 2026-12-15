# 交叉评审：XR-LAUNCH-P0-ADMIN-CORE-WIRING · 商户端核心链路真库接线

- 评审任务：`XR-LAUNCH-P0-ADMIN-CORE-WIRING`
- 被评审任务：`LAUNCH-P0-ADMIN-CORE-WIRING`（PR #1213，合并时间 `2026-12-14T17:49:16Z`，分支 `agent/agy1-launch-p0-admin-core-wiring`）
- 实现作者：`agy1`
- 评审作者：`gemini-swarm`
- 评审结论：`APPROVED`
- 评审日期：2026-12-15

## 一、评审范围与证据基线

本次独立交叉评审覆盖 PR #1213 全量 39 个变更文件（`+7534 / -165`），重点逐行核查：
- 服务端真库模块：`apps/admin/src/server/onboarding-markets.ts`、`merchant-catalog-ledger.ts`、`site-releases.ts`、`merchant-inquiries-workbench.ts`、`merchant-quotes-payments.ts` 与 `api-http.ts`；
- Next.js API 路由层：`apps/admin/src/app/api/merchant/**` 全量路由处理器；
- 桌面端页面接线：`apps/admin/src/components/desktop/` 下 5 个工作台视图（onboarding / catalog / sites / inquiries / quotes）；
- 数据库触发器与锁定测试：`packages/db/migrations/0610_e1_quote.sql`（第 523 行 `quote_version.content_sha256` 触发器）及 `.eng/test-locks/launch-p0-admin-core-wiring-tests.json` 锁定的 API/UI 回归测试。

## 二、必查六维核验

### 1. 租户隔离
- **通过**。全部 5 个服务端模块均严格通过 `db.asTenant({ ...session, actor: 'MEMBER' })` 在 `DB_ENTRY=admin`（`app_user`）会话上下文内执行查询与写入，SQL 条件均绑定数据库会话函数 `app_tenant_id()` 与 `app_user_id()`，不信任前端传入的 `tenantId` 或 `userId`。
- 锁定 API 测试 `launch-p0-admin-core-wiring-api.test.ts` 已对跨租户读取与写入执行断言（Tenant B 列表为空、详情与操作返回 `404`）。

### 2. 权限矩阵
- **通过**。写操作与敏感读操作均经 `app_member_can(...)` 校验细粒度权限（`fact.manage`、`product.manage`、`page.edit`、`site.publish`、`inquiry.view`、`inquiry.reply`、`quote.create`、`quote.send`、`payment_request.create`）。
- 已核实 `SALES` 角色在 `quote.send` 被拒绝返回 `403` 且仅能访问名下跟进记录（own-only）；`VIEWER` 角色在询盘与报价接口中买家 PII 字段被稳定脱敏（`buyerEmail: null`、`buyerPhone: null`、`toEmail: '***'`）。

### 3. 幂等性
- **通过（含 1 项低危/改进建议见下文 F1）**。服务端报价发送、收款请求创建、发布与回滚均基于数据库状态机与唯一/幂等约束保护；`quote_version.content_sha256` 由 `0610_e1_quote.sql` 第 523 行触发器自动计算，避免应用层哈希漂移。

### 4. 错误处理
- **通过**。`apps/admin/src/server/api-http.ts` 统一强制 `Cache-Control: private, no-store`、同源 `Origin` 校验、`application/json` 媒体类型检查（非 JSON 返回 `415`）、UTF-8 请求体上限拦截（超限返回 `413`）、原型链污染键拒绝（`__proto__` / `constructor` / `prototype`）以及 `z.strictObject` 严格入参校验；`mapRouteError` 保持 fail-closed，不向客户端泄露堆栈或原始数据库错误。

### 5. 敏感数据
- **通过**。未引入任何真实密钥、真实邮箱或硬编码生产凭据；响应头禁用共享缓存；`VIEWER` 权限脱敏逻辑完整；真实/沙盒状态徽章（`SANDBOX_QUEUE`、`PSP_SANDBOX`、`OFFLINE_MANUAL`）保持诚实标注，无将沙盒通道伪装为真实外发或实收的行为。

### 6. 规格逐条对照
- **通过**。覆盖商户建站闭环 5 大核心页面（建站引导与市场、产品与事实台账、站点发布与回滚、询盘工作台、报价与收款请求）真库读写接线，且 `.eng/test-locks/launch-p0-admin-core-wiring-tests.json` 同时锁定 API（`cc2fa9c0...`）与 UI（`4384375b...`）两份回归测试，无修改已执行迁移或全局台账。

## 三、非阻塞观察与后续改进建议

未发现阻塞上线的高危或数据完整性缺陷，记录 3 项低危/体验改进建议供后续分片跟进：

| 编号 / 严重度 | 文件与位置 | 观察与建议 |
|---|---|---|
| F1 / 低（体验） | `apps/admin/src/components/desktop/sales-quotes.tsx`（`handleCreatePaymentRequest`） | 前端生成的 `idempotencyKey` 固定为 `` `ui-pr-${activeQuote.id.slice(0, 18)}` ``，未包含 `milestoneSeq` 或随机 nonce；同一报价创建第二笔分期收款请求或过期后重试时可能触发 `409` 冲突。建议拼入里程碑序号或前端提交幂等键。 |
| F2 / 低（已有后续任务） | `apps/admin/src/server/site-releases.ts`（`rollbackSiteRelease`） | 回滚当前仅调用 `c6_member_publish_release` 切换数据库 `site.current_release_id`，在配置了 `storefrontTarget` 时未同步触发静态产物原子切换（与 `triggerExplicitSitePublish` 行为略有差异）。该能力已在 P1 任务 `SITE-DOMAIN-TLS-ROLLBACK-PG` 中规划闭环。 |
| F3 / 低（体验） | `apps/admin/src/components/desktop/sales-inquiries.tsx`（`loadStudioDetail`） | 初始兜底回复草稿包含字面占位符 `[TBD]`，而 `clearPendingAction` 清空 UI 的 `pendingFields` 数组时未校验正文中是否仍残留 `[TBD]`。建议发送前或清空待确认项时增加正文占位符提示。 |

## 四、复核结论

PR #1213（`LAUNCH-P0-ADMIN-CORE-WIRING`）在租户隔离、权限矩阵、错误处理、敏感数据保护与规格覆盖六个维度均达标，零安全或数据一致性阻断项，评审结论为 `APPROVED`。
