# 独立交叉评审报告：ENG-DEPLOY-RECEIPT

- **评审任务 ID**：`XR-ENG-DEPLOY-RECEIPT`
- **原任务 ID**：`ENG-DEPLOY-RECEIPT`
- **实现作者**：`codex`
- **评审作者**：`gemini`
- **评审日期**：`2026-12-13`
- **评审结论**：`CHANGES_REQUESTED`

## 1. 核查范围与肯定项

已逐行核查 `infra/deploy/deploy.sh`、`.github/workflows/deploy.yml`、`infra/deploy/check-deploy-run.mjs` 及对应的三份既有锁定测试。

- **失败关闭与防截断**：跳过部署、空日志或截断回执均严格失败关闭，不放行假绿。
- **原子提交标记**：`.deployed-commit` 通过临时文件原子替换写入，避免半写残留。
- **锁定测试完整性**：既有三份锁定测试文件零篡改，SHA-256 与锁清单一致。

## 2. 六维必查项核验

### 租户隔离
本任务涉及测试服部署脚本与部署回执校验，不读写业务租户数据，无跨租户隔离破坏风险；但需注意迁移核对不完整（M1）可能导致测试服数据库结构与目标提交脱节，间接影响租户策略生效。

### 权限矩阵
部署流程与回执校验均在受保护路径（`infra/deploy/`、`.github/workflows/deploy.yml`）内运行，未扩大 sudoers 或部署权限边界；后续修复任务 `FIX-ENG-DEPLOY-RECEIPT` 须遵循受保护路径人工审批流。

### 幂等性
`.deployed-commit` 采用临时文件原子替换写入，具备重放安全性；但低级缺陷 L2 指出服务重启窗口内 `3100/api/health` 首次 503 早退且 `4000/health` 可能读取旧进程快照，需增加宽限轮询与新进程启动标识校验。

### 错误处理
跳过部署、空日志与截断回执均严格失败关闭；低级缺陷 L1 指出 `parseReceipt` 与 `verifyServerReceipt` 两层健康 JSON 解析口径不完全统一，L3 指出作业日志首行 UTF-8 BOM（`\uFEFF`）未剥离，可能导致锚点匹配误判。

### 敏感数据
部署脚本与回执校验仅输出提交哈希、迁移计数与健康状态摘要，未打印密钥、连接串或真实商户信息。

### 规格逐条对照
逐条核对部署回执规格后，发现 **1 项中级缺陷（M1）** 与 **3 项低级缺陷（L1–L3）**：

#### 中级缺陷（阻断合入 / 已登记修复分片）

- **M1：迁移回执仅做文件名正则校验，未绑定目标提交 `TARGET_SHA` 实际迁移集合**
  - **位置**：`infra/deploy/deploy.sh`、`.github/workflows/deploy.yml`、`infra/deploy/check-deploy-run.mjs`
  - **问题**：当前部署主链路与回执校验仅校验 `migration_latest` 的文件名语法格式，未与目标提交 `TARGET_SHA` 下 `packages/db/migrations` 目录的实际最大迁移文件名与总文件数比对；前期补充的离线预检脚本（#358）尚未接入部署与回执校验主链路，导致旧迁移版本、同号异名文件或超界应用计数无法在部署回执阶段被拦截。
  - **修复要求**：已通过 `.eng/inbox/XR-ENG-DEPLOY-RECEIPT.json` 登记受保护路径修复任务 `FIX-ENG-DEPLOY-RECEIPT`，要求在部署与回执校验主链路中核对 `TARGET_SHA` 的真实迁移清单并先行补写独立锁定测试。

#### 低级缺陷（随 `FIX-ENG-DEPLOY-RECEIPT` 一并收敛）

- **L1：两层健康 JSON 解析口径不一致**
  - `parseReceipt` 与 `verifyServerReceipt` 对健康检查 JSON 字段的严格度不完全统一，需对齐为同一严格判据。
- **L2：重启后健康检查存在 503 早退与旧快照竞态**
  - `3100/api/health` 首次返回 503 时过早退出轮询，`4000/health` 在进程切换窗口可能读到旧快照，需在重启后增加宽限轮询并绑定新进程启动标识。
- **L3：作业日志首行 UTF-8 BOM 未剥离**
  - 当作业日志首行带 UTF-8 BOM（`\uFEFF`）时，回执锚点匹配可能误判，需在解析前剥离首行 BOM。

## 3. 后续动作

- 本 PR 作为 `XR-*` 独立交叉评审草稿提交人工复核（按 `claims-git-v2-policy.mjs` 规则需仓库所有者确认独立评审身份）。
- 已在 `.eng/inbox/XR-ENG-DEPLOY-RECEIPT.json` 登记 `FIX-ENG-DEPLOY-RECEIPT`（P0 / J4 / `kind: fix`），待主线归并后按受保护路径规范推进修复。
