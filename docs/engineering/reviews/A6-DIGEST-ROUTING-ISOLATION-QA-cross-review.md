# 交叉评审报告：XR-A6-DIGEST-ROUTING-ISOLATION-QA · 同成员双租户静默退订与推送降级汇总隔离验收

- 评审任务：`XR-A6-DIGEST-ROUTING-ISOLATION-QA`
- 任务编号：`A6-DIGEST-ROUTING-ISOLATION-QA`（Wave 4 Track-6 P1 QA，PR #881，合并提交 `9538dbb8`，实现分支 `agent/dot1-a6-digest-routing-isolation-qa`）
- 实现作者（actor）：`codex-dot1`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-a6-digest-routing-isolation-qa`）执行，逐行核查 PR #881（`9538dbb8`）新增的锁定验收用例并在本地实测回归：

1. `packages/crm-inquiries/tests/a6-digest-routing-isolation-qa.test.ts`（`+84` 行）：同成员双租户（`alpha` 尼泊尔时区 `Asia/Kathmandu` 与 `beta` `UTC`）静默窗口、退订与 `WEB_PUSH` 失败降级 `EMAIL` 的单次汇总投递验收测试；
2. `.eng/test-locks/A6-DIGEST-ROUTING-ISOLATION-QA-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：验证同一成员账号（`shared-member`）在 `alpha` 与 `beta` 两个租户下的通知偏好、时区静默窗口、合并批次与站内收件箱（`listInAppInbox`）完全独立，互不干扰。
- [x] **权限矩阵**：验证同租户其他成员（`peer`）调用 `flush('alpha', 'peer')` / `flush('beta', 'peer')` 无法消费目标成员的通知队列，且 `listInAppInbox('alpha', 'peer')` 为空。
- [x] **幂等性**：通过 `Promise.all([flush('beta'), flush('beta')])` 并发冲刷验证恰好只合并投递 1 次（`{ flushedBatches: 1, mergedCount: 3 }` 与空结果各一），`alpha` 在静默结束时刻冲刷后再次冲刷返回空，绝不重复发送。
- [x] **错误处理**：模拟 `WEB_PUSH` 投递失败时准确降级为同 `eventId` 的 `EMAIL` 投递；通过 `mailSpy.mockRejectedValue` 与 `unused` 桩函数确保未预期外部调用立即失败关闭。
- [x] **敏感数据**：全程使用 `.example.test` 合成邮箱与无害测试标识符，零真实凭据或 PII，密钥扫描 0 命中。
- [x] **规格逐条对照**：精准覆盖 `A6-04/06/07` 跨时区静默窗口（含 15 分钟偏移时区 `Asia/Kathmandu`）、退订仅留站内信与推送失败降级；锁单指纹、Vitest 用例与 `@platform/crm-inquiries` 类型检查全绿。

## 三、发现清单

未发现任何高危（High）、中危（Medium）或低危缺陷。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | — | 断言覆盖完整、时区边界精确（`16:59:59Z`/`17:00:00Z`/`01:29:59Z`/`01:30:00Z`），并发幂等与隔离验证扎实，无缺陷。 | 读代码与本地实测 | — |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/A6-DIGEST-ROUTING-ISOLATION-QA-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/crm-inquiries exec vitest run tests/a6-digest-routing-isolation-qa.test.ts` → `1 passed (1)`，`1 passed (1)`
- 类型检查：`pnpm --filter @platform/crm-inquiries typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/A6-DIGEST-ROUTING-ISOLATION-QA-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
