# 交叉评审报告：XR-ADM-SEO-REDIRECTS · 301/302 重定向规则配置、图环路校验、批量预检与路径解析模拟工作台

- 评审任务：`XR-ADM-SEO-REDIRECTS`
- 任务编号：`ADM-SEO-REDIRECTS`（P1，PR #1359，合并提交 `ccff03b6`，实现分支 `agent/agy2-adm-seo-redirects`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-seo-redirects`）执行，逐行核查 PR #1359（`ccff03b6`）新增的 `apps/admin/src/app/seo/redirects/` 目录及独立锁定测试套件，并在本地实测回归：

1. `apps/admin/src/app/seo/redirects/page.tsx`（63 行）：RSC 入口，接入 `requireSession()`、`getLocale()`、`isUnprovisionedLocalDemoSession(session)` 与 `AppShell`；未开通演示态渲染 `LocalDemoNotice`，正式态挂载 `RedirectsWorkbench`（`key={randomUUID()}`）。
2. `apps/admin/src/app/seo/redirects/error.tsx`（7 行）与 `loading.tsx`（5 行）：分别复用 `RouteError` 与 `RouteSkeleton`。
3. `apps/admin/src/app/seo/redirects/redirects-model.ts`（943 行）：纯领域模型与重定向图校验器（无 `'use client'`，RSC/客户端安全复用），包含 UUID 脱敏、源/目标路径严格规范化、危险协议与开放重定向拦截、有向图自环/重复源/任意跳数闭环检测与多跳告警归并、批量 CSV/逐行预检、离线路径解析模拟器及 API 响应解析。
4. `apps/admin/src/app/seo/redirects/redirects-workbench.tsx`（1076 行）：工作台主组件，覆盖 `loading` / `connected` / `local-draft` / `error` / `forbidden` 五态、图概览指标卡、多跳链式告警、301/302 新增/编辑表单、一键展平、`<search>` 筛选区、桌面端语义化 `<table>`（含 `caption` 与 `scope="col"`/`scope="row"`）与 390px 移动端堆叠卡片视图。
5. `apps/admin/src/app/seo/redirects/redirects-batch-panel.tsx`（218 行）：批量 CSV / 逐行导入预检面板，汇总总行数/通过/拦截/多跳告警并逐行展示拦截原因与环路路径。
6. `apps/admin/src/app/seo/redirects/redirects-simulator-panel.tsx`（159 行）：离线路径解析模拟器，逐跳展示命中规则、状态码与保留的查询参数，零外部网络请求。
7. `apps/admin/src/app/seo/redirects/redirects-delete-dialog.tsx`（176 行）：原生 `<dialog>` 二次确认删除模态框（`showModal()`，无冗余 `role="dialog"` / `aria-modal`，含焦点回退与异步删除期间取消锁定）。
8. `apps/admin/src/app/seo/redirects/messages.zh-CN.json` 与 `messages.en.json`（各 167 行）：中英双语严格对称（143/143 键）。
9. `apps/admin/tests/adm-seo-redirects.test.ts`（1100 行，10 项锁定测试）及 `.eng/test-locks/adm-seo-redirects-tests.json`。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 获取 `session.tenantId` / `session.userId` 并经 `buildDefaultRedirectsContext` 脱敏为 `WSP-*` / `ACT-*` / `SIT-*`；请求 URL 经 `buildSiteRedirectsUrl(apiSiteSegment)` 使用 `encodeURIComponent(segment)` 构造 `/api/sites/:siteId/redirects`；`normalizeTargetPath` 针对绝对 `https://` 目标仅放行 `allowedHosts` 白名单主机名，未授权域名与 `//`、`/\\`、`user@host` 均被拦截为 `OPEN_REDIRECT`。
- [x] **权限矩阵**：未开通演示态渲染 `LocalDemoNotice` 而不拉取或伪造落库数据；后端返回 `401` / `403` 时切换为 `forbidden` 状态、清空规则数组并禁用交互区与表单提交，仅保留重试加载按钮；返回 `404` / `501` 时诚实降级为 `local-draft` 并显示明显横幅提示，绝不伪造已落库回执。
- [x] **幂等性**：新增/编辑/展平/批量提交期间通过 `submitting` / `batchCommitting` 禁用按钮防连点；删除弹窗在 `deleting` 期间阻止 `cancel` 事件及遮罩点击关闭；`validateRedirectCandidate` 与 `parseRedirectsListPayload` 拦截重复源路径（`DUPLICATE_SOURCE`）；批量预检 `preflightBatchRedirects` 逐行将已接受规则加入工作集 `workingRules`，实现批内冲突与批内成环递增校验。
- [x] **错误处理**：编辑表单、批量表单与模拟器表单均启用 `noValidate` 并配套 `aria-invalid`、`aria-describedby`、`role="alert"` 与错误聚焦；`loadRules` 对网络异常、非 `2xx` 与非法响应体均落入 `error` 态并提供重试；`parseRedirectsListPayload` 安全过滤非法记录并保留 `allowedHosts`；删除失败在弹窗内显示 `role="alert"` 且不关闭对话框。
- [x] **敏感数据**：全目录零 `dangerouslySetInnerHTML`、零 `innerHTML`、零硬编码十六进制色值、零 `100vw`；`redactRawUuid` 与 `toShortReferenceCode` 拦截 36 位 UUID 进入 DOM，确保租户/用户/站点/规则原始 UUID 不泄露；`normalizeSourcePath` / `normalizeTargetPath` / `simulateRedirectResolution` 均先剥离 ASCII 控制字符与空白后再校验 `javascript:` / `data:` / `vbscript:` / `http:` 等危险协议。
- [x] **规格逐条对照**：完整实现 UI-SEO-02 要求的 301/302 规则配置、图环路检测（含自环、多跳链告警与一键展平）、批量 CSV/逐行预检与离线路径解析模拟器；样式全部复用 Tokens v2 变量（`--radius-card`、`--radius-control`、`--radius-pill`、`--shadow-card`、`--shadow-floating`、`bg-surface`、`text-ink` 等）；触控热区满足 `min-h-11`；桌面语义化表格与 390px 堆叠卡片双端兼容；143/143 中英双语文案键严格对称。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无（建议项） | `apps/admin/src/app/seo/redirects/redirects-workbench.tsx:121-131` | `useEffect` 依赖 `[props, loadRules]` 并带 `biome-ignore`；当前 RSC 入口每次挂载传入 `key={randomUUID()}` 不会误触发，但若未来被客户端父组件直接复用且父级重渲染频繁，可能触发不必要的 `loadRules()` 重拉，建议后续按需收窄为 `[apiSiteSegment, loadRules]`。 | 读代码推断（非阻塞） | 仅建议记录，不阻塞合并 |
| 无（测试环境提示） | `apps/admin/tests/adm-seo-redirects.test.ts` | vitest 运行 stderr 提示 `The tag <search> is unrecognized in this browser.`，系 happy-dom / React 对合法 HTML5 `<search>` 地标元素的提示，不影响断言通过与现代浏览器语义。 | 本地实测 | 无需修改 |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-seo-redirects-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试与类型检查：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-seo-redirects.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → `Test Files 1 passed (1)`，`Tests 10 passed (10)`（3.53s），`tsc` 退出码 `0`
- i18n 对称性与禁用模式扫描：`messages.zh-CN.json` vs `messages.en.json` → `zh only: []`、`en only: []`、`143 / 143` 键；代码零 `100vw`、零 `dangerouslySetInnerHTML`、零 `innerHTML`、零硬编码 hex 色值、零冗余 `role="dialog"` / `aria-modal`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-SEO-REDIRECTS-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6139 个文件，0 处疑似密钥`
