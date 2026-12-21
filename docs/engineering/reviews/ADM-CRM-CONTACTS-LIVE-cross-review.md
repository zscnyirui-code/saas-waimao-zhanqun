# 独立交叉评审报告：ADM-CRM-CONTACTS-LIVE

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-CRM-CONTACTS-LIVE`（模块 `D3` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1415 / `0ea3d5f6ea0511f9a2ade03c3535e1c3c87d8773`（`2026-12-18T13:29:15Z`，分支 `agent/agy2-adm-crm-contacts-live`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/admin/src/app/customers/directory/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话，并通过 `buildDirectoryScopeKey(session.tenantId, session.userId, locale)` 生成确定性作用域键。
- 所有 CRM 接口路径（`contactDetail` / `privacyRequest` / `handoffRequest` / `importFailures`）均使用 `encodeURIComponent` 与 `URLSearchParams` 构造，并限制分页上限（`page <= 10_000`，`pageSize <= 100`）。

## 2. 权限矩阵

- `contacts-directory-model.ts` 通过 `resolveDirectoryAccess` 严格划分四级角色权限（`owner` / `admin` / `member` / `viewer`）：只读角色禁用隐私删除（`canPrivacyErase`）与跟进移交（`canHandoff`），服务端 403 时同步锁定全部隐私与移交操作。
- 隐私导出与删除强制经过四步流程（`confirm` → `step_up` → `processing` → `receipt`）与 6 位二次验证码校验（`isValidSixDigitCode`）。

## 3. 幂等性

- 客户分页检索、详情关联时间线（询盘/报价/成交）与导入失败行查询均为无副作用纯函数归一化；移交与隐私请求回执结构化返回唯一短引用码，避免重复提交误判。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 边界，无内部异常堆栈或敏感标识泄漏。
- 静态扫描危险 DOM 调用与硬编码十六进制色值命中数为 `0`。

## 5. 敏感数据

- 导入失败行导出内置 CSV 公式注入防护（`FORMULA_INJECTION_PREFIX_RE`），阻断 `=` / `+` / `-` / `@` 及制表符开头单元格执行恶意公式。
- `toShortCrmRef` 与 `redactRawUuids` 基于 `fnv1aHex` 清理展示文本中的 36 位原始 UUID；密钥扫描 0 处告警。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/customers/directory/{page.tsx,loading.tsx,error.tsx,contacts-directory-model.ts,contacts-directory-workbench.tsx,contact-privacy-dialog.tsx,contact-handoff-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 顶部提供 3 个 `min-h-11` 导航链接（`/customers`、`/customers/import`、`/customers/follow-ups`）；中英文 `messages.*.json` 键值 **147/147 完全对称**。
- 锁测清单 `.eng/test-locks/adm-crm-contacts-live-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **12/12 全部通过**，`tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**:
  - **OBS-1**：`apps/admin/src/app/customers/directory/page.tsx` 第 60 行将 `activeTenantId={session.tenantId}` 传给 `ContactsDirectoryWorkbench`（UI 渲染与测试均未暴露原始 UUID）；建议后续迭代改为传递脱敏短引用 `tenantRef`，进一步保持全站“零原始 UUID 客户端 prop”一致规范。
