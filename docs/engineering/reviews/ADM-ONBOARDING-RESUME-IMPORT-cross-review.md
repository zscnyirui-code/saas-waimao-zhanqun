# 独立交叉评审报告：ADM-ONBOARDING-RESUME-IMPORT

- **评审任务 ID**：`XR-ADM-ONBOARDING-RESUME-IMPORT`
- **原任务 ID**：`ADM-ONBOARDING-RESUME-IMPORT`（P1 / UI-AU-14，PR #1345，合并提交 `769c0f07`，锁测清单 `.eng/test-locks/adm-onboarding-resume-import-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 `apps/admin/src/app/onboarding/resume-import/` 目录下全部 10 个文件（`page.tsx`、`loading.tsx`、`error.tsx`、`resume-import-model.ts`、`resume-import-workbench.tsx`、`resume-checkpoint-card.tsx`、`import-sources-panel.tsx`、`language-choice-panel.tsx`、`messages.zh-CN.json`、`messages.en.json`）及锁定测试 `apps/admin/tests/adm-onboarding-resume-import.test.ts` 与 `.eng/test-locks/adm-onboarding-resume-import-tests.json`。

### 核验命令实测记录

| 核验命令 | 结果 |
| --- | --- |
| `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-onboarding-resume-import-tests.json` | 退出码 `0`：`{"ok": true, "checked": 1, "mismatches": []}` |
| `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-onboarding-resume-import.test.ts)` | 退出码 `0`：`Test Files 1 passed (1)`、`Tests 14 passed (14)`（2.80s / 总耗时 6.79s） |
| `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` | 退出码 `0`：零类型错误 |

## 2. J2-04 六维必查项核验清单

- [x] **租户隔离**：`page.tsx` 在服务端强制执行 `requireSession()`（未登录重定向 `/login`），并通过 `isUnprovisionedLocalDemoSession(session)` 拦截未开通演示会话；前端全部 `fetch`（`POST /api/onboarding/session`、`GET/POST /api/onboarding/sources`、`POST /api/parse-jobs/[id]/retry`）均使用 `mode: 'same-origin'` 与 `cache: 'no-store'`，仅携带同源 HttpOnly 会话 Cookie，不接受客户端伪造租户 ID 或用户 ID。
- [x] **权限矩阵**：未登录访问 `/onboarding/resume-import` 直接抛出重定向至 `/login` 且零 `fetch`；断点接口、来源提交与解析重试对 `401`（跳转 `/login`）与 `403`（无权限提示）均严格失败关闭，绝不伪造已保存进度或重试成功；未知步骤在 `resolveCheckpointResumeTarget` 中安全回退至 `/onboarding`。
- [x] **幂等性**：`buildFileDedupeKey` 对文件名执行 `trim` + Unicode `NFC` + 小写归一化并拼装字节大小；`normalizeImportSourceUrl` 去除 `#hash`、默认端口（`:80`/`:443`）、尾斜杠及追踪参数（`utm_*`、`spm`、`fbclid`、`gclid`、`mc_cid`、`mc_eid`、`ref_`）并对查询参数排序；重复提交同一文件或同一标准化 URL 时直接跳过 `fetch` 并以 `role="status"` 播报。提交与重试分别受 `submitting` / `retryingRef` 并发保护，初始化请求配备 `AbortController` 与递增序号防竞态覆盖。
- [x] **错误处理**：`error.tsx` 声明 `'use client'` 并渲染 `role="alert"`，`sanitizeDigest` 过滤原始 UUID 与非法摘要且不暴露 `error.message` 或堆栈；`POST /api/onboarding/session` 异常态（401/403/500/结构非法）渲染 `role="alert"` 并隐藏跳转按钮；`GET/POST /api/onboarding/sources` 返回 `404`/`501` 时诚实标注 `persistenceMode: 'backend_unwired'` 并展示 `[data-source-unwired-notice]`；`POST /api/parse-jobs/[id]/retry` 失败（401/403/404/501/409/503）保持 `failed` 并渲染 `role="alert"`；9 种来源异常/恢复态按严重级别区分 `role="alert"` 与 `role="status"`。
- [x] **敏感数据**：队列条目在 DOM 中仅展示序号引用（`SRC-01`、`SRC-02`…），`redactUuidText` 兜底脱敏标签与 URL 中可能夹带的 36 位 UUID；`normalizeImportSourceUrl` 拦截非 `http:`/`https:` 协议及含 `username`/`password` 凭据的 URL；`error.tsx` 拦截 UUID 格式摘要。锁定测试覆盖全 DOM 零 `RAW_UUID_RE` 泄漏验证。
- [x] **规格逐条对照（含 Tokens v2 与无障碍）**：完整覆盖 `AppShell` 壳层（`current="/onboarding"`）、`loading.tsx`（`aria-busy="true"` + `<progress>`）、`Access/resume` 空请求体断点续办与路由映射、`w3` 四类导入源（200 MB 上限与空文件拦截、阿里/亚马逊平台识别）、队列四态与空请求体失败重试、`RM33` 导入范围与 `RM34`–`RM41` + `SOURCEFAIL` 双语文案及恢复动作、`Access/langchoice` 内置示例语种与扩展语种人工确认/术语表/RTL 提示。全路由目录零硬编码 hex/rgb/hsl/Tailwind 色板、零 `100vw`，全交互控件满足 `min-h-11`（>=44px），无 `ul/ol/li` 包裹复选框，`messages.zh-CN.json` 与 `messages.en.json` 键集 100% 对齐且英文零中文/全角标点残留。

## 3. 发现清单表

| 编号 | 级别 | 位置 | 问题描述 | 建议 | 结论 |
| --- | --- | --- | --- | --- | --- |
| F-01 | P3（非阻塞观察） | `import-sources-panel.tsx:112` | `submitNewSourceToServer` 在 `await fetch(...)` 前按 `queueItems.length + 1` 计算序号 `nextOrdinal`。当前受 `submitting` 状态互斥保护不会并发冲突。 | 若后续支持多文件并发批量上传，建议改为在 `setQueueItems((prev) => ...)` 回调内基于最新队列长度生成唯一 `displayRef`。 | 记录备忘 |
| F-02 | P3（非阻塞观察） | `import-sources-panel.tsx:876` | 内部纯函数 `useMemoPlatform` 使用了 `use` 前缀命名，但函数体内未调用任何 React Hook。 | 建议后续触及该文件时重命名为 `detectMarketplacePlatform`，避免在更严格的 `react-hooks` ESLint 规则下引发误报。 | 记录备忘 |

## 4. 评审结论

未发现任何 P0/P1/P2 阻塞缺陷；锁测完整性、14 项锁定测试与 TypeScript 类型检查全部通过，J2-04 六维与 Tokens v2 / 无障碍规范均达标。准予通过，评审结论：**`APPROVED`**。
