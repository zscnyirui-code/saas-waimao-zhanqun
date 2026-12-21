# 独立交叉评审报告：ADM-AUTOMATION-KILL-SWITCH

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-AUTOMATION-KILL-SWITCH`（模块 `H6` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1409 / `3ddee69f6212586ed9ca4294c28a935dacd02ed0`（`2026-12-18T13:29:02Z`，分支 `agent/agy2-adm-automation-kill-switch`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/marketing/kill-switch/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话，通过 `buildKillSwitchAccountSummary` 生成脱敏的 `workspaceShortRef`、`accountShortRef` 与确定性 `scopeKey`，零原始 36 位 UUID 透传至客户端。

## 2. 权限矩阵

- `kill-switch-model.ts` 通过 `canManageKillSwitch(role)` 严格阻断只读角色（`viewer`）执行暂停/恢复写操作，服务端 403 返回明确归类为 `forbidden`。
- 暂停与恢复操作均须经原生 `<dialog>` 二次确认（`kill-switch-confirm-dialog.tsx`），动态预览受影响队列数量并明确保证买家询盘接收不受影响（`buyerInquiryIntakeActive: true`），取消时零写请求。

## 3. 幂等性

- 明确区分两种暂停范围（`social_dispatch` 与 `all_automation`），以服务端权威回执（`AuthoritativePauseReceipt`）为准，失败返回 `not_paused` / `not_resumed` 绝不误报已暂停，避免前端乐观状态漂移。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 边界，覆盖 `ready` / `unconnected` / `forbidden` / `load_error` 四态；诊断原因经 `sanitizeDiagnosticReason` 过滤数据库连接串、SQL 语句与堆栈路径（`SENSITIVE_LEAK_RE`）。
- 静态扫描危险 DOM 调用与硬编码色值命中数为 `0`。

## 5. 敏感数据

- `maskKillSwitchIdentifier` 与 `sanitizeDiagnosticReason` 清除一切原始 UUID 与敏感凭据痕迹；密钥扫描 0 处疑似密钥。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/marketing/kill-switch/{page.tsx,loading.tsx,error.tsx,kill-switch-model.ts,kill-switch-workbench.tsx,kill-switch-banner.tsx,kill-switch-confirm-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 顶部提供 `min-h-11` 导航链接至 `/automation` 与 `/marketing`；中英文 `messages.*.json` 键值 **105/105 完全对称**。
- 锁测清单 `.eng/test-locks/adm-automation-kill-switch-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **11/11 全部通过**，`apps/admin` `tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
