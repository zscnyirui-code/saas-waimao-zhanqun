# 独立交叉评审报告：ADM-FACTS-INTAKE-PARSE

- **评审任务 ID**：`XR-ADM-FACTS-INTAKE-PARSE`
- **原任务 ID**：`ADM-FACTS-INTAKE-PARSE`（PR #1428，合并提交 `dc24a07e61f30d7f59bb95c7e5d8474dc7a38ad4`，锁测清单 `.eng/test-locks/adm-facts-intake-parse-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/facts/intake-parse/page.tsx`
- `apps/admin/src/app/facts/intake-parse/loading.tsx`
- `apps/admin/src/app/facts/intake-parse/error.tsx`
- `apps/admin/src/app/facts/intake-parse/intake-parse-model.ts`
- `apps/admin/src/app/facts/intake-parse/intake-parse-workbench.tsx`
- `apps/admin/src/app/facts/intake-parse/intake-parse-dialogs.tsx`
- `apps/admin/src/app/facts/intake-parse/messages.en.json`
- `apps/admin/src/app/facts/intake-parse/messages.zh-CN.json`
- `apps/admin/tests/adm-facts-intake-parse.test.ts`
- `.eng/test-locks/adm-facts-intake-parse-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-facts-intake-parse-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/adm-facts-intake-parse.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`14 passed (14)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-FACTS-INTAKE-PARSE-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/facts/intake-parse/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 131 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制执行 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session) -> LocalDemoNotice`；服务端查询 `parse_job` / `source_file` 经 `db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, ...)` 执行，且显式叠加 `WHERE j.tenant_id = $1 AND app_member_can(j.tenant_id, 'fact.manage', 'read')` 双重隔离。
- `buildSafeScopeKey` 对 `tenantId`/`userId` 脱敏后再作为工作台 `key`，不向客户端泄漏原始 UUID。

### 权限矩阵
- 服务端同步查询 `app_member_can($1::uuid, 'fact.manage', 'write')` 计算 `readOnlyMember`，只读成员无法触发列映射重提、批量复核确认或覆盖写操作。

### 幂等性
- `parse_job` 查询按 `DISTINCT ON (j.source_file_id) ... ORDER BY j.source_file_id, j.attempt DESC LIMIT 30` 稳定收敛至每个源文件的最新解析尝试（上限 `MAX_PARSE_JOB_ATTEMPTS = 20`）；列映射必填字段（`attributeKey`/`valueDisplay`/`evidenceSource`）与重复列检测均为纯函数。

### 错误处理
- `isDocumentParserConfigured()` 检查 `OCR_ENDPOINT` 与 `DOCUMENT_PARSER_ENABLED`，未配置时诚实告知解析服务状态；数据库不可用或无 `DATABASE_URL` 时安全回退为空队列不崩溃；`loading.tsx` 与 `error.tsx` 满足无障碍骨架与 `role="alert"` 零堆栈泄漏重试恢复。

### 敏感数据
- `scrubUuidText` 与 `formatReferenceBadge` 对 `JOB`/`FCT`/`EVD`/`PAG`/`QTE` 标识执行 36 位 UUID 脱敏；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含唯一证据影响 / Tokens v2 / 双语对称）
- **导航与触控规范**：`/facts`、`/facts/dnt`、`/facts/incoterms` 导航链接均满足 `min-h-11`（>=44px）触控高度，包含唯一证据下游页面与报价单影响弹窗（`SoleEvidenceImpactReport`）。
- **Tokens v2 与双语对称**：零硬编码十六进制色值与危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 131 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行代码审阅、14 项锁测、类型检查与静态扫描均未发现阻塞性或安全缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `ADM-FACTS-INTAKE-PARSE`（PR #1428）完整落地了资料进件解析预览、列映射修正重提、批量候选复核、唯一证据影响提示与 `app_member_can` 租户读写权限校验，14 项锁测与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
