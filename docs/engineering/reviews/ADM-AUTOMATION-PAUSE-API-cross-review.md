# 交叉评审报告：XR-ADM-AUTOMATION-PAUSE-API · 商户后台自动化一键暂停读写接口（`GET/PUT /api/automation/pause`）

- 评审任务：`XR-ADM-AUTOMATION-PAUSE-API`
- 任务编号：`ADM-AUTOMATION-PAUSE-API`（Wave 4 Track-1 P1，PR #1462，合并提交 `0dc88e7a`，实现分支 `agent/agy2-adm-automation-pause-api`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy2` 异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-automation-pause-api`）执行，逐行核查 PR #1462（`0dc88e7a`）全部代码与锁测清单，并在真实全量迁移 PGlite 上复跑锁定测试：

1. `apps/admin/src/app/api/automation/pause/route.ts`（`+301` 行）：`GET` 与 `PUT` 路由处理器；
2. `apps/admin/tests/adm-automation-pause-api.test.ts`（`+303` 行，7 组真实 PGlite 集成测试，覆盖 401/403、租户暂停与恢复、幂等重复暂停、平台暂停锁定返回 409、跨租户隔离与审计日志落库）；
3. `.eng/test-locks/adm-automation-pause-api-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`GET`（只读事务）与 `PUT`（读写事务）均通过 `requireApiSession` / `requireJsonMutationSession` 绑定已认证会话主体并在 `db.asTenant({ ...session, actor: 'MEMBER' })` 中执行；所有查询和更新严格带 `WHERE tenant_id = $1::uuid` 且受 `automation_switch` / `social_post` / `audit_log` 行级安全策略保护；`platform_automation_switch` 仅按全局 `ALL` 或当前租户自身 `industry_pack` 匹配，绝不跨租户泄露。
- [x] **权限矩阵**：未登录返回 `401`；非 `ACTIVE` 成员或非活跃租户在 `GET`/`PUT` 均返回 `403 forbidden`；`PUT` 写操作通过 `FOR SHARE OF t, m` 与 `app_member_can($1::uuid, 'autopilot.grant', 'write')` 严格鉴权（无权成员返回 `403`）；恢复操作仅允许更新 `paused_by_type = 'TENANT'` 行，当存在平台级暂停时拒绝恢复并返回 `409 conflict`，确保商户无法绕过平台急停。
- [x] **幂等性**：暂停写入采用 `INSERT INTO automation_switch ... ON CONFLICT DO NOTHING RETURNING id`，重复提交暂停幂等收敛且仅在真实新建记录时写入 `audit_log`；恢复操作对未恢复的租户开关执行条件更新，已恢复时零重复审计写入。
- [x] **错误处理**：默认失败关闭（fail-closed）。`PUT` 限制请求体最大 `4096` 字节、拒绝跨源请求与非 JSON 类型，并以 `z.object(...).strict()` 拦截未知或非法字段返回 `400 invalid_input`；异常经 `mapRouteError` 映射，不泄露内部堆栈。
- [x] **敏感数据**：响应统一携带 `Cache-Control: private, no-store`，仅返回暂停状态、范围、原因、时间与待发队列计数，不含第三方 OAuth 令牌、成员邮箱或买家数据；测试使用合成数据，密钥扫描 0 命中。
- [x] **规格逐条对照**：完整复用既有 `automation_switch` / `platform_automation_switch` 表结构，兼容 `all_automation`/`ALL` 与 `social_dispatch`/`social.post` 契约，完整记录 `automation.paused` / `automation.resumed` 审计日志；锁单指纹与 7/7 真实 PGlite 用例全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/api/automation/pause/route.ts:147,153,161` | `receiptId` 与 `switches[].id` 直接返回了 `automation_switch.id` / `platform_automation_switch.id` 原始 UUID；虽受认证会话与租户隔离保护，建议后续在前端展示层统一做短编号格式化或截断呈现。 | 读代码核验 | 非阻塞（租户会话内可控） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-automation-pause-api-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 全量迁移 PGlite 锁定测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-automation-pause-api.test.ts` → `1 passed (1)`，`7 passed (7)`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-AUTOMATION-PAUSE-API-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
