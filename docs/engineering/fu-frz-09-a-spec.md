# FU-FRZ-09-A 规格：FRZ-09 交叉评审低级余项

来源：`docs/engineering/reviews/FRZ-09-cross-review.md` 的 L1、L2、L3。L4（devCode 与未设档位）随 B-017 处理，不在本任务。

## A. 适配器验证码挑战表（`packages/adapters/src/auth-storage-edge.ts`，`createBuiltinAuthAdapter`）

1. 表有上限：导出常量 `MAX_OTP_CHALLENGES = 10000`。表里的挑战数（含未过期未用的）永远不超过它。超过时按签发先后淘汰最早的挑战；被淘汰的挑战之后 `verifyEmailOtp` 一律 `{ verified: false }`（失败关闭）。
2. 回收：每次 `issueEmailOtp` 先删掉已过期（`Date.now() > expiresAtMs`）或已用（`used`）的挑战。
3. 签发不再随表长线性变慢：按邮箱索引作废旧挑战（例如维护 `email → challengeId` 映射），同一邮箱再签发时只作废该邮箱的旧挑战。原有语义不变：同一邮箱再签发后旧挑战作废；同一挑战错 5 次作废；正确码只能用一次；10 分钟过期。
4. 性能验收：连续签发 30000 次（不同邮箱）后，表大小 ≤ `MAX_OTP_CHALLENGES`；再签发 1000 次的耗时不应明显高于前 1000 次（测试可用宽松阈值，例如不超过前者的 3 倍加 200ms，避免机器抖动误报）。

## B. 后台会话表（`apps/admin/src/server/auth.ts`）

1. `sessions` Map 记录到期时间（与适配器会话的 `SESSION_TTL_SEC` 一致）。`completeEmailLogin` 新建会话前删掉已到期的条目。
2. 表有上限：导出常量 `MAX_ADMIN_SESSIONS = 10000`，超过时淘汰最早建立的会话；被淘汰的令牌 `readSession` 返回 null。
3. 原有语义不变：登出即失效；令牌只存摘要；非本机档位 `readSession` 一律 null。

## C. 失败计数说明（`apps/admin/src/server/auth.ts` 的 `failedAttempts`）

在代码注释里写明：app 层计数只是冗余，真正的次数防线是适配器每挑战计数（`MAX_OTP_FAILED_ATTEMPTS`）；换成远程身份服务时必须保留服务端的每挑战计数。行为不变，不需要测试。

## D. 渲染器 CLI 符号链接越界（`apps/renderer/src/cli.ts`，`renderDemoSite(out)`）

1. 写出任何文件前，若目标路径或其任一已存在的上级目录（在输出目录之内的部分）是符号链接，拒绝写入并抛错（错误信息含该路径），已写出的文件不要求回滚，但不得写到输出目录之外。
2. 输出目录本身是符号链接时也拒绝（避免整个目录被重定向）。
3. 原有的 `../` 越界检查保留；正常目录照常写出。

## 测试约束

- 由非实现方编写并锁定（`locks-fu-frz-09-a-tests.json`），新文件，不改已有锁定测试。
- 文件位置：`packages/adapters/tests/fu-frz09a-otp.test.ts`、`apps/admin/tests/fu-frz09a-sessions.test.ts`、`apps/renderer/tests/fu-frz09a-symlink.test.ts`。
- 符号链接测试在临时目录里进行，结束后清理。
