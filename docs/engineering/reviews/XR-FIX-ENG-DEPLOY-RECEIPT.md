# 独立交叉评审报告：FIX-ENG-DEPLOY-RECEIPT

- **评审任务 ID**：`XR-FIX-ENG-DEPLOY-RECEIPT`
- **原任务 ID**：`FIX-ENG-DEPLOY-RECEIPT`（PR `#1692`，合并提交 `a04fd5f9cdf117347fdd9374c8807a7bd3778be7` / 功能提交 `55d9c23746214bce63a292f1a2538ba5459ad3c6`，锁测清单 `.eng/test-locks/locks-fix-eng-deploy-receipt-tests.json`）
- **实现作者**：`gemini`
- **评审作者**：`gemini:wave5-lane1`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PR `#1692` 中 `FIX-ENG-DEPLOY-RECEIPT` 的全部改动文件：
- `infra/deploy/deploy.sh`
- `infra/deploy/check-deploy-run.mjs`
- `.github/workflows/deploy.yml`
- `tools/accept/tests/fix-eng-deploy-receipt.test.mjs`
- `.eng/test-locks/locks-fix-eng-deploy-receipt-tests.json`

本地实跑证据：
- `sha256sum tools/accept/tests/fix-eng-deploy-receipt.test.mjs` → `37c7ed736787ee571115923d1c178f73d41dc3d2b1dd28844033240653a2bbca`，与 `.eng/test-locks/locks-fix-eng-deploy-receipt-tests.json` 记录完全一致（零篡改）。
- `node --test tools/accept/tests/fix-eng-deploy-receipt.test.mjs tools/accept/tests/eng-deploy-receipt.test.mjs tools/accept/tests/fix-eng16-deploy-hardening.test.mjs tools/eng/tests/p0-ledger-reconcile.test.mjs` → `tests 53, pass 53, fail 0`（3893.10ms）。

## 2. 六维必查项核验

### 租户隔离
改动均位于部署脚本、回执校验器与 GitHub Actions 部署工作流层，不涉及租户业务数据读写、租户上下文切换或跨租户缓存共享；`deploy.yml` 仅对 `refs/heads/main` 生效且读取目标提交自身的 `packages/db/migrations` 目录作为期望迁移集合。

### 权限矩阵
`deploy.sh` 维持最小 `sudo` 白名单（仅 `sudo -n /usr/bin/systemctl restart waimao-stack.service`），未引入 `sudo npm/pnpm/bash/sh`；`check-deploy-run.mjs` 为只读验收脚本，未新增任何远端写权限或令牌暴露面；`nginx` 匿名访问仍强校验返回 `401`。

### 幂等性
- `readExpectedMigrationsFromDir` 与 `deploy.sh` 的迁移目录扫描均为确定性只读计算，按字典序取最大文件名并校验 4 位编号唯一性；重复执行结果一致。
- `deploy.sh` 在重启 `waimao-stack.service` 前先采集 `pre_stack` 快照，并在首轮轮询跳过与 `pre_stack` 字节相同的旧 `4000/health` 响应，避免误采重启前的旧迁移快照；当无待应用迁移（`没有待应用的迁移`）或应用计数 `<= expectedTotal` 且最新版本等于 `expectedLatest` 时均正确放行。
- `parseReceipt` / `verifyServerReceipt` 对同一回执重复校验具备完全确定性与无副作用特性。

### 错误处理
- **M1（迁移集合强校验）**：空迁移目录、非法迁移文件名（非 `/^\d{4}_[a-z0-9_]+\.sql$/`）、同 4 位编号异名冲突、回执迁移版本落后于目标提交 `expected.latest`、或应用计数 `appliedCount > expected.count` 均严格抛出 `ReceiptError` / 非零退出（失败关闭）。
- **L1（严格普通对象判据）**：`isValidAdminHealthJson` 与 `deploy.sh` 的 `/api/health` 校验均要求 `j !== null && typeof j === 'object' && !Array.isArray(j) && Object.getPrototypeOf(j) === Object.prototype && j.ok === true && j.db === 'ok'`，拒绝数组、基础类型、原型污染对象及非布尔 `true`。
- **L2（重启瞬时 503 容忍）**：`deploy.sh` 轮询 `/api/health` 仅在 HTTP `200` 时跳出，容忍服务重启窗口的瞬时 `503`；若 45 轮后仍为持续 `503` 或非 `200`，仍严格失败关闭且不发布候选部署标记。
- **L3（UTF-8 BOM 剥离）**：`verifyServerReceipt` 与 `checkReceipt` 均通过 `stripBom` 剥离首行 UTF-8 BOM（`\uFEFF`），避免因终端/日志编码头导致合法回执误判，同时不放宽任何字段匹配规则。
- `check-deploy-run.mjs` 捕获非 `ReceiptError` 异常时统一输出脱敏文案，不透传原始 API/日志内部诊断。

### 敏感数据
`verifyServerReceipt` 仅回显白名单五字段（迁移状态、HTTP 200、健康 JSON、nginx 401、已部署 40 位 SHA），不透传环境变量、凭据、服务器日志或商户数据；临时健康响应继续使用 `mktemp` + `trap` 清理。

### 规格逐条对照
- `M1`：`.github/workflows/deploy.yml`、`infra/deploy/deploy.sh`、`infra/deploy/check-deploy-run.mjs`（含 `--migrations-dir` CLI 参数）均已强制绑定真实 `packages/db/migrations` 迁移集合。
- `L1`：前后端健康 JSON 校验统一收紧为严格普通对象判据。
- `L2`：跳过重启前旧 `4000/health` 快照并容忍瞬时 `503`，持续故障严格失败关闭。
- `L3`：正确剥离首行 UTF-8 BOM。
- 53/53 关联自动化测试全绿，锁单 SHA-256 校验通过，未发现阻塞缺陷。

结论：`APPROVED`。
