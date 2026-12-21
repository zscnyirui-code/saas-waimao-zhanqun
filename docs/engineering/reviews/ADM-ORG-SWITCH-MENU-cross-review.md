# 独立交叉评审报告：ADM-ORG-SWITCH-MENU

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-ORG-SWITCH-MENU`（模块 `A2` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1387 / `dfb84995`（`2026-12-17T13:45:10Z`，分支 `agent/agy2-adm-org-switch-menu`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/settings/switch-org/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话，默认快照经 `buildDefaultOrgSwitchSnapshot({ rawTenantId: session.tenantId, rawUserId: session.userId })` 生成脱敏工作区摘要，不向客户端透传原始 36 位会话/租户 UUID。
- 仅存在单个组织时诚实渲染当前工作区摘要与账号安全菜单，绝不伪造多组织列表或渲染无意义切换按钮。

## 2. 权限矩阵

- 严格限定已登录会话访问 `/settings/switch-org`，账号安全菜单安全接入 `signOutAction={signOut}` 服务端退出动作并提供 `/settings/security` 与 `/settings` 导航入口。
- 切换工作区前由 `draft-guard-dialog.tsx` 拦截未保存草稿，防止误切换导致业务数据丢失。

## 3. 幂等性

- 组织切换与退出动作均遵循受控提交态防重；后端返回 404/501 时准确呈现未接入诚实态，避免反复盲目重试。

## 4. 错误处理

- 路由配备独立 `loading.tsx` 与 `error.tsx` 边界，覆盖加载态、404/501 未接入诚实态与真实单组织态，且无内部代号或堆栈泄露。
- 静态扫描 `apps/admin/src/app/settings/switch-org/` 下全部 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- 客户端严格零原始 36 位 UUID 暴露，工作台使用服务端生成的 `randomUUID()` 作为重置 `key`；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/settings/switch-org/{page.tsx,loading.tsx,error.tsx,org-switch-model.ts,org-switch-workbench.tsx,draft-guard-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **78/78 完全对称**；锁测清单 `.eng/test-locks/adm-org-switch-menu-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **8/8 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
