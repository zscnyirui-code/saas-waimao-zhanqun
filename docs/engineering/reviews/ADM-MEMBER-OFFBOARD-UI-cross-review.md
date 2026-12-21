# 独立交叉评审报告：ADM-MEMBER-OFFBOARD-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-MEMBER-OFFBOARD-UI`（模块 `A2` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1403 / `f26dc81bd589`（`2026-12-18T13:02:19Z`，分支 `agent/agy2-adm-member-offboard-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/team/member-offboard/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 严格执行商户会话守卫；在已配置数据库且租户/用户 UUID 合法时，通过 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, ...)` 与参数化 SQL（`WHERE m.tenant_id = $1`）读取本租户成员快照，严格遵循 RLS 租户隔离。
- 工作台键经 `buildOffboardScopeKey(session.tenantId, session.userId, locale)` 派生，跨租户数据完全隔离。

## 2. 权限矩阵

- 仅当当前操作人在本租户 `membership` 中状态为 `ACTIVE` 时按其真实角色归一化 `actorRole`（否则降级 `VIEWER`）；离任交接流程严格筛选合格接手人并排除离任者自身，最终执行需通过原生 `<dialog>` 6 位动态码二次验证（`member-offboard-confirm-dialog.tsx`）。

## 3. 幂等性

- 主链路严格遵循 `start -> check_open_work -> 原生 <dialog> 6 位动态码验证 -> completed_receipt` 状态机，携带成员版本与提交防重保护，确保未完询盘原首响截止时间 1:1 保留不被重置，且即时会话吊销回执一致。

## 4. 错误处理

- 服务端数据库首屏读取配备 `try/catch` 优雅降级；路由配备独立 `loading.tsx`（含 `aria-busy`）与 `error.tsx`（支持 `reset` 重试且零敏感堆栈泄露）。
- 静态扫描 `apps/admin/src/app/team/member-offboard/` 下全部 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 与 `min-h-11` 规范。

## 5. 敏感数据

- 服务端 SQL 全量参数化，错误边界不泄露内部堆栈或密钥信息；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/team/member-offboard/{page.tsx,loading.tsx,error.tsx,member-offboard-model.ts,member-offboard-workbench.tsx,member-offboard-confirm-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **133/133 完全对称**；锁测清单 `.eng/test-locks/adm-member-offboard-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **12/12 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
