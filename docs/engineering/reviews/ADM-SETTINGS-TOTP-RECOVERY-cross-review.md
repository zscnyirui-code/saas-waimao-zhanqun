# 独立交叉评审报告：ADM-SETTINGS-TOTP-RECOVERY

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-SETTINGS-TOTP-RECOVERY`（模块 `A1` / 优先级 `P0`）
- **目标 PR / 合并提交**: PR #1392 / `ed8c2956d063`（`2026-12-17T15:26:33Z`，分支 `agent/agy2-adm-settings-totp-recovery`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/settings/two-factor/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 严格执行商户会话守卫与未开通演示租户隔离。
- 服务端通过 `buildTwoFactorAccountSummary({ rawTenantId: session.tenantId, rawUserId: session.userId, locale })` 派生脱敏摘要，绝不向客户端组件透传原始 36 位租户或用户 UUID。

## 2. 权限矩阵

- 两步验证真实绑定、本地纯 SVG 二维码展示、一次性恢复码生成与重置确认弹窗（`two-factor-dialogs.tsx`）仅向已登录且已开通的商户会话开放；未开通演示会话统一切换 `LocalDemoNotice`。

## 3. 幂等性

- 绑定核验、恢复码重签与解绑操作均具备受控提交态防重保护，并以服务端真实绑定态为准刷新页面状态，防止重复提交或恢复码状态不同步。

## 4. 错误处理

- 路由配备独立 `loading.tsx`（`aria-busy` 骨架屏）与 `error.tsx`（安全错误恢复边界，零堆栈泄露）。
- 静态扫描 `apps/admin/src/app/settings/two-factor/` 下全部 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 与 `ui-press-outline`/`min-h-11` 规范。

## 5. 敏感数据

- TOTP 二维码由纯本地 SVG 渲染，不向任何第三方图像服务外发密钥 URI；36 位原始 UUID 零透传；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/settings/two-factor/{page.tsx,loading.tsx,error.tsx,two-factor-model.ts,two-factor-workbench.tsx,two-factor-dialogs.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **95/95 完全对称**；锁测清单 `.eng/test-locks/adm-settings-totp-recovery-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **9/9 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
