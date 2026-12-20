# 独立交叉评审报告：ADM-AUTOMATION-APPROVALS-UI

- **评审任务 ID**：`XR-ADM-AUTOMATION-APPROVALS-UI`
- **原任务 ID**：`ADM-AUTOMATION-APPROVALS-UI`（PR #1332，合并提交 `41b4c80cb7f7f9b2cd2d90b553e2011268f56bbe`，锁测清单 `.eng/test-locks/adm-automation-approvals-ui-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/automation/approvals/page.tsx`
- `apps/admin/src/app/automation/approvals/loading.tsx`
- `apps/admin/src/app/automation/approvals/error.tsx`
- `apps/admin/src/app/automation/approvals/automation-approvals-model.ts`
- `apps/admin/src/app/automation/approvals/automation-approvals-workbench.tsx`
- `apps/admin/src/app/automation/approvals/approval-queue-section.tsx`
- `apps/admin/src/app/automation/approvals/approval-decision-dialog.tsx`
- `apps/admin/src/app/automation/approvals/autonomy-grants-summary-section.tsx`
- `apps/admin/src/app/automation/approvals/messages.en.json`
- `apps/admin/src/app/automation/approvals/messages.zh-CN.json`
- `apps/admin/tests/adm-automation-approvals-ui.test.ts`
- `.eng/test-locks/adm-automation-approvals-ui-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-automation-approvals-ui-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/adm-automation-approvals-ui.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`9 passed (9)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-AUTOMATION-APPROVALS-UI-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/automation/approvals/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 119 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 服务端入口强制执行 `requireSession()`，并对未开通的本地演示会话经 `isUnprovisionedLocalDemoSession(session)` 拦截渲染 `LocalDemoNotice`，避免无租户态访问审批工作台。
- `automation-approvals-model.ts` 通过 `scrubUuidText` 与 `formatShortRefCode` 清洗全部 36 位 UUID，避免内部租户/工作流运行 UUID 裸露在 UI 文本中。

### 权限矩阵
- 决策提交路径对目标 ID 实施 `SAFE_TARGET_ID_RE` 严格白名单校验，显式阻断 `..` 与 `/` 等路径穿越字符。
- 拒绝审批强制要求理由长度 `>= MIN_REJECTION_REASON_LENGTH`（4 字符），高风险操作强制要求显式确认（`HIGH_RISK_ACK_REQUIRED`），防止误批。

### 幂等性
- `automation-approvals-workbench.tsx` 对 `/api/merchant/workflows/runs` 与 `/api/merchant/automation/grants` 均使用 `cache: 'no-store'` 并引入 `requestSeqRef` 竞态序卫，确保并发刷新或切页时旧响应不会覆盖新状态。
- 纯模型函数（RSC 安全，无客户端依赖）保证相同输入下队列与授权摘要渲染确定。

### 错误处理
- 当运行列表与授权接口双双返回 `404` 时，工作台诚实降级为待命模式并通过 `role="note"` 清晰告知用户，不伪造业务数据。
- 在 `404` 或待命模式下执行审批决策时显式标记 `persisted: false`，绝不将未落库操作伪装为成功入库；同时提供完整的 `loading.tsx` 与 `error.tsx` 路由边界。

### 敏感数据
- 全量输出经 UUID 脱敏工具清洗，不暴露敏感令牌、原始内部主键或未授权字段；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 触控尺寸）
- **导航与触控规范**：`page.tsx` 提供指向 `/inquiries/escalation`、`/marketing/grants` 与 `/automation` 的快捷入口且均满足 `min-h-11`（>=44px）触控高度。
- **Tokens v2 与双语对称**：全目录零硬编码十六进制色值、零危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 119 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/admin/src/app/automation/approvals/approval-queue-section.tsx` | Vitest（happy-dom + React 18）运行期间对 HTML5 `<search>` 语义标签输出控制台告警；该标签为合法 HTML5 标准元素，测试全部 9/9 通过，后续升级 React 19 或改用 `<div role="search">` 可消除测试噪音。 | 后续演进建议 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `ADM-AUTOMATION-APPROVALS-UI`（PR #1332）完整实现了自动化审批队列、高风险二次确认、UUID 脱敏、路径穿越防护与 `404` 待命诚实降级，9 项锁测与 `tsc --noEmit` 全部通过（记录 1 条非阻塞测试环境告警建议），评审结论为 `APPROVED`。
