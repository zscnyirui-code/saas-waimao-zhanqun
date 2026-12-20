# 交叉评审报告：XR-OPS-DISPUTE-EVIDENCE-PG · O32 拒付证据清单 PostgreSQL 仓储（复用 `0630` `dispute.evidence_checklist`）

- 评审任务：`XR-OPS-DISPUTE-EVIDENCE-PG`
- 任务编号：`OPS-DISPUTE-EVIDENCE-PG`（PR #1447，合并提交 `2754abe63629fce063585eb2a746e91df0a060b6`，实现分支 `agent/agy4-ops-dispute-evidence-pg`）
- 实现作者（actor）：`gemini-agy4`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy4` 异体工位（`gemini:agy6`，工作分支 `agent/xr-ops-dispute-evidence-pg`）执行，逐行复核 PR #1447 合并提交 `2754abe6` 的全部 5 个变更文件（`+956 / -0`），并穿透核查底层 SQL 迁移（`0630_e4_ledger_refund_dispute.sql`、`0920_i1_ops_console.sql`）与 `DISPATCH-2026-12-15.md` §0/§2-M3 所有者裁定约束：

1. `packages/db-repositories/src/ops-dispute-evidence-repo.ts`（`+602` 行）：`getDisputeCase`、`updateEvidenceItem`、`submitDisputeEvidence`、`recordDisputeFromWebhookInDb`；
2. `packages/db-repositories/src/index.ts`（`+1` 行）：导出 `./ops-dispute-evidence-repo.ts`；
3. `packages/db-repositories/tests/ops-dispute-evidence-pg.test.ts`（`+325` 行，5 组全量迁移 PGlite 真库验收测试）；
4. `.eng/test-locks/ops-dispute-evidence-pg-tests.json`：独立测试锁清单（SHA-256 指纹核验通过，未改动任何既有锁定测试）；
5. `.eng/inbox/OPS-DISPUTE-EVIDENCE-PG.json`：ENG-22 分片台账（已归并主线）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：严格遵守所有者 2026-12-15 裁定复用既有 `0630` `dispute` 表（未冗余建表，未改动已应用迁移）。`dispute` 表具备 `tenant_id NOT NULL`、`SELECT app_secure_tenant_table('dispute', 'SELECT, UPDATE')` 强制 RLS、以及组合外键 `FOREIGN KEY (tenant_id, payment_request_id, provider, currency) REFERENCES payment_request (tenant_id, id, provider, currency)`（`0630:169`），从数据库层根除跨租户 `payment_request_id` 混绑；`appendDisputeAudit` 与 `INSERT INTO staff_action` 均精确绑定 `current.tenantId`（争议行所属租户），`app_public` 零权限。
- [x] **权限矩阵**：所有入口函数均先行调用 `verifyOpsPlatformStaffInDb`（`ops-platform-wiring.ts:137-141`），强制校验 `db.roles.includes('app_platform')`（`DB_ENTRY=ops` 最小权限入口）、拒绝 `SYSTEM_STAFF_ID` 伪造员工会话，并向数据库真实核查 `staff_account` 活跃角色：只读查询 `getDisputeCase` 开放 `DISPUTE_EVIDENCE_READ_ROLES`（含 `REVIEWER`、`SUPPORT`），而写操作 `updateEvidenceItem`、`submitDisputeEvidence`、`recordDisputeFromWebhookInDb` 严格收敛至 `DISPUTE_EVIDENCE_WRITE_ROLES`（`PLATFORM_ADMIN`、`OPERATIONS`、`FINANCE_OPS`）；审计角色 `REVIEWER` 与普通客服 `SUPPORT` 发起写操作实测确定性抛出 `AppError('forbidden')`（HTTP `403`）。
- [x] **幂等性**：① 支付机构拒付回调 `recordDisputeFromWebhookInDb`（第 538–601 行）依托 `UNIQUE (tenant_id, provider, provider_dispute_id)` 执行 `ON CONFLICT (tenant_id, provider, provider_dispute_id) DO NOTHING RETURNING ...`，冲突回读既有快照并返回 `created: false`，并发或重复回调绝不新建第二条记录；② `submitDisputeEvidence` 强制校验 `/^[A-Za-z0-9_.:-]{16,128}$/` `idempotencyKey` 并写入 `staff_action.idempotency_key`（`UNIQUE`），且在事务内 `SELECT ... FOR UPDATE` 行锁下对已提交争议返回确定性 `{ ok: false, code: 'already_submitted' }`，不重复写 `staff_action` 或 `audit_log`。
- [x] **错误处理**：默认失败关闭（fail-closed）。`updateEvidenceItem` 与 `submitDisputeEvidence` 均在 `db.asPlatform` 事务内执行 `SELECT ... FOR UPDATE` 行级悲观锁，按顺序拦截不存在（`not_found`）、已提交（`already_submitted`）、已结案（`dispute_closed`）、超过 `evidence_due_at`（`deadline_passed`，与数据库触发器 `trg_dispute_guard` `now() > OLD.evidence_due_at` 双重闭环）以及证据未齐（`evidence_incomplete` 并返回精确 `missingItems`），任一前置条件不满足均零写库。
- [x] **敏感数据**：严格遵守 J2-08 与最小化留痕原则。① `updateEvidenceItem` 写入 `audit_log.metadata` 时仅记录 `{ item, status, hasRef: boolean }`（第 363–367 行），不在审计元数据冗余回显业务凭证或自由备注；② 遵循 `0630` 列契约，`ref` 仅存内部发票号/会话号/运单号引用，不存放卡号或买家敏感 PII；③ 在 `B-007` 解除前，`submitDisputeEvidence` 默认 `sandbox = true`，显式标记 `receiptMode: 'SANDBOX'`、`receiptLabel: '沙箱'`，严守“沙箱不冒充真实外部提交”红线；④ 测试全部采用 `.test` 合成夹具，零真实商户数据或密钥。
- [x] **规格逐条对照**：完整对齐 `DISPATCH-2026-12-15.md` §0 裁定第 2、5 条及 §2-M3（`OPS-DISPUTE-EVIDENCE-PG`）：复用 `0630` `dispute.evidence_checklist`（严格匹配 `e_evidence_checklist_ok` 四种条目枚举、两种状态与 `MAX_CHECKLIST_ITEMS = 20` 上限），不扩展 `staff_action` 动作类型枚举（复用 `REFUND_REQUEST_DECISION` + `target_type = 'dispute'` 并同步写 `audit_log`）；独立测试锁 `.eng/test-locks/ops-dispute-evidence-pg-tests.json` SHA-256 指纹校验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危防御性增强观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/src/ops-dispute-evidence-repo.ts:443-467` | 同一 `disputeId` 的重复提交已在 `SELECT ... FOR UPDATE` 下提前收敛为 `already_submitted`；若调用方跨两个不同 `disputeId` 误复用同一 `idempotencyKey`，`staff_action_idempotency_key_key` 唯一约束会回滚整笔事务，但外层未套 `toAppError(err)` 将原生 `23505` 统一映射为 `AppError('conflict')`。 | 读代码 + `0920` 约束核对 | 非阻塞（事务原子回滚，无脏写） |
| 低（观察 O-02） | `packages/db-repositories/src/ops-dispute-evidence-repo.ts:319-351` | `updateEvidenceItem` 已校验 `MAX_CHECKLIST_ITEMS = 20` 与允许键集合，单条 `ref` / `note` 极端超长（令总 JSON 文本 `> 8000` 字节）时由底层 `0630` `CHECK (e_evidence_checklist_ok(evidence_checklist))` 拦截回滚，后续可在应用层前置单字段长度上限以返回更细粒度的 `invalid_input` 提示。 | 读代码 + `0630:25` 核对 | 非阻塞（DB CHECK 硬拦截） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/ops-dispute-evidence-pg-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/db-repositories run typecheck` → `tsc -p tsconfig.json` 零错误通过
- PGlite 全量迁移锁定测试实测：`pnpm --filter @platform/db-repositories exec vitest run tests/ops-dispute-evidence-pg.test.ts` → `1 passed (1)` 测试文件、`5 passed (5)` 用例全绿
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/OPS-DISPUTE-EVIDENCE-PG-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`pnpm gate:secrets`（对应 CI `pnpm accept`）→ 全部通过
