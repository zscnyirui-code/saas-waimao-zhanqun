# 独立交叉评审报告：ADM-SITE-MAINTENANCE-CONSOLE-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-SITE-MAINTENANCE-CONSOLE-UI`（模块 `C3` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1325 / `85956eb4`（`2026-12-16T04:51:18Z`，分支 `agent/agy2-adm-site-maintenance-console-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/admin/src/app/site/maintenance/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 严格守卫租户会话；未开通演示租户渲染 `LocalDemoNotice`，真实租户按语言作用域挂载 `SiteMaintenanceWorkbench`。
- 维护总览直连 `GET /api/site/releases` 与 `GET /api/site/domains`（`no-store`），页面语种覆盖与版本差异接口严格按当前租户会话隔离。

## 2. 权限矩阵

- 页面聚焦站点运维只读检视与深链跳转（`/site/releases`、`/site/domains`、`/seo`、`/editor`），不包含越权发布或直接覆盖生产数据的写操作。

## 3. 幂等性

- 页面语种覆盖检视器在前端先拦截非法 UUID 输入（零无效请求），已保存页面版本列表采用精确 `?before=` 游标分页，版本差异对比严格携带 `?from=&to=` 双参数，重复查询与刷新均保持幂等。

## 4. 错误处理

- 路由配备独立 `loading.tsx` 与 `error.tsx` 边界，工作台实现多分区故障隔离（总览、语种覆盖、版本对比互不拖垮），无内部错误堆栈泄露。
- 静态扫描 `apps/admin/src/app/site/maintenance/` 全部 8 个 `.ts`/`.tsx` 文件，实际危险 DOM 调用命中 `0`（仅注释说明清空输入以避免 `innerHTML` 残留 UUID）、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- `site-maintenance-workbench.tsx` 在 UUID 校验通过后立即清空输入框可见文本，并对渲染结果进行脱敏，确保 DOM 零原始 36 位 UUID 残留；全仓密钥扫描 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/site/maintenance/{page.tsx,loading.tsx,error.tsx,maintenance-console-model.ts,site-maintenance-workbench.tsx,maintenance-overview-section.tsx,locale-coverage-section.tsx,saved-versions-compare-section.tsx,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **141/141 完全对称**；锁测清单 `.eng/test-locks/adm-site-maintenance-console-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **11/11 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 单测用例 6/7 存在测试侧 React `act(...)` 警告，不影响线上行为与断言通过，可后续顺手收敛。
