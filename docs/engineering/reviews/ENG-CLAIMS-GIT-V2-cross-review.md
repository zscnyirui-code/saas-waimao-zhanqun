# 独立交叉评审报告：ENG-CLAIMS-GIT-V2

- **评审任务 ID**：`XR-ENG-CLAIMS-GIT-V2`
- **原任务 ID**：`ENG-CLAIMS-GIT-V2`（锁测清单 `.eng/test-locks/eng-claims-git-v2-tests.json`，合入提交基线 `31dda8ef`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-19`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 Git-v2 单任务原子认领测试与核心校验逻辑：
- `tools/eng/tests/claims-git-v2.test.mjs`
- `.eng/test-locks/eng-claims-git-v2-tests.json`
- `tools/eng/claims-git-v2-policy.mjs` 与 `tools/eng/cli.mjs` 对应切换门禁行为

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/eng-claims-git-v2-tests.json` → `ok: true, checked: 1, mismatches: []`
- `node --test tools/eng/tests/claims-git-v2.test.mjs` → `tests 3 / pass 3 / fail 0`（3.86s）

## 2. 六维必查项核验

### 租户隔离
本任务属于多 Agent 协作底层认领设施（`tools/eng/`），按任务 ID 的 SHA-256 哈希分片写入独立远端引用 `refs/heads/eng-claim-v2/<sha256>`，不触及业务租户数据库；测试全程在隔离临时 bare 仓库中黑盒运行，零触碰真实项目 `.git` 或网络。

### 权限矩阵
非持锁方调用 `claims release` 被严格拒绝（退出码 `4` / `claimed_elsewhere`），且原 `lease.json` 不被改写；未完成切换激活（`eng-claim-v2-active`）或仍存在旧 `eng-claims` 写入分支时统一返回 `claims_cutover_required` 拒绝双写。

### 幂等性
双并发会话同时执行 `task claim` 时仅允许单方胜出、另一方返回 `claimed_elsewhere`；当同分支本地状态转换被拒绝（`invalid_transition`）时，远端活跃租约提交哈希保持不变；续租（`claims renew`）严格推进 `expiry`，释放（`task release --to ready`）将 `expiry` 归零以允许下一方接手。

### 错误处理
`ENG_CLAIMS=off` 与 `--no-remote-claim` 在 git-v2 模式下均严格失败关闭（`claimed_elsewhere` / `claims_mode_required`）；远端不可达时返回 `claims_unreachable`（退出码 `1`），不存在静默降级或绕过远端锁的风险。

### 敏感数据
`lease.json` 严格仅包含 `['branch', 'expiry', 'owner', 'schema']` 四个匿名化键，测试正则验证不含 `agent-`、`sess-`、分支明文、访问令牌或原始任务 ID，杜绝私密元数据泄漏至 Git 远端引用。

### 规格逐条对照
逐条核对 `ENG-STATE-SPEC.md` §5.1 / §4.2 切换、并发排他、匿名租约、续租释放与禁双写五项核心不变量，3 项锁定黑盒验收测试全部通过且锁测零篡改。未发现高危、中级或低级阻塞缺陷，结论 `APPROVED`。
