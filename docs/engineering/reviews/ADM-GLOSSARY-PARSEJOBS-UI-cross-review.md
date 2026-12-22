# 独立交叉评审报告：ADM-GLOSSARY-PARSEJOBS-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-GLOSSARY-PARSEJOBS-UI`（模块 `B7` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1313 / `e73eb885`（`2026-12-15T21:13:00Z`，分支 `agent/agy2-adm-glossary-parsejobs-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/admin/src/app/content/glossary/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话；服务端预取解析任务使用 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true })` 并在 SQL 中显式绑定 `j.tenant_id = $1` 与 `f.tenant_id = j.tenant_id`，严格遵守多租户 RLS 隔离。
- 客户端工作台通过 `${session.tenantId}:${session.userId}:${uiLocale}` 隔离租户与成员状态缓存。

## 2. 权限矩阵

- 服务端 SQL 显式校验 `app_member_can(j.tenant_id, 'fact.manage', 'read')`，未授权成员无法读取文档解析记录；禁译词表增删改与解析任务重试操作均限定在当前租户权限边界内。

## 3. 幂等性

- 服务端按 `DISTINCT ON (j.source_file_id) ... ORDER BY j.source_file_id, j.attempt DESC LIMIT 30` 聚合最新解析尝试，避免重复展示历史记录；客户端重试与词表提交具备加载态防重保护。

## 4. 错误处理

- 数据库未配置或查询异常时 `loadInitialParseJobs` 安全回退空数组，并如实检测 `isExternalParserConfigured()` 呈现外部解析器未接入诚实态；路由配备独立 `loading.tsx` 与 `error.tsx` 边界，无内部堆栈泄露。
- 静态扫描 `apps/admin/src/app/content/glossary/` 全部 7 个 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- `scopeKey` 仅作 React `key` 使用，未向客户端暴露数据库连接串、OCR 密钥或内部凭证；全仓密钥扫描 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/content/glossary/{page.tsx,loading.tsx,error.tsx,glossary-parsejobs-model.ts,glossary-workbench.tsx,dnt-glossary-section.tsx,parse-jobs-section.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **121/121 完全对称**；锁测清单 `.eng/test-locks/adm-glossary-parsejobs-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **8/8 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
