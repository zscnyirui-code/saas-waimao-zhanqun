# 交叉评审报告：FU-FRZ-09-A · 验证码表与会话表上限回收、CLI 符号链接越界拦截

- 任务编号：`FU-FRZ-09-A`
- 交叉评审任务：`XR-FU-FRZ-09-A`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-xr`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fu-frz-09-a-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本修复不涉及数据库表变更；适配器验证码挑战表（`MAX_OTP_CHALLENGES` + 邮箱索引）与后台会话表（`MAX_ADMIN_SESSIONS` + 到期回收）保持按租户与会话令牌严格隔离。
- [x] **权限矩阵**：`apps/renderer` CLI 写入前通过 `lstat` 拒绝符号链接越界，防止经符号链接覆写目标目录外文件（L3）；会话表超上限淘汰最早会话并保持有效会话上限有界（L1）。
- [x] **幂等性**：到期清理与上限淘汰确定性执行，重复登出或重放旧令牌均安全返回 `null`，不会导致内存无限增长。
- [x] **错误处理**：符号链接越界明确失败关闭抛错；过期或被淘汰的验证码挑战与会话返回失败/空值，不静默放行。
- [x] **敏感数据**：日志与报错不输出明文验证码或会话令牌；全部测试使用合成测试账号与临时目录并清理，无真实商户数据（J2-08）。
- [x] **规格逐条对照**：对照 `docs/engineering/fu-frz-09-a-spec.md` 与 `docs/engineering/reviews/FRZ-09-cross-review.md` 的 L1、L3 逐条核验全部落实；锁定清单 `.eng/test-locks/locks-fu-frz-09-a-tests.json` 3/3 指纹一致，`@platform/adapters` 930/930（含 `fu-frz09a-otp.test.ts` 20/20）、`@platform/admin` 498/498（含 `fu-frz09a-sessions.test.ts` 11/11）、`@platform/renderer` 55/55（含 `fu-frz09a-symlink.test.ts` 11/11）全部通过。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现 High / Medium 级缺陷（原预审所记 3 条低级观察项：适配器会话表回收、CLI TOCTOU/硬链接、上限淘汰限速归 A1-11，均不阻塞通过）。 | 实测（`adapters` 930、`admin` 498、`renderer` 55）+ 读代码核验 | - |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-frz-09-a-tests.json` → `{"ok": true, "checked": 3, "mismatches": []}`
- 关联包与应用全量测试：
  - `pnpm --filter @platform/adapters test` → `13 passed (13)`，`930 passed (930)`（其中 `fu-frz09a-otp.test.ts` 20/20）
  - `pnpm --filter @platform/admin test` → `21 passed (21)`，`498 passed (498)`（其中 `fu-frz09a-sessions.test.ts` 11/11）
  - `pnpm --filter @platform/renderer test` → `5 passed (5)`，`55 passed (55)`（其中 `fu-frz09a-symlink.test.ts` 11/11）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-FRZ-09-A-cross-review.md`
