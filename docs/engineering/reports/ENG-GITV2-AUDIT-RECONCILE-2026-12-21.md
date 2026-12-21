# 全仓 P0 台账清零与 Git-v2 审计异常总平账报告（2026-12-21）

- **关联任务**：`FIX-ENG-DEPLOY-RECEIPT`（P0）、`ENG-GITV2-AUDIT-RECONCILE`（P1）
- **执行署名**：`gemini`（6 路并行分片核验 + 主线串行无冲突核销）
- **核验范围**：全仓 `243` 项 `P0` 任务（已标 `completed` `73` 项 + 本次核销 `170` 项 = `243/243` 全部闭环）、`15` 项历史无锁 `in_progress`/`testing` 任务、`7` 个历史滞留 `active` 工位记录及阻塞项 `B-024`。

## 1. 唯一未编码 P0 闭合：`FIX-ENG-DEPLOY-RECEIPT`

针对 `docs/engineering/reviews/ENG-DEPLOY-RECEIPT-cross-review.md` 指出的 `M1` 与 `L1–L3`：
1. **M1（目标提交迁移集合绑定）**：`infra/deploy/deploy.sh`、`.github/workflows/deploy.yml` 与 `infra/deploy/check-deploy-run.mjs`（新增 `readExpectedMigrationsFromDir` 与 `--migrations-dir`）直接比对 `packages/db/migrations` 下的实际最大迁移文件名与总文件数，严格拦截旧迁移版本、同 4 位编号异名文件与超界应用计数。
2. **L1（健康 JSON 严格判据统一）**：导出 `isValidAdminHealthJson`，统一校验普通 JSON 对象 `ok === true && db === "ok"`。
3. **L2（重启窗口瞬时 503 轮询与旧快照去重）**：`deploy.sh` 在 `waimao-stack` 重启前后比对首次旧 `4000/health` 快照防竞态，并对 `3100/api/health` 过渡期 `503` 持续轮询至恢复 `200`（耗尽仍为 `503` 则严格失败关闭）。
4. **L3（首行 UTF-8 BOM 剥离）**：`verifyServerReceipt` 与 `check-deploy-run.mjs` 日志解析统一剥离首行 `\uFEFF`。
5. **独立锁测**：新增 `tools/accept/tests/fix-eng-deploy-receipt.test.mjs` 与 `.eng/test-locks/locks-fix-eng-deploy-receipt-tests.json`，既有部署锁测零改动全绿通过。

## 2. 零冲突串行台账核销机制（`.eng/reconcile/`）

为避免直接修改 `2.3MB` `.eng/events.jsonl` 与 `1.4MB` `.eng/state.json` 在 CI 窗口期与并发 `XR-*` 分片 PR 产生合并冲突：
- 新增 `tools/eng/github/reconcile.mjs`，在 `agents-policy` 中强制要求任何触碰 `.eng/reconcile/**` 的 PR 必须携带有效的 `agents:manual` 授权标签（普通自动 PR 一律拦截）。
- 在 `agents-automerge` / `eng-ledger-rollup` 的 `eng-main-write` 主线串行互斥锁内，由 `inbox-rollup` 调用 `applyReconcileManifests` 原位创建检查点、补记核验通过证据、按 DAG 拓扑顺序核销全部 `170` 项滞留 `P0` 任务与 `22` 项 `eng audit` 异常、重绘 `TASKS.md`/`PROGRESS.md`/`HANDOVER.md`，并在落盘后执行 `eng verify` + `eng audit`（失败则整批字节级回滚）与清单自清理。

## 3. 诚实边界留痕

- `FIX-ENG-16`：代码侧环境隔离、最小权限 `sudoers` 模板与 `503` 失败关闭已合入；`XR-FIX-ENG-16` 指出的测试服主机侧特权初始化 `root` 账户与日常运行 `deploy` Unix 账户分离已在任务备注中显式留痕为主机运维基线跟踪项。
- `ENG-22` / `LAUNCH-P0-INQUIRY-WORKER-PG` / `LAUNCH-P0-TESTSERVER-STOREFRONT`：已在对应任务与 `XR-*` 备注中显式关联闭环修复 PR（`#1225`、`#1443`/`#1450`、`#1286`/`#1263`/`#1576`）。
