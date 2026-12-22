# 独立交叉评审报告：SITE-DOMAIN-TLS-ROLLBACK-PG

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `SITE-DOMAIN-TLS-ROLLBACK-PG`（模块 `C6` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1280 / `ccc8e708`（`2026-12-15T12:16:33Z`，分支 `agent/agy2-site-domain-tls-rollback-pg`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/admin/src/app/api/site/{domains,releases}` 全组 HTTP 写路由强制执行 `requireJsonMutationSession(request)`，并将 `auth.session.tenantId` 与 `auth.session.userId` 透传至 `packages/db-repositories/src/site-domain-rollback.ts` 在 PostgreSQL 租户上下文中执行，严格隔离多租户域名绑定、TLS 校验与版本回滚边界。

## 2. 权限矩阵

- 路径参数（如 `releaseId`）经 `isValidUuid` 校验，请求体经 `z.strictObject` 严格校验（拒绝未声明多余字段），非法输入即时返回 400/404 语义错误，杜绝越权操作与参数污染。

## 3. 幂等性

- 站点发布版本一键回滚通过 `rollbackSiteReleaseAtomicInDb` 实现数据库与磁盘静态产物路由切换的原子事务与失败回滚保护，端到端 pglite 锁测已验证 V1/V2 发布、域名验证状态流转及回滚后买家站磁盘冷读一致性。

## 4. 错误处理

- 业务不可回滚态返回结构化 422 响应，未知异常统一经 `mapRouteError(error)` 脱敏映射，不向客户端泄露数据库堆栈或内部路径；域名探测未通过时如实返回待探测/失败落库回执。
- 静态扫描全部 7 个 `.ts` 文件，危险调用命中 `0`、硬编码 `#hex` 色值命中 `0`。

## 5. 敏感数据

- 未向客户端透传数据库连接串、TLS 私钥或内部凭证；全仓密钥扫描 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/api/site/{domains/route.ts,domains/[domainId]/route.ts,domains/[domainId]/verify/route.ts,releases/route.ts,releases/[releaseId]/rollback/route.ts,runtime-config.ts}` 及 `packages/db-repositories/src/site-domain-rollback.ts`。
- 双文件锁测清单 `.eng/test-locks/site-domain-tls-rollback-pg-tests.json` 通过 `verify-tests`（`ok: true, checked: 2, mismatches: []`），`apps/admin` 单测 **2/2** 与 `packages/db-repositories` 单测 **4/4** 合计 **6/6 全部通过**，双包 `tsc -p tsconfig.json --noEmit` 退出码均为 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
