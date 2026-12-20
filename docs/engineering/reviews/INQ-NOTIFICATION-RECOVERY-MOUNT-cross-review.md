# 独立交叉评审报告：INQ-NOTIFICATION-RECOVERY-MOUNT

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `INQ-NOTIFICATION-RECOVERY-MOUNT`（模块 `D2` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1421 / `dbd5a6031cc87f58d45fe1e037018f4578d73eb7`（`2026-12-18T13:32:13Z`，分支 `agent/agy2-inq-notification-recovery-mount`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/admin/src/app/inquiries/notification-recovery/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话，使用 `buildRecoveryScopeKey(session.tenantId, session.userId, locale)` 生成确定性哈希作用域键，避免原始租户 UUID 泄漏或跨租户状态串扰。
- 所有后端请求端点均通过 `encodeURIComponent` 编码 `inquiryId` 与 `deliveryId`，由租户鉴权接口隔离数据归属。

## 2. 权限矩阵

- `notification-recovery-model.ts` 规范化 6 类角色（`owner` / `admin` / `editor` / `sales` / `finance` / `viewer`）并由 `canResend` 门控重发及切换备用收件邮箱写操作。
- 邮件通道未配置时通过 `mailChannelConfigured: false` 诚实提示，不误导触发重发。

## 3. 幂等性

- 投递状态严格归类为 `delivered`、`queued`、`failed`、`bounced` 四态，仅对可恢复失败态（`failed` / `bounced`）开放恢复面板（`shouldRenderRecoveryPanel`）。
- 备用邮箱校验（`validateFallbackEmail`）严格检查本地段、域名标签与 TLD 格式及长度边界，阻断非法输入提交。

## 4. 错误处理

- 目录配备独立的 `loading.tsx` 与 `error.tsx` 边界，无底层异常堆栈泄漏；时间戳解析（`formatIsoTimestampDisplay`）对非法日期安全回退。
- 静态扫描危险 DOM 调用与硬编码十六进制色值命中数为 `0`。

## 5. 敏感数据

- `toShortEntityRef` 与 `redactRawUuids` 基于 `fnv1aHex` 将所有 36 位原始 UUID 替换为短引用码（`INQ-` / `DLV-` / `QUE-` / `SCP-` / `REF-`）。
- 密钥扫描（`secret-scan.mjs`）0 处疑似密钥。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/inquiries/notification-recovery/{page.tsx,loading.tsx,error.tsx,notification-recovery-model.ts,notification-recovery-workbench.tsx,messages.en.json,messages.zh-CN.json}`。
- 提供 `min-h-11` 导航链接至 `/inquiries/escalation` 与 `/inquiries`；中英文 `messages.*.json` 键值 **71/71 完全对称**。
- 锁测清单 `.eng/test-locks/inq-notification-recovery-mount-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **12/12 全部通过**，`tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**:
  - **OBS-1**：`apps/admin/src/app/inquiries/notification-recovery/page.tsx` 对 `?inquiryId` 做了长度上限（`<= 128`）裁剪后透传给客户端工作台（后端接口已强制租户隔离）；后续可顺手补充字符集/UUID 格式前置校验以进一步收敛无效首屏请求。
