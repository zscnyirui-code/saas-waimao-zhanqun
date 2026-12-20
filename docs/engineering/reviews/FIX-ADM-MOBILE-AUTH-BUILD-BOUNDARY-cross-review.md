# 交叉评审报告：XR-FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY · 商户移动审批登录态后台生产构建边界修复

- 评审任务：`XR-FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY`
- 任务编号：`FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY`（P0，PR #1335，合并提交 `55da2543`，实现分支 `agent/agy2-fix-adm-mobile-auth-build-boundary`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-fix-adm-mobile-auth-build-boundary`）执行，逐行核查 PR #1335（`55da2543`）新增与修改的实现及独立锁定测试套件，并在本地实测门禁：

1. `apps/admin/src/components/mobile/mobile-return-url.ts`（`+59` 行，现 60 行）：新增客户端/服务端双端安全纯函数模块，承载 `sanitizeMobileReturnPath` 与 `buildMobileLoginRedirectUrl`，零外部与服务端模块依赖；
2. `apps/admin/src/components/mobile/mobile-auth-guard.ts`（`+4 / -39` 行，现 20 行）：保留服务端 `requireMobileSession` 守卫逻辑，改为从 `./mobile-return-url` 引入并原样重导出 `buildMobileLoginRedirectUrl` 与 `sanitizeMobileReturnPath`，向后兼容既有服务端调用方（`apps/admin/src/app/mobile/page.tsx` 与 `apps/admin/src/app/mobile/approvals/page.tsx`）；
3. `apps/admin/src/components/mobile/mobile-auth-loop.tsx`（`+1 / -1` 行，现 91 行）：`'use client'` 组件将 `buildMobileLoginRedirectUrl` 导入源从 `./mobile-auth-guard` 切换为 `./mobile-return-url`，彻底切断客户端打包闭包对 `@/server/session` 与 `next/headers` 的传递依赖；
4. `apps/admin/tests/fix-adm-mobile-auth-build-boundary.test.ts`（`+481` 行，7 项锁定测试）：覆盖静态闭包与运行时 `next/headers` 零加载边界校验、开放重定向与 `/login` 自循环拦截、服务端守卫重导出与重定向摘要一致性、双语 401 告警语义与触控热区、以及 `MobileApprovalWorkbench` 遭遇 401 时保留在途草稿输入；
5. `.eng/test-locks/fix-adm-mobile-auth-build-boundary-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`mobile-return-url.ts` 为无状态纯函数模块，不读写任何会话、租户上下文或数据库状态；`mobile-auth-guard.ts` 中的 `requireMobileSession` 仍通过 `@/server/session` 的 `currentSession()` 获取受控服务端 `AdminSession`，客户端组件无法伪造或越界触碰服务端会话模块。
- [x] **权限矩阵**：全仓 `grep` 核实仅服务端页面 `apps/admin/src/app/mobile/page.tsx` 与 `apps/admin/src/app/mobile/approvals/page.tsx` 引用 `mobile-auth-guard.ts`；未登录或会话失效时服务端强制 `redirect(buildMobileLoginRedirectUrl(returnPath))` 跳转登录页，已登录则返回 `AdminSession` 放行；客户端 `mobile-auth-loop.tsx` 仅负责 401 态提示与重登跳转链接构造。
- [x] **幂等性**：`sanitizeMobileReturnPath` 与 `buildMobileLoginRedirectUrl` 为确定性纯函数，重复调用输出一致；拦截 `/login`、`/login/`、`/login?...`、`/LOGIN?...`、`/login/reset` 等路径回退至默认页 `/mobile/approvals`，避免登录页自循环重定向。
- [x] **错误处理**：`sanitizeMobileReturnPath` 对非字符串、空值/纯空白、非单斜杠开头、双斜杠 `//`、含反斜杠 `\`、含控制字符（`0x00..0x1f` / `0x7f`）及 `new URL(...)` 解析异常均安全回退至经 `normalizeSafeFallback` 校验的默认路径；`MobileApprovalWorkbench` 在 401 响应下保留待审卡片与用户已输入的在途退回备注草稿，并通过 `role="alert"` + `aria-live="assertive"` 诚实提示重登。
- [x] **敏感数据**：`mobile-return-url.ts` 零 `next/headers`、`next/navigation`、`@/server/*`、`cookies`、`currentSession`、`requireSession` 或 `'use server'` 依赖，杜绝服务端模块及 Cookie/会话实现泄漏进客户端 Bundle；开放重定向防护使用 RFC 2606 占位源 `https://admin.local.invalid` 严格校验 `parsed.origin` 与 `parsed.pathname`；密钥扫描 0 命中。
- [x] **规格逐条对照**：Client/Server 构建边界彻底解耦（静态依赖闭包扫描覆盖 `components/mobile` 与 `app/mobile` 下全部 `use client` 文件，运行时动态加载 `mobile-return-url`、`mobile-auth-loop` 与 `mobile-approval-workbench` 均未触发 `next/headers` 求值）；双兼容参数 `/login?next=<encoded>&returnTo=<encoded>` 保留合法相对路径、query 与 hash；`mobile-auth-guard.ts` 保持既有导出签名 100% 兼容；双语（`zh-CN` / `en`）文案及 `min-h-11`（44px）触控热区完整达标。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | `mobile-return-url.ts` 纯函数边界干净、无服务端依赖泄漏，开放重定向与 `/login` 自循环拦截完备；`mobile-auth-guard.ts` 正确重导出并保持服务端守卫语义；`mobile-auth-loop.tsx` 已切断对 `mobile-auth-guard` 的引用。 | 读代码、全仓引用 grep 与本地门禁实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/fix-adm-mobile-auth-build-boundary-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测（复用主仓 7da8196d 依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/fix-adm-mobile-auth-build-boundary.test.ts)` → `1 passed (1)`，`7 passed (7)`（耗时 1.46s）
- 类型检查（复用主仓 7da8196d 依赖）：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-ADM-MOBILE-AUTH-BUILD-BOUNDARY-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
