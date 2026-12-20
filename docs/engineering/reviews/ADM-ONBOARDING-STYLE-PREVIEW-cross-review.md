# 独立交叉评审报告：ADM-ONBOARDING-STYLE-PREVIEW

- **评审任务 ID**：`XR-ADM-ONBOARDING-STYLE-PREVIEW`
- **原任务 ID**：`ADM-ONBOARDING-STYLE-PREVIEW`（P1，PR `#1346`，合并提交 `c3847969`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

已完整审阅以下实现、文案与锁定测试文件：
- `apps/admin/src/app/onboarding/style-preview/page.tsx`
- `apps/admin/src/app/onboarding/style-preview/loading.tsx`
- `apps/admin/src/app/onboarding/style-preview/error.tsx`
- `apps/admin/src/app/onboarding/style-preview/style-preview-model.ts`
- `apps/admin/src/app/onboarding/style-preview/style-preview-workbench.tsx`
- `apps/admin/src/app/onboarding/style-preview/style-scheme-selector.tsx`
- `apps/admin/src/app/onboarding/style-preview/style-layout-stage.tsx`
- `apps/admin/src/app/onboarding/style-preview/style-zoom-dialog.tsx`
- `apps/admin/src/app/onboarding/style-preview/draft-generation-panel.tsx`
- `apps/admin/src/app/onboarding/style-preview/messages.zh-CN.json`、`apps/admin/src/app/onboarding/style-preview/messages.en.json`
- `apps/admin/tests/adm-onboarding-style-preview.test.ts` 与 `.eng/test-locks/adm-onboarding-style-preview-tests.json`

## 2. J2-04 六维清单核验

| 维度 | 核验结论 | 证据与要点 |
| --- | --- | --- |
| 租户隔离 | 通过 | `page.tsx` 声明 `export const dynamic = 'force-dynamic'`，首行执行 `enforceStylePreviewSession()`（调用 `requireSession()`，未登录重定向 `/login` 且零 `fetch`）与 `isUnprovisionedLocalDemoSession(session)`；未开通本地演示会话渲染 `<LocalDemoNotice />`。全部 `fetch`（`/api/onboarding/markets`、`/api/merchant/facts`、`/api/releases`、`/api/onboarding/generate`）均使用 `mode: 'same-origin'`、`cache: 'no-store'`，无客户端可控租户参数。 |
| 权限矩阵 | 通过 | 路由受服务端 `requireSession()` 保护，无绕过路径。`POST /api/onboarding/generate` 明确区分 `401`（`unauthorized`）与 `403`（`forbidden`）并渲染对应 `role="alert"` 提示；初始化只读上下文拉取（`loadWorkspaceContext`）将非 2xx 统一归入通用错误态，后端鉴权仍为权威防线（见非阻塞建议 `F-01`）。 |
| 幂等性 | 通过 | `contextSeqRef` + `contextAbortRef` 与 `generateSeqRef` + `generateAbortRef`（`AbortController`）防止并发乱序响应覆盖状态；`handleGenerateDraft` 设有 `if (generationPhase === 'generating') return` 防重入锁，生成期间按钮置为 `disabled`。后续联调真实持久化接口时建议补充 `Idempotency-Key` 请求头（见 `F-02`）。 |
| 错误处理 | 通过 | `loading.tsx`（`aria-busy="true"`、`<progress>`、骨架屏遵循 `motion-reduce:animate-none`）与 `'use client' error.tsx`（`role="alert"`、`sanitizeDigest` 拦截 36 位 UUID 并做白名单校验、不泄漏堆栈）完整。上下文失败时渲染 `role="alert"` 与重试按钮，已确认事实数诚实显示 `—`（不伪造 `0`）；`POST /api/onboarding/generate` 在 `404`/`501`/`503` 或 `2xx` 且 `mode='template_fallback'` / `aiRewritten=false` 时诚实降级为内置行业模板骨架直出（明确标注未经 AI 改写），`401`/`403`/`400`/`422`/`500`/网络异常均渲染 `role="alert"`，绝不伪造成功。 |
| 敏感数据 | 通过 | `redactUuidText` 与 `cleanRedactedLabel` 全量清除文本/标签中的 36 位内部 UUID，`toShortRef` 仅展示 6 位大写短参考码（`SES-`/`DRF-`/`TPL-`）；`error.tsx` 拦截 UUID `digest`。`secret-scan.mjs` 扫描 6153 个文件 0 处疑似密钥；源码零 `dangerouslySetInnerHTML`、零硬编码 hex/rgb/hsl 色值、零任意字号类；中英双语键集对称（150/150），`messages.en.json` 零中文残留。 |
| 规格逐条对照 | 通过 | 11 个路由文件与 1 份锁定测试齐全；`style-preview-model.ts` 为纯 RSC 安全模型（无 `'use client'`）；方案 A/B/C 准确绑定 `@platform/renderer/builtin-themes` 内置行业主题与版式契约（`boxed`/`overlay`/`centered`、`split`/`side-by-side`/`compact`、`full-bleed`/`image-top`/`columns`）；桌面（1440px）与手机（390px，`max-w-[390px] min-w-0 overflow-x-clip`，零 `100vw`）双视口切换正常；水印预览诚实横幅与商业导出 `disabled` 锁定在关闭画布水印开关后仍严格保持；原生 `<dialog>` 放大弹层使用 `showModal()`/`close()`（无冗余 `role="dialog"`/`aria-modal`）并支持归焦触发按钮；全交互控件满足 `min-h-11`（≥44px）与 Tokens v2 语义变量。 |

## 3. 发现清单表

| 编号 | 级别 | 位置 | 说明与建议 | 是否阻塞 |
| --- | --- | --- | --- | --- |
| F-01 | LOW | `apps/admin/src/app/onboarding/style-preview/style-preview-workbench.tsx:86` | `loadWorkspaceContext` 并发拉取三个只读上下文接口时，将 `401`/`403` 与其他异常合并为通用 `contextPhase: 'error'`。后续优化时可区分会话过期与无权提示；服务端鉴权仍为权威防线。 | 否 |
| F-02 | LOW | `apps/admin/src/app/onboarding/style-preview/style-preview-workbench.tsx:163` | `POST /api/onboarding/generate` 尚未附带 `Idempotency-Key` 请求头。待后端真实草稿持久化接口联调时，建议按提交意图生成并透传幂等键，避免网络重试产生重复草稿。 | 否 |
| F-03 | LOW | `apps/admin/src/app/onboarding/style-preview/style-preview-workbench.tsx:128` | `evaluateWatermarkState` 当前以 `releasesCtx?.hasLiveRelease ?? false` 代理 `firstFundCompleted` 字段。该做法偏保守（未上线前不会误解锁商业导出），但待独立首充状态接口接入后，建议拆分为两个独立权威状态输入。 | 否 |

## 4. 核验命令实测记录

- `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-onboarding-style-preview-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`（退出码 `0`）
- `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-onboarding-style-preview.test.ts)` → `1 passed (1)`, `13 passed (13)`（退出码 `0`）
- `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 无错误输出（退出码 `0`）
- `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-ONBOARDING-STYLE-PREVIEW-cross-review.md` → 待本报告落盘后复核（见 PR 描述与返回记录）
- `node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6153 个文件，0 处疑似密钥`（退出码 `0`）
