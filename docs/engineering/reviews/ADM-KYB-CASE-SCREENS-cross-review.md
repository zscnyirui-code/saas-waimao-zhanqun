# 独立交叉评审报告：ADM-KYB-CASE-SCREENS

- **评审任务 ID**：`XR-ADM-KYB-CASE-SCREENS`
- **原任务 ID**：`ADM-KYB-CASE-SCREENS`（P1，PR #1355，合并提交 `2800a231`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`
- **锁单文件**：`.eng/test-locks/adm-kyb-case-screens-tests.json`
- **锁定测试**：`apps/admin/tests/adm-kyb-case-screens.test.ts`

## 1. 评审范围

完整核查 `apps/admin/src/app/settings/verification/` 目录下全部 9 个文件与锁定测试：

- `page.tsx`（RSC 入口、会话守卫、未开通本地演示拦截、零原始 UUID 透传）
- `loading.tsx` / `error.tsx`（路由骨架屏与错误边界）
- `verification-model.ts`（RSC-safe 纯领域模型：状态分支归一化、UUID 脱敏、UBO 基点整数求和、材料零推断）
- `verification-workbench.tsx`（主工作台：四段流程指示条、8 个状态分支面板、申诉门控与提交、核验材料清单）
- `verification-submission-panel.tsx`（主体与受益人材料提交表单、实时基点差额告警、B-011 人工审核队列回执）
- `verification-tiers-table.tsx`（T0/T1/T2 能力分级对照：桌面语义化表格 + 移动端卡片化）
- `messages.zh-CN.json` / `messages.en.json`（231 键 100% 对称双语字典）
- `apps/admin/tests/adm-kyb-case-screens.test.ts`（10 项锁定用例）

## 2. 核验命令实测记录

| 核验项 | 执行命令 | 实测结果 |
| --- | --- | --- |
| 锁测完整性 | `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-kyb-case-screens-tests.json` | 通过（`ok: true, checked: 1, mismatches: []`） |
| 锁定单测 | `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-kyb-case-screens.test.ts)` | 通过（`1 passed (1)`，共 `10 passed (10)`，2.07s） |
| 类型检查 | `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` | 通过（exit 0，零报错） |
| 双语键与规范扫描 | Node 键对称对比 + `grep` 检查硬编码色值 / `100vw` / `innerHTML` / `console.log` / UUID 字面量 | `zhCount: 231, enCount: 231, onlyZh: [], onlyEn: []`；零硬编码色值、零 `100vw`、零原生 UUID 字面量 |

## 3. J2-04 六维必查清单

| 维度 | 结论 | 核查证据 |
| --- | --- | --- |
| 租户隔离 | 通过 | `page.tsx` 通过 `requireSession()` 获取会话，并仅将脱敏后的 `workspaceRef` / `accountRef`（`WSP-*` / `ACT-*`）传入客户端组件 `VerificationWorkbench`；未开通本地演示态由 `isUnprovisionedLocalDemoSession(session)` 拦截展示 `<LocalDemoNotice />`；所有请求使用 `cache: 'no-store'` 且不接受 URL/客户端传入租户 ID。 |
| 权限矩阵 | 通过 | 服务端 `page.tsx` 强制会话守卫；前端对 `GET /api/merchant/kyb/status` 的 `401` 展示登录引导（`Link href="/login"`）、`403` 展示无权提示且不提供重试按钮；申诉表单严格受 `canSubmitAppeal = (branch === 'kybdeny' && !effectiveAppealUsed)` 门控，`appealUsed=true` 时仅展示联系客服入口；`kybwait` 前置条件未满足时不挂载提交表单。 |
| 幂等性 | 通过 | `VerificationSubmissionPanel` 使用 `submitLockRef` + `submitting` 状态双锁防止连点重复提交；申诉表单使用 `appealLockRef` + `appealSubmitting` 双锁防止并发提交；状态刷新使用 `AbortController` 取消前序在途请求，避免竞态覆盖。 |
| 错误处理 | 通过 | `classifyVerificationHttpError` 精确区分 `401` / `403` / 其他异常（`external_unavailable`）；结构异常或未识别状态码在 `parseVerificationStatusPayload` 中返回 `{ ok: false }` 并失败关闭展示可重试错误态；提交与申诉接口返回 `404` / `501` 时诚实提示 `endpoint_unready`；表单校验失败时提供 `role="alert"` 汇总与焦点迁移（`errorSummaryRef.current?.focus()`）。 |
| 敏感数据 | 通过 | 全部 36 位原始 UUID（会话/租户/案件/申诉/提交单号、备注与补充项）均通过 `redactRawUuid` / `makeShortCode` 替换为确定性短码；源码静态扫描确认零硬编码密钥、零原生 UUID 字面量、零 `console.log`；`error.tsx` 仅复用 `RouteError` 不泄漏内部堆栈。 |
| 规格逐条对照 | 通过 | 覆盖 `kyb / kybwait / kybpending / kybmore / kybdeny / appealed / recheck / trust` 全 8 个状态分支；单项材料状态严格遵循零前端推断（未上报默认 `UNKNOWN`）；UBO 持股使用纯字符串十进制转整数基点（`10000 = 100.00%`）彻底规避浮点误差，合计 `!== 10000` 实时 `role="alert"` 提示差额并禁用提交按钮；T0/T1/T2 能力对照表包含桌面 `caption` + `scope="col"/"row"` 语义化表格与 `390px` 卡片视图；全交互控件满足 `min-h-11`（≥44px），Tokens v2 零硬编码色值、零 `100vw`，`messages.zh-CN.json` 与 `messages.en.json` 231 键 100% 对称。 |

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 处理建议 |
| --- | --- | --- | --- | --- |
| OBS-01 | 建议（非阻塞） | `apps/admin/src/app/settings/verification/verification-submission-panel.tsx:190` | 上报载荷同时包含整数 `ownershipBasisPoints` 与派生浮点 `ownershipPct`（及 `totalBasisPoints: 10000`）。后端契约明确以整数基点为准即可，不影响功能与准确性。 | 后续与真实后端联调时确认服务端仅信任 `ownershipBasisPoints` 并重算校验和。 |
| OBS-02 | 建议（非阻塞） | `apps/admin/src/app/settings/verification/verification-submission-panel.tsx:211-215` | 营业执照附件当前以元信息对象 `{ name, size, type }` 提交，符合当前阶段 B-011 人工队列与 `404`/`501` 诚实降级契约。 | 后端对象存储直传/multipart 接口就绪后平滑切换为文件上传凭证。 |

**阻塞缺陷数**：`0`。

## 5. 结论

`ADM-KYB-CASE-SCREENS` 代码结构清晰、领域模型纯度高、J2-04 六维与 Tokens v2 / 无障碍规范均逐项达标，锁定测试哈希完整且本地 `vitest`（10/10）与 `tsc --noEmit` 全部通过。独立交叉评审结论：**`APPROVED`**。
