# FIX-ENG-16 独立交叉评审报告

- **评审任务**：`XR-FIX-ENG-16`
- **被评审任务**：`FIX-ENG-16`（ENG-16 部署流水线与脚本安全加固）
- **评审角色**：独立交叉评审员（`gemini:swarm`）
- **评审日期**：2026-12-14
- **最终结论**：`APPROVED`

## 一、评审范围与证据文件

- `.github/workflows/deploy.yml`
- `.github/workflows/deploy-init.yml`
- `infra/deploy/deploy.sh`
- `infra/deploy/server-init.sh`
- `infra/deploy/check-deploy-run.mjs`
- `infra/deploy/README.md`
- `tools/accept/tests/fix-eng16-deploy-hardening.test.mjs`（锁定验收测试）

## 二、六维核查明细

### 1. 权限隔离与最小特权（H1 / H2）
- **通过**：`deploy.yml` 的 `deploy` job 已声明 `environment: test-server` 且保留 `github.ref == 'refs/heads/main'` 约束；`deploy-init.yml` 的 `init` job 声明独立 `environment: test-server-init`，且只允许仓库所有者在 `main` 分支输入 `init` 触发，并使用独立密钥 `secrets.DEPLOY_INIT_SSH_KEY`，彻底与日常 `DEPLOY_SSH_KEY` 分离。
- **通过**：`deploy.sh` 已移除所有 `sudo npm/pnpm/bash/sh` 提权路径，改为核对预装 `pnpm` 与 `package.json` 一致；脚本内 `sudo -n` 仅限白名单 `/usr/bin/systemctl restart waimao-stack.service` 与 `waimao-admin.service`。
- **通过**：`server-init.sh` 使用 `mktemp` 生成 sudoers 文件、经 `visudo -cf` 校验后再以 `install -o root -g root -m 0440` 写入 `/etc/sudoers.d/waimao-deploy`，规则仅放行两个服务的 `systemctl restart` 与 `journalctl`，不存在 `NOPASSWD: ALL` 或任意 shell 提权。

### 2. 健康检查与失败关闭语义（M2）
- **通过**：`deploy.sh` 对 `/api/health` 的 `503` 与所有非 `200` 响应均明确 `exit 1` 失败关闭，不再以 `::warning::` 放行；`200` 响应严格解析 JSON 并校验 `j.ok === true && j.db === 'ok'`，同时校验经 nginx 匿名访问返回 `401`。

### 3. 临时文件与原子回执安全（L2 / L3）
- **通过**：`deploy.sh` 已消除硬编码 `/tmp/waimao-health.json`，改用 `mktemp` 创建 `HEALTH_TMP` 与同目录 `COMMIT_TMP` 并配置 `trap ... EXIT` 清理；`.deployed-commit` 通过 `mv -fT` 原子替换并 `cmp -s` 读回校验。
- **通过**：`deploy.sh` 仅通过 fd 3 输出 5 行白名单回执（含明确前缀 `迁移就绪：` 与 `已部署提交：`）；`check-deploy-run.mjs` 的 `parseReceipt` / `verifyServerReceipt` 严格校验行数、顺序、唯一性与 `run.head_sha` 全等匹配，移除了泛化 `includes("迁移")` 误匹配风险。

### 4. 文档真实性与数据边界（M1 / L1）
- **通过**：`infra/deploy/README.md` 已明确声明测试环境严禁存放真实商户数据或真实生产凭据，并移除与事实不符的“保留上一次的构建产物”描述，如实说明无自动回滚。

### 5. 架构与兼容性（无越界改动）
- **通过**：所有改动均聚焦 `infra/deploy/` 与对应工作流，无引入未声明依赖，Shell 脚本满足 `bash -n` 语法检查与 `set -euo pipefail`。

### 6. 缺陷分级汇总
- **高危（High）**：0 项
- **中危（Medium）**：0 项
- **低危观察（Low，非阻塞）**：
  1. `server-init.sh` 第 141 行创建的 `SUDOERS_TMP` 仅在成功路径 `rm -f`，若 `visudo -cf` 失败触发 `set -e` 退出时不会经 `trap` 清理（内容为非敏感固定模板，风险低）。
  2. `server-init.sh` 校验了 `node` 与 `npm`，而 `deploy.sh` 强校验预装 `pnpm` 版本，初始化脚本未自动安装 `pnpm`（已在 `README.md` 首次配置第 2 步注明由管理员核对，风险低）。

## 三、结论

`FIX-ENG-16` 已完整闭环 `ENG-16-cross-review.md` 中的全部 H1、H2、M1、M2、L1、L2、L3 问题，无新增高中危缺陷，建议结项（`APPROVED`）。
