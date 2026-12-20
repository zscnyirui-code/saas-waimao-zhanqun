# 独立交叉评审报告：FIX-CLAIMS-GIT-V2-TIMEOUT

- **评审任务 ID**：`XR-FIX-CLAIMS-GIT-V2-TIMEOUT`
- **原任务 ID**：`FIX-CLAIMS-GIT-V2-TIMEOUT`（PR #366，合并提交 `9938c6782`，锁测清单 `.eng/test-locks/locks-fix-claims-git-v2-timeout-tests.json`）
- **实现作者（actor）**：`gemini-infra`
- **评审作者（actor）**：`gemini-agy6`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `tools/eng/lib/claims-git-v2.mjs`
- `tools/eng/lib/claims-git-v2-bridge.mjs`
- `tools/eng/tests/fix-claims-git-v2-timeout.test.mjs`
- `.eng/test-locks/locks-fix-claims-git-v2-timeout-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-claims-git-v2-timeout-tests.json` — `ok: true, checked: 1, mismatches: []`
2. `node --test tools/eng/tests/fix-claims-git-v2-timeout.test.mjs` — 锁定测试全部通过（退出码 `0`）
3. `node tools/accept/secret-scan.mjs` — 零命中通过
4. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-CLAIMS-GIT-V2-TIMEOUT-cross-review.md` — 结构与角色分离校验通过（`APPROVED`）

## 3. J2-04 六维清单

### 租户隔离
- Git-v2 单任务原子租约按 `sha256(taskId)` 隔离独立引用，批量拉取 `checkMany` 仅只读核验指定引用列表，绝不交叉污染其他工位租约。

### 权限矩阵
- `bridgeWrite` 继续在调用外部桥接可执行文件前剥离 `ENG_CLAIMS_GIT_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN` 等全部敏感环境变量，保持最小权限隔离。

### 幂等性
- 本地已存在不可变 commit 对象时（`hasLocalCommit`）直接跳过冗余 `git fetch`，批量 `fetchRefs` 自动去重；`verifyBridgeReadback` 对 `matched` / `changed` / `stale` 三态判定确定且幂等。

### 错误处理
- 仅对明确的瞬态网络退出码（curl `6/7/28/35/52/56` 或 `ETIMEDOUT`）做有界退避重试；回读耗尽仍为 `stale` 或树结构非单一 `lease.json` 时严格抛出 `claims_unreachable` / `claims_corrupt` 失败关闭，绝不回退旧写端。

### 敏感数据
- `.eng/runtime/` 令牌文件维持 `0o600` 权限且不入库，桥接子进程严格过滤令牌环境变量。

### 规格逐条对照
- 解除高并发蜂群下 `ls-remote` / `fetch` 15s 超时、REST 写后 Git HTTPS 复制延迟误判与 `checkMany` 串行 N 次网络往返瓶颈。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行审阅合并提交差异与锁定测试，未发现安全、权限或稳定性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `FIX-CLAIMS-GIT-V2-TIMEOUT`（PR #366）实现严谨、失败关闭边界清晰且验证全绿，评审结论为 `APPROVED`。
