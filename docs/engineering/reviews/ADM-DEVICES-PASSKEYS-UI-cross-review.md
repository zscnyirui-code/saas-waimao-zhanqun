# 独立交叉评审报告：ADM-DEVICES-PASSKEYS-UI

- **评审任务 ID**：`XR-ADM-DEVICES-PASSKEYS-UI`
- **原任务 ID**：`ADM-DEVICES-PASSKEYS-UI`（PR #1334，合并提交 `32b1495e41a8b93026f3a495448e72b455eb67b4`，锁测清单 `.eng/test-locks/adm-devices-passkeys-ui-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/settings/devices/page.tsx`
- `apps/admin/src/app/settings/devices/loading.tsx`
- `apps/admin/src/app/settings/devices/error.tsx`
- `apps/admin/src/app/settings/devices/devices-passkeys-model.ts`
- `apps/admin/src/app/settings/devices/devices-passkeys-workbench.tsx`
- `apps/admin/src/app/settings/devices/active-sessions-panel.tsx`
- `apps/admin/src/app/settings/devices/passkeys-panel.tsx`
- `apps/admin/src/app/settings/devices/messages.en.json`
- `apps/admin/src/app/settings/devices/messages.zh-CN.json`
- `apps/admin/tests/adm-devices-passkeys-ui.test.ts`
- `.eng/test-locks/adm-devices-passkeys-ui-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-devices-passkeys-ui-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-devices-passkeys-ui.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`9 passed (9)`（6.08s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-DEVICES-PASSKEYS-UI-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/settings/devices/`）
   - 十六进制硬编码色值、`rgb/hsl`、任意字号与非语义 Tailwind 色板：零命中
   - 危险 DOM/脚本调用（`dangerouslySetInnerHTML`、`innerHTML`、`eval(`、`new Function`）：零命中
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 各 104 行，结构与键集 100% 对称，英文无中文残留

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制执行 `await requireSession()` 与 `isUnprovisionedLocalDemoSession(session)`；未开通本地演示租户渲染 `LocalDemoNotice`，正式态仅将脱敏短码 `ACT-XXXXXX` / `WSP-XXXXXX` / `SES-XXXXXX` 传入客户端，不透传原始 `session.tenantId` / `session.userId`。
- `normalizeSessionsPayload` 与 `normalizePasskeysPayload` 对所有输入字段做白名单解析与 `redactRawUuid` / `containsRawUuid` 清洗；`syncAcceptedPasskeysSignal` 仅采用服务端权威下发 `rpId`（不采信客户端 `window.location.hostname`）。

### 权限矩阵
- 当前活跃会话受 `canRevokeDeviceSession` 双重保护：UI 层渲染 `disabled` 的 `data-action="current-session-protected"` 按钮，逻辑层 `handleRevokeSingleSession` 与 `revokeSingleSessionFromList` 均拒绝下线 `isCurrent === true` 的会话。
- 单台下线、退出其他全部设备、删除通行密钥三类破坏性写操作均须经 `ConfirmDialog`（原生 `<dialog>`、`tone="danger"`）二次确认后方才发起 `DELETE` 请求，并附带 `Origin: window.location.origin` 与 `cache: 'no-store'`。

### 幂等性
- `loadSessions` 与 `loadPasskeys` 均通过递增请求序号 ref（`sessionsReqSeqRef` / `passkeysReqSeqRef`）丢弃过期竞态响应。
- `handleRegisterClick` 使用 `registering` 状态锁防止重复点击；`revokeSingleSessionFromList`、`revokeAllOtherSessionsFromList`、`normalizeSessionsPayload`、`normalizePasskeysPayload`、`parseUserAgentSummary` 与 `resolvePasskeyProviderLabel` 均为纯函数，输出确定可复现。

### 错误处理
- `loading.tsx` 复用 `RouteSkeleton`（`aria-busy`）；`error.tsx` 声明 `'use client'` 并复用 `RouteError`，不泄露堆栈或内部连接串。
- `/api/auth/sessions` 与 `/api/auth/passkeys` 返回 `404`/`501` 时诚实降级为待接入提示（`role="status"`），绝不伪造其他在线设备或已登记通行密钥；返回其他非 OK 状态或网络异常时隔离渲染 `role="alert"` 与 `min-h-11` 一键重试按钮。
- 浏览器 WebAuthn Signal API `syncAcceptedPasskeysSignal` 异常仅 `console.warn` 捕获，不中断主界面交互。

### 敏感数据
- 源码、词典与测试中无任何真实密钥、Token 或个人凭据；`secret-scan.mjs` 扫描通过。
- 36 位原始 UUID 通过 `redactRawUuid` 统一脱敏为 `SES-XXXXXX` / `PK-XXXXXX` 短码；全零或未知 AAGUID 一律回退至可读默认名称 `fallbackProviderName`，不向 DOM 暴露原始 AAGUID；`isValidBase64Url` 严格校验无填充 Base64URL。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 双语对称）
- **Tokens v2**：全目录使用 `bg-surface`、`bg-canvas`、`border-line`、`text-ink`、`text-ink-muted`、`bg-ok-soft`、`text-ok`、`bg-warn-soft`、`text-warn`、`bg-danger-soft`、`text-danger`、`bg-info-soft`、`text-info` 等语义令牌，零硬编码色值。
- **无障碍与 390px 触控**：所有按钮与导航链接具备 `min-h-11`（>=44px）；容器配置 `min-w-0` / `[overflow-wrap:anywhere]` 防窄屏溢出；`ConfirmDialog` 绑定 `returnFocusRef` 归还焦点；状态提示采用 `role="status"`、错误提示采用 `role="alert"`。
- **双语对称**：`messages.en.json` 与 `messages.zh-CN.json` 键集完全对称，英文无中文残留、无内部研发代号泄露。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/admin/src/app/settings/devices/devices-passkeys-workbench.tsx` (L215/240/264/282) | 读请求通过注入的 `runtimeFetch` 发起，四个写操作直接调用全局 `fetch`；后续可统一走 `runtimeFetch` 以便测试注入更一致。 | 后续演进建议 |
| OBS-2 | Info（非阻塞） | `apps/admin/src/app/settings/devices/passkeys-panel.tsx` (L188/217) | 登记按钮的 `aria-describedby` 条件为 `!backendConnected`，而 `#passkey-backend-pending-notice` 渲染条件为 `!backendConnected && !loadError`；加载报错态下建议同步收紧为 `!backendConnected && !loadError` 避免悬空 ID 引用。 | 后续演进建议 |
| OBS-3 | Info（非阻塞） | `apps/admin/src/app/settings/devices/devices-passkeys-model.ts` (L60–72, L241–245) | `shortDeterministicHash` 使用 32 位 FNV-1a 转 6 位 base-36 短码并配合 `:idx` 后缀消解列表内碰撞，作为脱敏展示短码足够合理。 | 后续演进建议 |
| OBS-4 | Info（非阻塞） | `apps/admin/src/app/settings/devices/devices-passkeys-workbench.tsx` (L264–273) | `handleRegisterPasskey` 在 `POST /api/auth/passkeys/register/options` 返回 `ok` 后当前刷新 `loadPasskeys()`，待 WebAuthn 后端完整接入后可串联 `navigator.credentials.create` 与 `register/verify` 闭环。 | 后续演进建议 |

## 5. 结论

经独立逐行源码审阅与本地门禁实测，任务 `ADM-DEVICES-PASSKEYS-UI`（PR #1334）满足全部交付契约、J2-04 六维要求以及 Tokens v2 / 无障碍 / 诚实未接入降级规范，未发现阻塞性或功能性缺陷（记录 4 项非阻塞 Info 建议），评审结论为 `APPROVED`。
