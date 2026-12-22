# 独立交叉评审报告：D1-CONTACT-FIRST-TOUCH-CRM

- **评审任务 ID**：`XR-D1-CONTACT-FIRST-TOUCH-CRM`
- **原任务 ID**：`D1-CONTACT-FIRST-TOUCH-CRM`（模块 `D1` / 优先级 `P2`）
- **目标 PR / 合并提交**：PR `#1717` / `f219edaff55afc49647cd525b249d56a38604052`（合入提交 `4a74831ec4042fee1a1b1589093b8f0e27e2a9de`，`2026-12-21T23:16:34Z`）
- **锁测清单**：`.eng/test-locks/locks-d1-contact-first-touch-crm-tests.json`
- **评审作者**：`gemini:agy6`（独立异构于实现方 `gemini`）
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 规格与裁定符合度

- `packages/crm-inquiries/src/spam-and-intake.ts`（第 555–559 行）执行极简精准改动：在既有的首次来源归因条件 `(normalizedProducts.length > 0 || input.entryKind === 'AI_CHAT_HANDOFF')` 中追加 `|| input.entryKind === 'CONTACT_FORM'`，复用既有 `firstAttribution(input)`。
- 严格保留 `!spam.quarantinedAsSpam && !syntheticProbe` 前置门禁，确保垃圾询盘与合成探针不写入首次来源。
- 公开回执不增字段，不引入新采集，不修改追踪、通知、权限或既有测试锁。

## 2. 多租户隔离与权限安全

- 完全沿用 `createSpamAndIntakeHandlers(store)` 既有租户分片存储与授权商户读取权限模型，未扩大任何公开接口或跨租户访问范围。

## 3. 数据模型/事务与幂等性

- 零 DDL 或迁移改动；依赖既有 `firstAttribution(input)` 逻辑保留首次明传 `utmSource` 与去查询串/片段后的站内 `landingPath`。
- 同键重试与短时补品不覆盖首次已记录来源值，未传字段保持不猜测。

## 4. 锁测覆盖率与实跑复核

- **锁测完整性校验**：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-d1-contact-first-touch-crm-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- **本地实跑命令**：`./node_modules/.bin/vitest run --config /working_dir/c_87157b4c68a53637/vitest.xr.config.mjs packages/crm-inquiries/tests/d1-contact-first-touch-crm.test.ts`（工作区 `packages/crm-inquiries` 未预建独立 `node_modules` 符号链接，通过临时解析配置直连本工作树 `HEAD` 源码执行）
- **实跑结果**：`Test Files 1 passed (1)`，`Tests 7 passed (7)`（耗时 `16ms`）。

## 5. 双语/Tokens v2/无外泄合规

- 纯 CRM 归因逻辑改动，无 UI 或文案变更；站内 `landingPath` 沿用既有净化逻辑去除查询串及片段，不留存敏感 query 参数或个人凭据。

## 6. 结论与余项分级

- **评审结论**：`APPROVED`
- **阻断项**：无。
- **非阻断观察项**：无（PR `#1717` 同时含独立任务 `M-A6`/`M-D1`/`M-D2`/`M-D3` 的验收锁测，本评审仅覆盖 `D1-CONTACT-FIRST-TOUCH-CRM` 改动范围）。
