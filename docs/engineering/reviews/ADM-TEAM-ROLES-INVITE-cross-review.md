# 独立交叉评审报告：ADM-TEAM-ROLES-INVITE

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-TEAM-ROLES-INVITE`（模块 `A2` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1390 / `1624d736`（`2026-12-17T14:03:53Z`，分支 `agent/agy2-adm-team-roles-invite`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/team/roles-invite/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话；数据库读取经 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true })` 执行，查询严格按 `WHERE m.tenant_id = $1 AND m.status = 'ACTIVE'` 过滤成员数据。
- 工作台组件以 `buildTeamScopeKey(session.tenantId, session.userId, locale)` 作为 React `key`，避免跨租户或跨成员切换残留本地状态。

## 2. 权限矩阵

- 服务端通过 `normalizeTeamRole(currentRow?.role ?? 'VIEWER')` 归一化当前操作人角色并传给 `TeamRolesInviteWorkbench`；具备角色权限矩阵展示、按角色筛选与关键词搜索。
- 针对最后一位所有者实施防锁定双重保护（禁用操作并提供清晰说明，触发 0 写请求），移除成员与委任所有者均接入原生 `<dialog>` 二次确认（`team-confirm-dialog.tsx`）。

## 3. 幂等性

- 成员角色变更（PATCH）携带乐观锁 `expectedVersion`，遇到 409 并发冲突时给出清晰提示并阻止静默覆盖；高危确认态具备受控防重提交机制。

## 4. 错误处理

- 路由配备独立 `loading.tsx` 与 `error.tsx` 边界，四态边界守卫完整且无敏感堆栈或内部代号泄露。
- 静态扫描 `apps/admin/src/app/team/roles-invite/` 下全部 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- 仅向客户端透传脱敏后的成员展示信息与 `emailConfigured` 布尔标志，未暴露 SMTP/Resend 凭证或会话密钥；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/team/roles-invite/{page.tsx,loading.tsx,error.tsx,team-roles-invite-model.ts,team-roles-invite-workbench.tsx,team-confirm-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **136/136 完全对称**；锁测清单 `.eng/test-locks/adm-team-roles-invite-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **11/11 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
