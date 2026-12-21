# 独立交叉评审报告：ADM-OVERLAY-CONFIRM-DIALOG

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-OVERLAY-CONFIRM-DIALOG`（模块 `I3` / 优先级 `P0`）
- **目标 PR / 合并提交**: PR #1242 / `7771c630`（`2026-12-15T06:22:56Z`，分支 `agent/agy2-adm-overlay-confirm-dialog`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/components/ui/use-unsaved-leave-guard.ts` 仅处理客户端离页提示与 401 会话过期回跳逻辑，不接触任何跨租户业务数据；`sanitizeNextPath` 严格校验单斜杠站内相对路径，拒绝外部协议、双斜杠、反斜杠、控制字符与 `/login` 循环，彻底杜绝开放重定向。

## 2. 权限矩阵

- `ConfirmDialog`（`confirm-dialog.tsx`）基于原生 `<dialog>`（`dialog.tsx`）实现高危动作二次确认契约：未确认绝不触发 `onConfirm`，配置 `confirmPhrase` 时在短语不匹配前严格禁用确认按钮，取消与 `Esc` 精准归焦。

## 3. 幂等性

- 高危确认按钮与离页确认回调均受控于显式状态机，防止连续点击触发重复确认动作；`dirty=true` 时注册 `beforeunload` 并在卸载时清理监听，避免重复绑定。

## 4. 错误处理

- 收到 401 会话失效时展示明确的会话过期弹窗，并通过 `buildSessionExpiredLoginUrl` 构造经安全过滤的 `/login?next=` 重登链接，无内部堆栈泄露。
- 静态扫描全部 4 个组件与 Hook 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- 未持久化或透传任何认证令牌或密钥；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/components/ui/{confirm-dialog.tsx,dialog.tsx,index.ts,use-unsaved-leave-guard.ts,confirm-dialog-messages.en.json,confirm-dialog-messages.zh-CN.json}`（UI-OV-01）。
- 中英文 `confirm-dialog-messages.*.json` 键值 **18/18 完全对称**；锁测清单 `.eng/test-locks/adm-overlay-confirm-dialog-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **7/7 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
