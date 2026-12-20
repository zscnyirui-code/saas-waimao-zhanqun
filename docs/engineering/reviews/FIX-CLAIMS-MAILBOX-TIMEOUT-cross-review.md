# 独立交叉评审报告：FIX-CLAIMS-MAILBOX-TIMEOUT

- **评审任务 ID**：`XR-FIX-CLAIMS-MAILBOX-TIMEOUT`
- **原任务 ID**：`FIX-CLAIMS-MAILBOX-TIMEOUT`（PR #377，合并提交 `ef2ca008e`，锁测清单 `.eng/test-locks/locks-fix-claims-mailbox-timeout-tests.json`）
- **实现作者（actor）**：`gemini-infra`
- **评审作者（actor）**：`gemini-agy6`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `tools/eng/github/claims-connector-mailbox.mjs`
- `tools/eng/lib/claims-git-v2-bridge.mjs`
- `tools/eng/tests/fix-claims-mailbox-timeout.test.mjs`
- `.eng/test-locks/locks-fix-claims-mailbox-timeout-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-claims-mailbox-timeout-tests.json` — `ok: true, checked: 1, mismatches: []`
2. `node --test tools/eng/tests/fix-claims-mailbox-timeout.test.mjs` — 锁定测试全部通过（退出码 `0`）
3. `node tools/accept/secret-scan.mjs` — 零命中通过
4. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-CLAIMS-MAILBOX-TIMEOUT-cross-review.md` — 结构与角色分离校验通过（`APPROVED`）

## 3. J2-04 六维清单

### 租户隔离
- 每次请求使用 `randomUUID()` 独立文件名并在私有目录内交换 JSON，不同并发工位请求严格隔离。

### 权限矩阵
- `lstatSync` 强制校验 mailbox 目录归属当前 `process.getuid()` 且权限掩码 `(stat.mode & 0o077) === 0`（仅属主可读写），临时请求文件以 `0o600` + `wx` 原子创建后 `renameSync`，防止符号链接与越权注入。

### 幂等性
- `resolveMailboxTimeoutMs` 纯函数将超时收敛在 `[50, 300_000]` ms 安全区间（默认 `115_000` ms），并在 `finally` 块幂等清理残留请求/响应临时文件。

### 错误处理
- 输入或响应超过 `4096` 字节、非普通文件、超时未收到响应或桥接子进程超时（对齐提升至 `120_000` ms）时，一律立即抛错拒绝（fail-closed）。

### 敏感数据
- 交换负载仅含哈希化后的 `owner` / `branch` 摘要与过期时间戳，不含任何明文密钥或 Token。

### 规格逐条对照
- 对齐托管连接器轮询周期与 `bridgeWrite` 超时窗口，消除云端连接器工位领取租约时的 42s/45s 边界超时失败。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行审阅合并提交差异与锁定测试，未发现安全、权限或稳定性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `FIX-CLAIMS-MAILBOX-TIMEOUT`（PR #377）实现严谨、失败关闭边界清晰且验证全绿，评审结论为 `APPROVED`。
