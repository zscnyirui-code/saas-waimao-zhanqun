# 交叉评审报告：XR-DEPLOY-ACCESS-GATE-PAGE · 官网开放与 admin/ops 网页访问密码网关

- 评审任务：`XR-DEPLOY-ACCESS-GATE-PAGE`
- 任务编号：`DEPLOY-ACCESS-GATE-PAGE`（Wave 4 P1，PR #1437，合并提交 `974f0f34b76339a4d243422f29d16a01732e946e`，实现分支 `agent/gemini-www-public-no-basic-auth`）
- 实现作者（actor）：`gemini-swarm`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-deploy-access-gate-page`）执行，逐行复核 PR #1437（合并提交 `974f0f34`）新增的访问密码网关包、代理接入与部署脚本：

1. `packages/access-gate/src/index.ts`（305 行）：`accessGate`、`accessGateToken`、`safeNextPath`、`renderAccessGatePage`；
2. `apps/admin/src/proxy.ts`、`apps/ops/src/proxy.ts` 与 `infra/deploy/{nginx-residential-agent.conf,run-admin.mjs,run-ops.mjs,server-init.sh}`；
3. `packages/access-gate/tests/access-gate.test.ts`（148 行，14 组用例）、`tools/accept/tests/deploy-access-gate-page.test.mjs`（84 行，8 组部署守卫测试）与 `.eng/test-locks/deploy-access-gate-page-tests.json`。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：位于应用层最外层测试环境接入网关，独立于业务租户会话与数据库；`/api/health` 保持放行供本机探活，未配置密码时完全旁路不影响本地开发与单测。
- [x] **权限矩阵**：① `waimao_access` Cookie 存储以密码为密钥对固定上下文的 `HMAC-SHA256` 摘要（不可逆推出明文密码，更换密码旧 Cookie 自动失效），并设置 `HttpOnly`、`SameSite=Lax` 与 HTTPS 下 `Secure`；② 凭证比对采用定长 `safeEqual` 防止时序侧信道；③ `POST /__access` 校验 `sameOrigin(request)` 防跨站提交；④ 未带凭证访问 `/api/*` 返回 `401 JSON`（`access_password_required`），页面请求 `303` 跳转 `/__access?next=...`；⑤ 官网取消 Basic Auth 对公众开放，按服务器地址访问的旧后台入口仍保留 Basic Auth。
- [x] **幂等性**：`GET/HEAD /__access` 为纯无状态渲染，`POST /__access` 验证通过仅重写同值 HMAC Cookie 并 303 重定向，重复提交安全幂等。
- [x] **错误处理**：`safeNextPath` 严格拒绝非相对路径、`//`、`\`、控制字符、超 2048 长度与自环 `/__access`，杜绝开放重定向与重定向死循环；错误密码强制延迟 400ms 放慢暴力尝试且不写入 Cookie；不支持的 HTTP 方法返回 `405 Method Not Allowed`；所有响应头带 `cache-control: no-store`、`x-frame-options: DENY`、`x-robots-tag: noindex, nofollow`。
- [x] **敏感数据**：`run-admin.mjs` 与 `run-ops.mjs` 从 `site-password.txt` 读取密码注入应用环境且绝不打印密码；`renderAccessGatePage` 对 `appLabel`、`next` 与文案均经 `escapeHtml` 转义防 XSS；锁测全为合成数据，`secret-scan` 0 命中。
- [x] **规格逐条对照**：完整满足官网公开访问与测试服 `admin`/`ops` 网页访问密码网关需求，支持中英双语、暗色模式与 `min-height: 44px` 触控目标；两份锁定测试 SHA-256 均核验通过且 14/14 + 8/8 全部通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/access-gate/src/index.ts:102-111` | `sameOrigin` 在缺失 `Origin` 头时返回 `true`（兼容旧客户端或测试请求），而正常浏览器 `POST` 均会携带 `Origin` 头，且登录态依赖密码校验与 `SameSite=Lax` Cookie，当前风险可控；若需更严格防护可在存在 `Referer` 时补充同源核验。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 合并提交核查：`git show --stat 974f0f34` → 19 个文件变更（`+719 / -20`）
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/deploy-access-gate-page-tests.json` → `{ "ok": true, "checked": 2, "mismatches": [] }`
- 锁定验收测试（主仓实跑）：
  - `pnpm --filter @platform/access-gate exec vitest run tests/access-gate.test.ts` → `Test Files 1 passed (1)`，`Tests 14 passed (14)`（`461ms`）
  - `node --test tools/accept/tests/deploy-access-gate-page.test.mjs` → `tests 8 / pass 8 / fail 0`（`95ms`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/DEPLOY-ACCESS-GATE-PAGE-cross-review.md` → `ok: true`
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → `0` 处疑似密钥
