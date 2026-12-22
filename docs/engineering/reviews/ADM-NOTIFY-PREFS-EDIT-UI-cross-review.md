# 独立交叉评审报告：ADM-NOTIFY-PREFS-EDIT-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-NOTIFY-PREFS-EDIT-UI`（模块 `A6` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1253 / `ee911b6a`（分支 `agent/agy2-adm-notify-prefs-edit-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/admin/src/app/settings/notify-prefs-editor.tsx` 通过同源 `/api/notifications/preferences/effective` 接口读写当前会话商户的通知偏好，未在客户端传递或信任任意 `tenantId` 参数，租户边界由服务端会话强制限定。

## 2. 权限矩阵

- 严格区分 HTTP `401`（`unauthorized`）、`403`（`forbidden`）与其它异常（`unavailable`）响应分支，未授权或无权时阻止保存并展示清晰提示，不静默降级或绕过校验。

## 3. 幂等性

- 14 项核心事件严格对齐 `@platform/core` `NOTIFIABLE_EVENTS`，免打扰时段校验 `validateQuietHoursDraft` 为确定性纯函数（拦截越界与起止相同小时，正确识别跨夜次日）；查询请求支持 `AbortSignal` 取消竞态，重复切换事件无脏写。

## 4. 错误处理

- 接口返回采用 `zod` `z.strictObject`（含分钟范围 `0..1439` 与 IANA 时区正则校验）严格反序列化，非法载荷安全回落为 `unavailable`；静态扫描 2 个变更源码文件，危险 DOM 调用命中 `0`，新增增量 diff 硬编码 `#hex` 命中 `0`，遵循 Tokens v2 规范。

## 5. 敏感数据

- 仅提交事件类型、通道开关、汇总模式与免打扰时区/小时配置，不涉及凭证、个人隐私或密钥字段。

## 6. 规格逐条对照

- 交付物完整覆盖 `notify-prefs-editor.tsx`、`inquiry-preferences.tsx`、`notify-prefs.{en,zh-CN}.json` 及锁测 `adm-notify-prefs-edit-ui.test.ts`。
- 中英文 `notify-prefs.*.json` 键值 **58/58 完全对称**；锁测清单 `.eng/test-locks/adm-notify-prefs-edit-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`）；`apps/admin` 单测 **3/3 通过**，`tsc -p tsconfig.json --noEmit` 0 错误。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
