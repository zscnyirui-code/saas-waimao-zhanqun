# 交叉评审报告：XR-ADM-SEO-META-REDIRECT-API · 逐页 SEO 元数据、站点模板与站内 301 重定向接口

- 评审任务：`XR-ADM-SEO-META-REDIRECT-API`
- 任务编号：`ADM-SEO-META-REDIRECT-API`（Wave 4 Track-1 P1，PR #1463，合并提交 `5844ba2c`，实现分支 `agent/agy2-adm-seo-meta-redirect-api`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy2` 异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-seo-meta-redirect-api`）执行，逐行核查 PR #1463（`5844ba2c`）新增的 `_lib/{handlers,service,validation}.ts` 与全部路由入口及锁定 PGlite 集成测试：

1. `apps/admin/src/app/api/seo/_lib/validation.ts`（`+271` 行）：安全路径规范化、危险协议与开放重定向拦截、自重定向/重复源路径/多跳成环检测（`MAX_REDIRECT_HOPS = 12`）；
2. `apps/admin/src/app/api/seo/_lib/handlers.ts`（`+240` 行）与 `service.ts`（`+604` 行）：统一会话认证、同源校验、有界请求体读取与 `db.asTenant` 真库读写服务；
3. `apps/admin/tests/adm-seo-meta-redirect-api.test.ts`（`+618` 行，7 组全量迁移 PGlite 集成测试）；
4. `.eng/test-locks/adm-seo-meta-redirect-api-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：所有读/写路由通过 `requireApiSession` / `requireJsonMutationSession` 绑定会话主体，并在 `db.asTenant({ ...session, actor: 'MEMBER' })` 事务内执行，严格受 `site` / `page` / `redirect_rule` 行级安全策略与 `tenant_id` 条件约束；URL 中的 `siteId`/`pageId` 均做 UUID 格式校验并在本租户上下文内解析，绝不跨租户越权读写。
- [x] **权限矩阵**：未登录一律 fail-closed 返回 `401`；`POST`/`PUT`/`PATCH` 写操作通过 `requireJsonMutationSession` 校验同源 `Origin` 与 JSON 类型；`DELETE` 显式校验 `originHeader === url.origin`（跨源返回 `403 forbidden`）；服务层核对活跃成员角色与编辑权限。
- [x] **幂等性**：逐页 meta 更新、站点级 SEO 模板更新与批量 `PUT` 重定向替换均支持幂等重放，批量替换在单事务内完成整表一致性校验（去重与成环检测）后再提交。
- [x] **错误处理**：默认失败关闭（fail-closed）。`normalizeSafePath` 拦截 `javascript:`/`data:`/`vbscript:` 等危险协议（`ILLEGAL_PROTOCOL`）、外链 scheme 与 `//`/`/\`（`OPEN_REDIRECT`）、`.`/`..` 路径穿越、控制字符与超长路径；`detectRedirectCycleOrDuplicate` 拦截自跳转、重复源与超过 12 跳循环并明确返回错误码；异常经 `mapRouteError` 映射不泄露堆栈。
- [x] **敏感数据**：响应统一携带 `Cache-Control: private, no-store`，仅返回当前租户站点与页面的 SEO 元数据及站内路径重定向规则，不涉及买家 PII 或凭据；测试使用合成数据，密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖逐页 meta、站点级 SEO 模板与站内 301 重定向 CRUD + 批量替换（兼顾 `/api/seo/*` 与 `/api/merchant/*`、`/api/sites/*` 兼容路由），锁单指纹与 7/7 真实 PGlite 集成测试全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/api/seo/_lib/handlers.ts:218` | `handleDeleteRedirect` 在从请求体回退读取 `id` 时直接调用 `request.text()`，未像 `POST`/`PUT` 那样显式设置最大字节上限；虽受认证会话与同源校验保护，后续建议统一改用有界请求体读取工具。 | 读代码核验 | 非阻塞（仅认证同源会话可触达） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-seo-meta-redirect-api-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 全量迁移 PGlite 锁定测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-seo-meta-redirect-api.test.ts` → `1 passed (1)`，`7 passed (7)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-SEO-META-REDIRECT-API-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
