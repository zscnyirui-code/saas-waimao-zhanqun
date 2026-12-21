# 独立交叉评审报告：WWW-SIGNUP-INVITE-WIRE

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `WWW-SIGNUP-INVITE-WIRE`（模块 `A1` / 优先级 `P0`）
- **目标 PR / 合并提交**: PR #1386 / `851ff29f3058`（`2026-12-17T12:00:10Z`，分支 `agent/agy2-www-signup-invite-wire`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/www/src/app/join/invite-wire/page.tsx` 为公开开户邀请码入口，不接触任何租户数据库记录；所有目标管理端跳转链接均经 `parseSafeAdminOrigin` 与 `resolveSafeAdminLoginHref(safeAdminOrigin, [safeAdminOrigin])` 白名单校验，杜绝开放重定向与跨源劫持。

## 2. 权限矩阵

- 强制结合 Turnstile 配置门禁（`resolveInviteTurnstileConfig(process.env)`）与服务端邀请码四态核验，仅在核验通过后签发一次性 Handoff 令牌移交商户后台开户页，避免未授权绕过邀请制。

## 3. 幂等性

- 邀请码核验与一次性 Handoff 交接遵循受控提交态防重，归因参数经 `pickInviteAttributionParams(query)` 白名单透传，避免重复提交或脏参数污染。

## 4. 错误处理

- 元数据显式设置 `robots: { index: false, follow: false }` 防止搜索引擎收录邀请入口；路由配备独立 `loading.tsx` 与 `error.tsx` 边界，并完整提供 `#main` 跳至正文无障碍链接。
- 静态扫描 `apps/www/src/app/join/invite-wire/` 下全部 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 与 `min-h-11` 规范。

## 5. 敏感数据

- 仅向客户端传递公开 `turnstileSiteKey` 与白名单 `allowedAdminOrigins`，不暴露服务端私钥；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/www/src/app/join/invite-wire/{page.tsx,loading.tsx,error.tsx,invite-wire-model.ts,invite-wire-workbench.tsx,messages.en.json,messages.zh-CN.json,messages.zh-TW.json}`。
- 三语 `messages.*.json`（`en` / `zh-CN` / `zh-TW`）键值 **69/69/69 完全对称**；锁测清单 `.eng/test-locks/www-signup-invite-wire-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/www` 单测 **9/9 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
