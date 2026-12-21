# 独立交叉评审报告：ADM-AI-ROUTING-PREFS

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-AI-ROUTING-PREFS`（模块 `H1` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1405 / `a00d2655d777`（`2026-12-18T13:02:23Z`，分支 `agent/agy2-adm-ai-routing-prefs`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/settings/ai/routing-prefs/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 强制执行登录态与演示租户隔离守卫。
- 服务端通过 `buildRoutingWorkspaceSummary({ rawTenantId: session.tenantId, rawUserId: session.userId, locale })` 生成脱敏 `scopeKey`，严禁向客户端透传原始 36 位租户/成员 UUID。

## 2. 权限矩阵

- 7 类核心 AI 任务 × 4 档路由偏好 × 4 种运行状态矩阵均受商户会话守卫保护；建站核心任务明确强制禁止硬拦截，仅允许安全降级策略，避免关键主链路中断。
- 顶部导航提供 `/settings/model`、`/settings/ai/consent` 与 `/settings` 明确关联入口，未开通演示会话统一切换 `LocalDemoNotice`。

## 3. 幂等性

- 路由偏好与单任务月预算上限保存采用受控提交态防重，并以服务端返回配置为准同步工作台状态，避免重复提交或本地脏状态覆盖。

## 4. 错误处理

- 路由配备独立 `loading.tsx` 与 `error.tsx` 边界，单任务预算超限拦截/降级状态与接口异常均以结构化双语文案呈现。
- 静态扫描 `apps/admin/src/app/settings/ai/routing-prefs/` 下全部 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 与 `ui-press-outline`/`min-h-11` 规范。

## 5. 敏感数据

- 客户端组件完全不接收原始 36 位 UUID（测试套件已专项验证 36 位 UUID 零泄露）。
- 密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/settings/ai/routing-prefs/{page.tsx,loading.tsx,error.tsx,routing-prefs-model.ts,routing-prefs-workbench.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **96/96 完全对称**；锁测清单 `.eng/test-locks/adm-ai-routing-prefs-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **11/11 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
