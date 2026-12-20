# 独立交叉评审报告：FIX-GITHUB-API-RATELIMIT

- **评审任务 ID**：`XR-FIX-GITHUB-API-RATELIMIT`
- **原任务 ID**：`FIX-GITHUB-API-RATELIMIT`（PR #422，合并提交 `ea36c4e4e`，锁测清单 `.eng/test-locks/locks-fix-github-api-ratelimit-tests.json`）
- **实现作者（actor）**：`gemini-infra`
- **评审作者（actor）**：`gemini-agy6`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `tools/eng/github/claims-git-v2-policy.mjs`
- `tools/eng/github/cli.mjs`
- `tools/eng/github/automerge.mjs`
- `tools/eng/github/healer.mjs`
- `.github/workflows/agents-automerge.yml`
- `.github/workflows/agents-pr-healer.yml`
- `tools/eng/tests/fix-github-api-ratelimit.test.mjs`
- `.eng/test-locks/locks-fix-github-api-ratelimit-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-github-api-ratelimit-tests.json` — `ok: true, checked: 1, mismatches: []`
2. `node --test tools/eng/tests/fix-github-api-ratelimit.test.mjs` — 锁定测试全部通过（退出码 `0`）
3. `node tools/accept/secret-scan.mjs` — 零命中通过
4. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-GITHUB-API-RATELIMIT-cross-review.md` — 结构与角色分离校验通过（`APPROVED`）

## 3. J2-04 六维清单

### 租户隔离
- `isListCandidateForAutomerge` 与 `runGitSafe` 严格锁定同仓 `base.repo.full_name === head.repo.full_name` 及白名单引用正则 `allowedGitRefEndpoint`，杜绝跨仓或任意路径注入。

### 权限矩阵
- Git 协议只读兜底强制携带 `-c core.hooksPath=/dev/null -c core.fsmonitor=false` 并严格校验 `100644 blob <sha> lease.json` 单文件常规 blob，不削弱任何写权限或租约签名核验。

### 幂等性
- 引入 `check_suite`、权限与检查运行内存缓存，并在列表阶段提前短路草稿、暂停与冲突 PR，单次巡检 REST 调用量呈数量级下降且判定结果完全一致。

### 错误处理
- 区分 REST `404`（引用确不存在）与 `403/429/5xx`（配额耗尽或网关异常）：后者不再被静默吞没伪装成“未领取”，而是安全切换至 Git 协议精确兜底读取，仍不可验证时显式报错失败关闭。

### 敏感数据
- 零硬编码令牌，Git 兜底仅读公开/同仓受控 `eng-claim-v2/*` 哈希租约引用。

### 规格逐条对照
- 彻底根治多工位高频并发下 GitHub REST API 速率耗尽引发的假阴性策略拒单与重复巡检风暴。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行审阅合并提交差异与锁定测试，未发现安全、权限或稳定性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `FIX-GITHUB-API-RATELIMIT`（PR #422）实现严谨、失败关闭边界清晰且验证全绿，评审结论为 `APPROVED`。
