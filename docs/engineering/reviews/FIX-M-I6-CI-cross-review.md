# 交叉评审报告：FIX-M-I6-CI · 供应链扫描进 CI 与信封加密 GCM 16 字节标签固定

- 任务编号：`FIX-M-I6-CI`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`

评审范围：PR #34（合并提交 `556715f`）中涉及 `FIX-M-I6-CI` 的代码、工作流与测试，涵盖 `.github/workflows/supply-chain.yml`、`.github/workflows/agents-ci.yml`、`packages/growth-ops/src/i6-security-observability.ts` 及 `.eng/test-locks/locks-fix-m-i6-ci-tests.json`、`.eng/test-locks/locks-fix-m-i6-ci-gcm-tests.json`。

## 必查六维清单（J2-04）

- [x] **租户隔离**：`createEnvelopeCryptoVault`（`packages/growth-ops/src/i6-security-observability.ts`）在 DEK 包裹层与字段密文层均绑定 `tenant:${tid}|field:${fld}` AAD；跨租户解密或轮换重包均在 `unwrapDekOrThrow` 阶段以 `403 forbidden` 拒绝（`packages/growth-ops/tests/fix-m-i6-ci-gcm.test.ts:109-113`）。
- [x] **权限矩阵**：`.github/workflows/supply-chain.yml:21-22,29-31` 与 `.github/workflows/agents-ci.yml:9-10,21-23` 均显式限制 `permissions: contents: read` 并设置 `persist-credentials: false`；Semgrep 容器以 `--user "$(id -u):$(id -g)"` 非特权用户与 `:ro` 只读卷挂载运行，不接触任何仓库密钥。
- [x] **幂等性**：`auditIncidentRunbooksAndSupplyChain` 与 `decryptField` 为无状态确定性调用；`addMasterKeyAndActivate` 对当前激活版本同材料重复调用保持常量时间幂等；Trivy 扫描在单作业内顺序复用本地缓存卷，无跨作业竞态。
- [x] **错误处理**：`agents-ci.yml:38` 执行 `pnpm accept --with-audit`，高危/严重依赖漏洞（退出码 `5`）与离线未验证（退出码 `3`，标 `unverified`）均阻断 CI；`supply-chain.yml:34-45` 开启 `set -euo pipefail`，镜像列表为空、未锁 `@sha256:` 或 Trivy 非零退出均失败关闭；信封解密对非 16 字节认证标签立即抛错并统一映射为 `AppError('forbidden')`。
- [x] **敏感数据**：`createEnvelopeCryptoVault` 显式固定 `GCM_TAG_BYTES = 16`（`{ authTagLength: 16 }`）并在解密前校验 `wrapTag` / `dataTag` 字节长度等于 16，彻底阻断 OpenSSL GCM 截短认证标签伪造风险；解密异常不回显密文或密钥材料；测试无真实商户数据与明文凭据（J2-08）。
- [x] **规格逐条对照**：对照 `docs/spec/modules/I6-可观测性-备份与安全工程.md`（I6-05、I6-07、I6-11）核验达标；两轮锁定测试提交（`ef34b39→6c65d6a`、`c91c460→5232704`）顺序清晰，测试锁 SHA-256 指纹核验全部 `ok: true`；扫描器镜像 `@sha256` 锁定、Semgrep 规则 vendor、接线核对反绕过及上游自托管镜像 CVE 升级已分别如实立项至 `FIX-M-I6-CI-B` 与 `FIX-IMG-CVE`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `.github/workflows/supply-chain.yml:8-16`、`packages/growth-ops/src/i6-security-observability.ts` | `supply-chain.yml` 配置了 `pull_request.paths` 过滤（不便设为全仓统一 Required Check，否则未改 `infra/selfhosted/**` 的 PR 会一直处于 Waiting），且 `push.paths` 漏列 `supply-chain.yml` 自身；同时 `auditIncidentRunbooksAndSupplyChain` 未校验工作流 `on:` 触发事件。 | 读代码推断 | 建议并入 `FIX-M-I6-CI-B` 改为无路径过滤触发 + 脚本内未变更快速跳过，并补 `on:` 触发器检查 |
| 低 | `packages/growth-ops/src/i6-security-observability.ts`（`createEnvelopeCryptoVault`） | 信封加密纵深边界：已锁死 16 字节 `authTag`，但解密与 `rewrapCiphertext` 尚未前置校验 `wrapIvBase64`/`dataIvBase64` 解码长度必须为 12 字节，且 `buildEnvelopeAad` 拼接 `tenant:${tid}|field:${fld}` 未禁 `|` 分隔符或加长度前缀。 | 读代码推断 | 建议后续补齐 `iv.length === 12` 校验与长度前缀 AAD 编码 |
| 低 | `.github/workflows/supply-chain.yml:35` | 提取 `docker-compose.selfhosted.yml` 中 `image:` 字段时 `awk '{print $2}'` 未像 `i6-security-observability.ts` 那样剥离可选的 YAML 首尾引号。 | 读代码推断 | 建议并入 `FIX-M-I6-CI-B` 同步剥离引号 |
| 低 | `.github/workflows/agents-ci.yml:47-48` | 为规避 `tools/dev/stack.mjs` 误报在全仓范围 `--exclude-rule` 排除了 `eval_nodejs` 规则（仍有 Biome `noGlobalEval` 与 `p/javascript` 兜底，但粒度偏宽）。 | 读代码推断 | 建议并入 `FIX-M-I6-CI-B` vendor 规则时改为行级注释抑制 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-ci-tests.json` 与 `locks-fix-m-i6-ci-gcm-tests.json`（均 `ok: true`）
- 工作流与专项测试实测：`node tools/accept/run.mjs --only test:growth-ops,check:workflows`（全绿通过）
- 统一验收门禁：`pnpm accept`
