# FIX-M-I6-CI-B 供应链 CI 余项 · 实现规格

依据：FIX-M-I6-CI 的审查余项（任务标题）；`packages/growth-ops/src/i6-security-observability.ts` 的 `auditIncidentRunbooksAndSupplyChain`（合规审计接线核对，当前只做启发式文本匹配）。
改动涉及 `.github/workflows/` 与 `tools/accept/`（受保护路径，合并前需所有者贴 `agents:manual`）以及 `packages/growth-ops`。

## A. 扫描器镜像锁定摘要

1. A1 `.github/workflows/agents-ci.yml` 的 Semgrep 改为 `semgrep/semgrep:1.97.0@sha256:a265d09a9ca712e6624aca09056304ce4314a695b7028d65c041dd53fd44c700`。
2. A2 `.github/workflows/supply-chain.yml` 的 Trivy 改为 `aquasec/trivy:0.58.1@sha256:ab70a02200597efa04748f210f793936eb647cbcdb0ea69cc30b226d6f5a22c7`。
3. A3 摘要于 2026-12-03 从 Docker Hub registry 取得（多架构索引摘要），升级时一并更新标签与摘要。

## B. Semgrep 规则入库

1. B1 把当前用到的 `p/javascript`、`p/typescript`、`p/nodejsscan` 三个规则包下载进 `tools/accept/semgrep-rules/`（每包一个 `.yml`），附 `README.md` 写明来源 URL、下载日期与许可（Semgrep Rules License v1.0，只供内部使用，不对外分发）。
2. B2 CI 步骤改为 `--config tools/accept/semgrep-rules/`（本地目录），不再在运行时从 semgrep.dev 拉取；加 `--metrics=off`。

## C. 合规审计接线核对加固

`auditIncidentRunbooksAndSupplyChain` 的 workflow 解析与判定：

1. C1 只认“生效”的 run 步骤：同一步骤带 `continue-on-error: true`，或 `if:` 为 `false` / `${{ false }}` / `${{ 0 }}` 等恒假表达式，该步骤不算接线。
2. C2 run 文本先去掉 shell 注释（`#` 开头的行与行尾 ` # …`，引号内的 `#` 不算注释），并且不在引号字符串里的命令才算调用（`echo "pnpm accept"`、`echo 'semgrep'` 不算）。
3. C3 命令带吞错写法不算接线：`|| true`、`|| :`、`|| exit 0`、`; true` 结尾、`set +e` 在前。
4. C4 `pnpm accept` 带 `--skip` 且跳过了 `license-gate`、`secret-scan`（或 run.mjs 中对应步骤名）时，被跳过的闸门不算接线；`--only` 未包含该闸门时同样不算。
5. C5 `tools/accept/run.mjs` 中闸门步骤必须是 `required: true`；出现 `required: false` 或缺失均不算。判定以该步骤对象为单位（同一对象字面量内），不能用别的行的 `required: true` 凑数。
6. C6 static-analysis 的镜像与规则来源检查（**只记提示，不影响接线判定**；已锁定的 FIX-M-I6-CI 用例把未锁摘要、远程规则的构造判为合规，不能推翻）：Semgrep 镜像未按 `@sha256:` 锁定、`--config` 出现 `p/`、`r/`、`http(s)://` 远程配置、本地规则目录不存在或不含 `.yml`、没有 `--config` 时，各写一条到返回值新增的 `advisories: string[]`（文案含 `static-analysis`）。
7. C7 image-scan 同理：workflow 中 Trivy 镜像未按 `@sha256:` 锁定时写一条 `advisories`（文案含 `image-scan`），不影响接线判定。
8. C8 C1–C5 的每条不合规都写进 `problems`，文案指明 workflow 文件与原因；当前仓库（实现完成后）`compliant` 为 `true`，且 `advisories` 为空。

## D. 验收

- D1 现有 `packages/growth-ops/tests/fix-m-i6-ci.test.ts` 全部通过（锁定，不改）。
- D2 新锁定测试用临时仓库构造上述每种绕过，断言对应闸门不在 `ciWiredGates`、`problems` 有说明；真实仓库工作树 `compliant: true`。
- D3 CI 实际运行受 GitHub Actions 账单阻塞，未在 CI 上验证。
