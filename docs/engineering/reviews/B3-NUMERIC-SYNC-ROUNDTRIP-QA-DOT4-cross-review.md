# 交叉评审报告：B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4 · 企业数字事实替代确认联动档案、待同步清单与编辑器预检独立验收

- 任务编号：`B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4`
- 关联实现 PR：`#405`（合并提交 `7ea4aee26`）
- 实现作者（actor）：`codex-dot4`
- 评审作者（actor）：`gemini-swarm`
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`apps/admin/tests/b3-numeric-sync-roundtrip-qa-dot4.test.ts:58-71,128-145,161-163` 在全量 86 份迁移的隔离 PGlite（`createEntryDb(fixture.appDriver, 'admin')`）中同时建立租户 A（员工数 `30` → `44`）与租户 B（员工数 `91`）；实测租户 A 会话通过 `factReaderForTenant` 读取租户 B 事实返回空（`L143`）、尝试确认租户 B 事实抛出 `not_found`（`L144`）、尝试覆盖保存租户 B 首页草稿返回 `{ ok: false }`（`L145`），且租户 A 完成数字事实替代确认后租户 B 的版本历史与读回值 `91` 毫发无损（`L162-L163`）。
- [x] **权限矩阵**：`L113-L119` 验证未登录匿名请求访问 `GET /api/company/numeric-facts` 与 `GET /api/company/pending-sync-pages` 均严格返回 `401` 且零数据库查询（`expect(getDb).not.toHaveBeenCalled()`）；已登录商户走 `OWNER` 会话与 `DB_ENTRY=admin`（`app_user`）最小权限入口执行草稿创建、确认与只读历史核查（`L72-L110`）。
- [x] **幂等性**：`L88-L93,132-136,146-151,159-161` 在同一页面 `FactoryStats` 区块内布置两处指向同一 `employee_count` 事实 ID 的引用（`Staff` 与 `Employees`），验证新候选草稿（`44`，`DRAFT`）未确认前不影响线上档案读值 `30` 与空待同步队列（`L137-L141`）；经用户主体确认替代旧事实后，`GET /api/company/pending-sync-pages` 对同一页面的两处旧引用去重后仅输出 1 条待同步页面记录（`L150-L151`），重复读取与拦截保存后 `page_version` 及 `fact_usage` 历史行数保持恒定不变（`L159-L161`）。
- [x] **错误处理**：`L152-L158` 验证旧事实被替代（`supersededFactId === a.id`）后，仍绑定旧事实 ID 的页面草稿加载时 `factValues` 为空对象而 `factBindings` 保留原绑定供前端定位，且继续调用 `saveDraftAction` 或 `publishAction` 均确定性失败关闭并返回精确本地化诊断 `MESSAGES.en.editor.factNotConfirmed`（`L156-L158`），绝不静默放行过期企业数字上线。
- [x] **敏感数据**：`L29-L43,52,64-70` 全程拦截外部网络调用（`outgoing` mock 断言 `not.toHaveBeenCalled()`，`L164`），双 GET 接口强制校验 `Cache-Control: private, no-store`（`L52`），测试夹具仅使用合成租户（`Fixture` / `@example.test`），且全仓 `secret-scan.mjs` 扫描 0 处疑似密钥。
- [x] **规格逐条对照**：对照 `docs/spec/modules/B3-*.md`（`B3-01`）与 `B2-03` 验收要求逐项核验：① 候选期旧确认数字继续有效；② 用户确认新数字后档案即时读回新值 `44`；③ 多处旧引用页面在待同步清单仅列一次；④ 未同步旧引用的草稿保存与发布预检双双拦截；⑤ 测试文件 SHA-256 锁定清单 `.eng/test-locks/b3-numeric-sync-roundtrip-qa-dot4-tests.json` 校验 `ok: true, checked: 1, mismatches: []`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高、中、低危缺陷；2 项全迁移隔离 PGlite 端到端往返验收断言严密且完全自包含。 | 实测通过 | 无需修复 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/b3-numeric-sync-roundtrip-qa-dot4-tests.json` → `{"ok":true,"checked":1,"mismatches":[]}`
- 隔离真迁移实跑：`./node_modules/.bin/vitest run tests/b3-numeric-sync-roundtrip-qa-dot4.test.ts`（于 `apps/admin`）→ `2 passed (2)`（耗时 `6.33s`）
- 评审结构核验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4-cross-review.md` → `ok: true`
