# 独立交叉评审报告：ENG-CLAIMS-GIT-CONNECTOR

- **评审任务 ID**：`XR-ENG-CLAIMS-GIT-CONNECTOR`
- **原任务 ID**：`ENG-CLAIMS-GIT-CONNECTOR`（锁测清单 `.eng/test-locks/eng-claims-git-connector-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 Git-v2 连接器写入器、桥接配置与锁定验收测试：
- `tools/eng/tests/claims-git-v2-connector.test.mjs`
- `tools/eng/github/claims-git-v2-connector.mjs`、`tools/eng/lib/claims-git-v2-bridge.mjs`
- `.eng/test-locks/eng-claims-git-connector-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/eng-claims-git-connector-tests.json` → `ok: true, checked: 1, mismatches: []`
- `node --test tools/eng/tests/claims-git-v2-connector.test.mjs` → `tests 3 / pass 3 / fail 0`（57.6ms）

## 2. 六维必查项核验

### 租户隔离
连接器写入器仅针对仓库白名单 `repository` 与 `refs/heads/eng-claim-v2/<sha256>` 路径操作，拒绝跨仓库写入（`elsewhere/repo`）与非法主干引用（`refs/heads/main`），不触及业务租户数据。

### 权限矩阵
`update_ref` 强制 `force: false` 且校验 `parent_sha === expected_sha` 快进链；检测到旧 `refs/heads/eng-claims` 引用存在时立即拒绝写入且零写操作执行；桥接配置严格校验 `github.com` 域名，拒绝伪造子域（`github.com.example.org`）。

### 幂等性
并发首次建分支仅允许单方返回 `written`、另一方返回 `changed`；响应丢失（`response lost`）场景能基于远端提交状态安全恢复为 `written`；基于过时父提交的后续更新准确返回 `changed` 而不覆盖新锁。

### 错误处理
桥接子进程不可达或异常退出时统一抛出 `claims_unreachable` 失败关闭，杜绝静默降级或丢失并发互斥保障。

### 敏感数据
写入树严格仅含单一文件 `lease.json`（无 `base_tree_sha`），Blob 仅包含匿名四键 `['branch', 'expiry', 'owner', 'schema']`；桥接启动子进程时剥离 `GH_TOKEN` 与 `ENG_CLAIMS_GIT_TOKEN`，防止凭据泄漏给外部桥接程序。

### 规格逐条对照
3 项锁定测试完整覆盖并发原子建锁、快进更新与响应丢失恢复、防旧引用双写及桥接密钥隔离，全部通过且锁测零篡改。未发现阻塞缺陷，结论 `APPROVED`。
