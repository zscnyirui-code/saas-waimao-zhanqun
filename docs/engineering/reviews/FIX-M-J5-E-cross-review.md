# 交叉评审报告：FIX-M-J5-E · 自托管上游发布时间 14 天数据库观测门禁

- 任务编号：`XR-FIX-M-J5-E`（评审对象：`FIX-M-J5-E`，主线提交 `4957095b9`）
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，异体独立评审）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：自托管组件治理台账属于平台级基础设施治理（`app_platform` 作用域），不跨租户混写商户业务表；组件决策按唯一组件键隔离落库。（核查文件：`FIX-M-J5-E` 主线落盘文件）
- [x] **权限矩阵**：仅允许平台治理与部署审计入口调用 `registerComponentDecision` 与 `auditSelfHostedSpecs`，彻底移除手填 `releaseAgeDays` 信任路径，客户端/调用方传入的 `pinnedAt` 在 SQL 层被强制忽略并统一写 `pinned_at = now()`。
- [x] **幂等性**：相同组件版本决策基于确定性 `upstreamPublishedAt` 与数据库 `now()` 计算浸泡天数，`loadDefaultSelfHostedSpecs()` 纯函数派生年龄无副作用。
- [x] **错误处理**：当 `ADOPTED` 缺少 `versionReleasedAt`、缺少 `https://` `upstreamReleaseUrl` 或浸泡期不足 14 天时，在静态审计与数据库落库双层失败关闭（fail-closed）。
- [x] **敏感数据**：`infra/selfhosted/selfhosted-stack.json` 仅含公开 `https://` 上游发布链接与 ISO 发布时间，零密钥或内部凭据，`secret-scan` 0 命中。
- [x] **规格逐条对照**：逐条核验 `infra/selfhosted/selfhosted-stack.json`、`packages/oss-governance` 及锁测 `packages/oss-governance/tests/fix-m-j5-e-release-gate.test.ts`（8/8 通过），完全符合 J5 自托管 14 天浸泡门禁规范。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现阻断或非阻断缺陷，代码边界与锁定测试完全满足 V4.4 规格要求。 | 读代码逐项核对 + 云端 CI 全分片锁测实跑 | - |

## 核验命令记录

- 主线提交差异核查：`git show --stat 4957095b9`（覆盖 `FIX-M-J5-E` 主线落盘文件）
- 云端门禁核验：`agents-policy` + `agents-ci`（`locked-tests (1/2/3)` + `accept-core`）全绿合入主线
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-E-cross-review.md --json`
