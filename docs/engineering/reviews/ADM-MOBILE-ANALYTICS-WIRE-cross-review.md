# 交叉评审报告：XR-ADM-MOBILE-ANALYTICS-WIRE · 商户移动端转化漏斗与经营指标专页接真工作台

- 评审任务：`XR-ADM-MOBILE-ANALYTICS-WIRE`
- 任务编号：`ADM-MOBILE-ANALYTICS-WIRE`（P1，PR #1360，合并提交 `08b37051`，实现作者 `gemini-agy2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-20`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-mobile-analytics-wire`）执行，逐行核查 PR #1360（`08b37051`）交付的独占路径文件、双语资源与锁定测试，并在本地实测门禁：

1. `apps/admin/src/app/mobile/analytics/funnel/page.tsx`（50 行）：RSC 路由入口、会话守卫 `requireSession()`、`isUnprovisionedLocalDemoSession` 本地未开通演示会话隔离、`AppShell` 挂载、URL `?period=&channel=` 参数规范化与 `MobileFunnelWorkbench` 渲染；
2. `apps/admin/src/app/mobile/analytics/funnel/loading.tsx`（29 行）与 `error.tsx`（51 行）：骨架屏加载边界（`aria-busy="true"`、`<progress>`、`motion-reduce:animate-none`、零嵌套 `<main>`）与客户端错误边界（`SAFE_DIGEST_RE` 白名单脱敏 `digest`、零错误堆栈/连接串/内部详情泄露、提供重试与返回 `/mobile/analytics` 链接）；
3. `apps/admin/src/app/mobile/analytics/funnel/mobile-funnel-model.ts`（362 行）：纯同构领域模型（零 `'use client'`），封装 `7d`/`30d`/`90d` 时间窗切片、来源渠道规范化、可空无符号十进制校验、64 位 `BigInt` 精确求和与占比计算（`sumDecimalValues`、`computeSharePercent`）、严格区分真实零值 `0` 与 `null`/`undefined`/无记录空观测、36 位 UUID 脱敏（`scrubFunnelProductLabel`）、Top 10 商品排行截断；
4. `apps/admin/src/app/mobile/analytics/funnel/mobile-funnel-workbench.tsx`（658 行）：客户端工作台容器，三接口并发读取（`/api/analytics/pageviews`、`/api/analytics/traffic-sources`、`/api/analytics/top-products`，零查询参数、`cache: 'no-store'`、`mode: 'same-origin'`、`redirect: 'error'`、独立 `AbortController` 卸载取消）、时间窗与渠道筛选（客户端即时切片 + `window.history.replaceState` 同步 URL）、A08 单模块故障隔离与独立重试、A09 筛选无记录专属空态与一键重置筛选、漏斗三阶段与首次响应时长/表单流失卡、流量来源与 Top 10 热门产品语义表格及 `<Progress>` 占比条；
5. `apps/admin/src/app/mobile/analytics/funnel/messages.zh-CN.json` 与 `messages.en.json`（各 130 行）：中英双语字典键集递归对称；
6. `.eng/test-locks/adm-mobile-analytics-wire-tests.json` 与锁定测试 `apps/admin/tests/adm-mobile-analytics-wire.test.ts`（795 行，10 项用例）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`page.tsx` 通过 `requireSession()` 鉴权，未登录重定向 `/login` 且零 fetch；未开通本地演示会话由 `isUnprovisionedLocalDemoSession` 拦截并渲染 `LocalDemoNotice`；客户端三个 GET 请求均不携带任何自定义租户参数或查询字符串（`mode: 'same-origin'`、`cache: 'no-store'`、`redirect: 'error'`），完全依赖服务端会话隔离。
- [x] **权限矩阵**：页面为纯只读统计看板（零写请求/变更端点）；三个数据获取函数均显式处理 `401`（`unauthenticated` → 渲染 `min-h-11` 的 `/login` 重登录链接）与 `403`（`forbidden` → 展示仅限企业所有者读取的诚实提示）。
- [x] **幂等性**：纯只读 GET 看板，三个模块各自拥有独立的 `AbortController`（卸载或重试时自动取消在途请求）与独立的 reload key（`pvReloadKey` / `tsReloadKey` / `tpReloadKey`）；单模块重试仅重发失败接口，不干扰其余健康模块；时间窗与渠道筛选仅做客户端内存切片并同步 URL，绝不向禁止查询参数的后端接口重复发带参请求。
- [x] **错误处理**：严格区分真实零值 `0`（精确渲染 `"0"`）、`null`/`undefined`/空观测（统一渲染 `"未知"` / `"Unknown"`，绝不伪造 `"0"` 或 `"0%"`）、上游 `500`/`503`/网络异常/非法载荷（进入 `data-module-state="failed"` 单模块故障隔离态 + `role="alert"` + 独立重试，绝不读取或渲染响应体内部 `detail`）；`error.tsx` 通过 `SAFE_DIGEST_RE` 严格白名单脱敏 `digest` 并绝不输出 `error.message` 或堆栈。
- [x] **敏感数据**：`scrubFunnelProductLabel` 全链路将 36 位完整 UUID 替换为 `前缀 · 末 6 位大写短码`，并过滤内嵌 UUID；`error.tsx` 与接口失败告警均不泄漏数据库地址、内部堆栈或响应体 `detail`；双语资源无内部编号泄露；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 `7d`/`30d`/`90d` 时间窗切换（`aria-pressed`）、流量来源渠道 `<select>` 筛选、URL `?period=&channel=` 初始化与同步、A08 单模块故障隔离重试、A09 筛选无记录专属空态与一键重置、转化漏斗三阶段、首次响应时长与表单流失卡、流量来源与 Top 10 热门产品排行、64 位 `BigInt` 精确计算、Tokens v2 零硬编码 hex/rgb/hsl 色值与零任意像素字号、`min-w-0` + `[overflow-wrap:anywhere]` 390×844 防横向溢出、全部交互控件 `min-h-11`（>=44px）触控目标、双语字典递归对称且英文模式零中文残留。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或阻塞性缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 / 建议 | `apps/admin/src/app/mobile/analytics/funnel/page.tsx:45` | `<MobileFunnelWorkbench key={locale} ... />` 仅以 `locale` 作为 React 挂载键。虽账号/租户切换通常伴随整页导航重建，但建议后续参照同仓工作台规范改为包含 `session.tenantId`、`session.userId`、`locale` 的复合作用域键，进一步加固跨会话客户端内存隔离。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/mobile/analytics/funnel/mobile-funnel-workbench.tsx:192-198` | 当 `pageviews` 接口返回 `500`/`503`（`typeof pvState === 'string'`）时，`stagePageviewsText`、`observedSumText`、`observedDaysText`、`unrecordedDaysText` 显示 `copy.metrics.loadFailed`（“读取失败”），但同源载荷中的 `stageInquiriesText`、`firstResponseText`、`formDropOffText` 回退为 `copy.metrics.unknown`（“未知”）。建议后续接入真实后端时统一在 `pvState` 失败态下显示“读取失败”。 | 读代码推断 | 无需阻塞（留作后续强化建议） |
| 低 / 建议 | `apps/admin/src/app/mobile/analytics/funnel/mobile-funnel-model.ts:249-256` | `slicePageviewRowsForWindow` 在未显式传入 `referenceUtcDay` 且数据最大日期落在 90 天窗口之外时，会自动以 `maxItemDay + 1` 作为窗口锚点。建议后续在对接实时生产流后确认是否需要固定以服务端 UTC 当日为锚点，避免陈旧历史数据被误显示在“近 7 天/近 30 天”窗口内。 | 读代码推断 | 无需阻塞（留作后续强化建议） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-mobile-analytics-wire-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定单元测试实测：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-mobile-analytics-wire.test.ts)` → `Test Files 1 passed (1)`，`Tests 10 passed (10)`（656ms）
- 类型检查：`(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 零错误通过（退出码 0）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-MOBILE-ANALYTICS-WIRE-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6132 个文件，0 处疑似密钥`
