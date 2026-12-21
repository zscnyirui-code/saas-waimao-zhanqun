# 独立交叉评审报告：ADM-INQ-STUDIO-STATES

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-INQ-STUDIO-STATES`（模块 `D3` / 优先级 `P0`）
- **目标 PR / 合并提交**: PR #1393 / `7546f387b73c`（`2026-12-17T15:36:35Z`，分支 `agent/agy2-adm-inq-studio-states`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/inquiries/studio/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 严格执行商户会话守卫与未开通演示租户隔离。
- 首屏真实数据库查询通过 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, ...)` 执行，所有 SQL 均通过 `app_tenant_id()` 与 `app_user_id()` 绑定 RLS 租户与成员边界，并过滤测试询盘（`is_test = false`）。

## 2. 权限矩阵

- 服务端根据 `membership.role` 与 `tenant.sales_sees_own_inquiries_only` 强制收紧销售员仅看本人负责询盘（`assignee_id = app_user_id()`）；对 `VIEWER` 角色在服务端即刻脱敏买家邮箱与电话（`buyerEmail = null`, `buyerPhone = null`），并标记 `piiRedacted: true`。
- 三大真实业务动作（编辑草稿 `PUT`、批准发送 `POST`、生成报价跳转 `/quotes?quote=<id>`）在未选中询盘时强制 `disabled`，未配置发送通道时诚实入队而非伪造已发送。

## 3. 幂等性

- 草稿保存、批准发送与报价生成动作均具备受控提交态防重保护，分渠道送达恢复流程以服务端真实回执状态驱动十子状态机，防止重复发送与状态撕裂。

## 4. 错误处理

- 首屏数据库查询配备 `try/catch` 优雅降级；路由配备独立 `loading.tsx` 与 `error.tsx` 边界，零堆栈与原始 UUID 泄露。
- 静态扫描 `apps/admin/src/app/inquiries/studio/` 下全部 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 与 `ui-press-outline`/`min-h-11` 规范。

## 5. 敏感数据

- `VIEWER` 角色买家联系方式在服务端即刻置空脱敏；工作台键经 `buildInquiryStudioScopeKey` 派生；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/inquiries/studio/{page.tsx,loading.tsx,error.tsx,inquiry-studio-model.ts,inquiry-studio-workbench.tsx,inquiry-studio-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **186/186 完全对称**；锁测清单 `.eng/test-locks/adm-inq-studio-states-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **9/9 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
