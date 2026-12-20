# 独立交叉评审报告：ADM-SITE-TEMPLATE-CENTER

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-SITE-TEMPLATE-CENTER`（模块 `C1` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1426 / `d668c228881f3051ecd8cf7a77efa5c9641cc1d1`（`2026-12-18T13:33:29Z`，分支 `agent/agy2-adm-site-template-center`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/admin/src/app/site/templates/page.tsx` 通过 `requireSession()` 强制校验租户会话，并调用 `loadSiteTheme(db, session, undefined, locale)` 严格在当前租户上下文读取站点主题配置。
- 通过 `buildTemplateCenterScopeKey` 对租户/站点作用域键进行哈希隔离，防止跨租户本地状态串扰。

## 2. 权限矩阵

- `template-center-model.ts` 显式支持 `isReadOnly` 只读门控，限制无写权限角色触发模板切换与主题保存操作。
- 未配置本地演示会话时通过 `isUnprovisionedLocalDemoSession(session)` 拦截并渲染 `LocalDemoNotice`，避免未授权进入写操作工作台。

## 3. 幂等性

- 保存主题端点对 `siteId` 实施 `encodeURIComponent(siteId)` 编码，并通过 `template-switch-dialog.tsx` 提供模板切换二次确认，防止重复提交或误点击覆盖现有站点主题。
- 10 行业 × 8 页面类型矩阵与 `INQUIRY_ACCENT_PRESET_KEYS`（`indigo` / `ocean` / `emerald` / `amber`）均为确定性纯函数映射，重复应用同一预设结果幂等。

## 4. 错误处理

- 目录配备独立的 `loading.tsx` 与 `error.tsx` 路由错误边界；数据库暂不可用时 `page.tsx` 安全回退至客户端默认态，不向前端泄漏底层异常堆栈。
- 静态扫描危险 DOM 调用与硬编码十六进制色值命中数为 `0`。

## 5. 敏感数据

- `template-center-model.ts` 基于 `fnv1aHex` 实现 `toShortTemplateRef` 与 `redactRawUuids`，确保客户端状态、UI 展示与诊断文案中均不泄漏 36 位原始 UUID。
- 密钥扫描（`secret-scan.mjs`）0 处疑似密钥。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/site/templates/{page.tsx,loading.tsx,error.tsx,template-center-model.ts,template-center-workbench.tsx,template-switch-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 顶部提供 5 个 `min-h-11` 导航链接（`/site`、`/site/theme`、`/site/pages`、`/site/releases`、`/editor`）；中英文 `messages.*.json` 键值 **129/129 完全对称**。
- 锁测清单 `.eng/test-locks/adm-site-template-center-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **12/12 全部通过**，`tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
