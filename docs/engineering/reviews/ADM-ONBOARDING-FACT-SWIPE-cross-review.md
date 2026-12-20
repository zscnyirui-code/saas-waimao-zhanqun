# 独立交叉评审报告：ADM-ONBOARDING-FACT-SWIPE

- **评审任务 ID**：`XR-ADM-ONBOARDING-FACT-SWIPE`
- **原任务 ID**：`ADM-ONBOARDING-FACT-SWIPE`（P1 / UI-AU-15，PR #1340，合并提交 `792c72a4`，锁测清单 `.eng/test-locks/adm-onboarding-fact-swipe-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 `apps/admin/src/app/onboarding/fact-review/` 目录下全部 9 个文件（`page.tsx`、`loading.tsx`、`error.tsx`、`fact-swipe-model.ts`、`fact-swipe-workbench.tsx`、`layout-parse-preview-card.tsx`、`fact-swipe-review-deck.tsx`、`messages.zh-CN.json`、`messages.en.json`）、锁定测试 `apps/admin/tests/adm-onboarding-fact-swipe.test.ts` 与 `.eng/test-locks/adm-onboarding-fact-swipe-tests.json`，并对照后端 API 路由 `apps/admin/src/app/api/merchant/facts/route.ts` 与 `apps/admin/src/app/api/merchant/facts/[factId]/confirm/route.ts` 核对接口契约。

### 核验命令实测记录

| 核验命令 | 结果 |
| --- | --- |
| `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-onboarding-fact-swipe-tests.json` | 退出码 `0`：`{"ok": true, "checked": 1, "mismatches": []}` |
| `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-onboarding-fact-swipe.test.ts)` | 退出码 `0`：`Test Files 1 passed (1)`、`Tests 14 passed (14)`（4.47s） |
| `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` | 退出码 `0`：零类型错误 |

## 2. J2-04 六维必查项核验清单

- [x] **租户隔离**：`page.tsx` 在服务端强制执行 `requireSession()`（未登录重定向至 `/login`），并通过 `isUnprovisionedLocalDemoSession(session)` 拦截未开通演示会话；前端全部 `fetch`（`GET /api/merchant/facts` 与 `POST /api/merchant/facts/[factId]/confirm`）均使用 `mode: 'same-origin'` 与 `cache: 'no-store'`，仅依赖同源 HttpOnly 会话 Cookie，不接受客户端伪造租户 ID；对应后端路由分别调用 `requireApiSession()` 与 `requireJsonMutationSession(request)` 并在路由层执行 `isValidUuid()`。
- [x] **权限矩阵**：未登录访问 `/onboarding/fact-review` 直接重定向至 `/login` 且零 `fetch`；确认操作在服务端返回 `401`（会话失效，展示 `/login` 入口）、`403`（无权限提示）、`409`（高风险缺证据或过期冲突）及其他异常时均严格失败关闭，待确认计数保持不变；`Access/evidence` 门禁同时在按钮、右滑手势与 `ArrowRight` 快捷键三条路径阻断高风险/缺证卡片的确认请求。
- [x] **幂等性**：`handleConfirmCard` 受 `confirmBusy` 互斥状态保护，防止连点/连按并发重复提交；`loadFacts` 使用 `AbortController`（`loadAbortRef`）与递增序号（`loadSeqRef`）防止乱序响应覆盖新快照；`confirmAbortRef` 在组件卸载时中止未决请求；仅在服务端返回 2xx 且通过 `parseConfirmFactSwipeResponse`（校验 `status === 'CONFIRMED'` 或 `effectiveStatus === 'confirmed'`）后才通过 `applyConfirmedFactToSnapshot` 扣减待确认计数。
- [x] **错误处理**：`error.tsx` 声明 `'use client'` 并渲染 `RouteError`；加载态、错误态（含重试按钮）、空态与全部已确认态齐全；当接口未提供 `parsedPagesUsed` 页数遥测时，模型诚实返回 `null` 并显示 `— / 20`，绝不伪造 `0` 或虚构已解析页数；确认失败时保留原卡片与计数并渲染 `role="alert"` 明确说明原因。
- [x] **敏感数据**：卡片对外仅展示脱敏短码（`FACT-01`、`FACT-02`…）；`fact-swipe-model.ts` 中的 `redactUuidText` 对字段值、单位、主体标签、字段键、来源文件名、原文摘录、区域标识与有效截止日期统一脱敏 36 位 UUID（替换为 `REF-REDACTED`），不泄露内部主键 UUID 或原始异常堆栈。
- [x] **规格逐条对照（含 Tokens v2 与无障碍）**：完整覆盖 `AppShell` 壳层（`current="/onboarding"`）、`loading.tsx`（`RouteSkeleton`）、`LayoutParsePreviewCard`（免费额度页数、候选事实数、待确认数、需补证数、缺实拍图数五项指标）、`FactSwipeReviewDeck`（按钮点击、指针/触控左右滑动手势阈值 `72px` 与横向占比 `1.2` 防误触、键盘 `ArrowRight`/`ArrowLeft` 1:1 等价）、`Access/evidence` 补传证据引导（`/facts`）及 `Access/missing` 真实实拍图引导（`/assets` 与 `/content`）。全部样式使用 Tokens v2 语义变量，零硬编码色值；全部交互控件满足 `min-h-11`（>=44px）；具备常驻 `role="status"` + `aria-live="polite"` 播报区、`aria-labelledby`/`aria-describedby` 与 `motion-reduce:transition-none`；`messages.zh-CN.json` 与 `messages.en.json` 均为 116 行键集对称。

## 3. 发现清单表

| 编号 | 级别 | 位置 | 问题描述 | 建议 | 结论 |
| --- | --- | --- | --- | --- | --- |
| F-01 | P3（非阻塞观察） | `fact-swipe-workbench.tsx:146-154` | `handleConfirmCard` 中 `nextPendingLength` 基于当前闭包中的 `pendingCards.length` 计算并用于夹紧 `activeIndex`。当前受 `confirmBusy` 互斥保护不会并发冲突。 | 若后续支持后台轮询刷新或并发批量确认，建议由更新后的 `snapshot` 派生长度或在渲染阶段统一夹紧 `activeIndex`。 | 记录备忘 |
| F-02 | P3（非阻塞观察） | `fact-swipe-review-deck.tsx:225-228` | `confirmError.reason === 'login'` 时，右侧 `<Link href="/login">` 复用了整句错误提示 `d.errors.login` 作为按钮文案，与左侧提示文本重复。 | 后续触及该文件时可补充简洁的专用按钮文案（如「前往登录」/「Sign in」）。 | 记录备忘 |

## 4. 评审结论

未发现任何 P0/P1/P2 阻塞缺陷；锁测完整性、14 项锁定测试与 TypeScript 类型检查全部通过，J2-04 六维与 Tokens v2 / 无障碍规范均达标。准予通过，评审结论：**`APPROVED`**。
