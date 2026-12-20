# 独立交叉评审报告：ENG-CLAIMS-GIT-V2-POLICY

- **评审任务 ID**：`XR-ENG-CLAIMS-GIT-V2-POLICY`
- **原任务 ID**：`ENG-CLAIMS-GIT-V2-POLICY`（锁测清单 `.eng/test-locks/eng-claims-git-v2-policy-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 Git-v2 策略读取器与锁定验收测试：
- `tools/eng/tests/claims-git-v2-policy.test.mjs`
- `tools/eng/github/claims-git-v2-policy.mjs`
- `.eng/test-locks/eng-claims-git-v2-policy-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/eng-claims-git-v2-policy-tests.json` → `ok: true, checked: 1, mismatches: []`
- `node --test tools/eng/tests/claims-git-v2-policy.test.mjs` → `tests 2 / pass 2 / fail 0`（66.5ms）

## 2. 六维必查项核验

### 租户隔离
本任务属于工程协作策略校验模块（`tools/eng/github/`），按单任务 SHA-256 精确读取 `refs/heads/eng-claim-v2/<sha256>` 与对应 `commit` 快照下的 `lease.json`，不触及业务租户数据，无跨租户隔离风险。

### 权限矩阵
策略门禁严格按 `eng-claim-branch-v2:<branch>` 哈希比对当前 PR 分支归属，拒绝其他分支持锁或已过期租约；当 `XR-*` 独立交叉评审任务无法验证持锁归属时，显式写入 `problems` 阻断自动合入。

### 幂等性
`readGitClaimPolicy` 为纯只读查询函数，仅按固定顺序访问激活标记、旧引用、目标任务引用及确认提交上的 `lease.json`，重复调用输出完全一致且无副作用。

### 错误处理
未激活切换标记时明确回退为 `mode: 'legacy'`；检测到旧写入分支与新分支并存（冲突双写）或远端 API 异常（`synthetic outage`）时均严格失败关闭（`claims: null`），不放行未验证认领。

### 敏感数据
`lease.json` 仅校验 `schema`、`owner`（SHA-256）、`branch`（SHA-256）与 `expiry`，不读取或暴露明文令牌、会话标识或仓库密钥。

### 规格逐条对照
锁定测试完整覆盖精确读取确认提交、分支哈希匹配、过期/他分支拒绝、不可验证 `XR-*` 阻断与双写/故障失败关闭五项核心规则，2 项测试全部通过且锁测零篡改。未发现阻塞缺陷，结论 `APPROVED`。
