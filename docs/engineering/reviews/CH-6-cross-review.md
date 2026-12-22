# 交叉评审报告：CH-6 · 主链路 6（社媒授权至沙箱发帖与暂停拦截）端到端验收

- 任务编号：`XR-CH-6`（评审对象：`CH-6`，提交 `98eb80bf6`）
- 实现作者（actor）：`gemini`（来源 `.eng/inbox/CH-6.json`）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：验收套件 `packages/orchestration/tests/ch6-h7-f2-f3-acceptance.test.ts`（第 18-91 行 `setupTenant`/`addMemberContext`）独立开通测试租户与角色上下文，覆盖跨租户隔离核验。
- [x] **权限矩阵**：覆盖常设授权签署、F1 社媒连接、F2 事实绑定周计划、F3 七道闸门校验及撤销授权/一键暂停后的立即拦截，严格遵循角色授权边界与 `createAutopilotGuard`。
- [x] **幂等性**：注册（`reg-${slug}-${userId}`）、充值（`topup-${slug}`）、KYB 提交（`kyb-${slug}`）与沙箱发帖全流程使用显式幂等键；重复或暂停态触发均按预期拦截。
- [x] **错误处理**：在未过闸门、撤销授权或一键暂停状态下fail-closed 拦截，不放行未授权外发。
- [x] **敏感数据**：全部测试采用虚构合成数据（`203.0.113.10` 文档 IP、虚构注册号 `REG-${slug}`、占位密钥路径 `enc/kyb/${slug}.pdf`），无真实商户数据或明文凭据。
- [x] **规格逐条对照**：完整覆盖 CH-6 主链路闭环（签授权→连接社媒→事实绑定周计划→七道闸门→沙箱发帖回执→一键暂停拦截）。锁测 `.eng/test-locks/CH6-H7-F2-F3-ACCEPTANCE-tests.json` SHA-256 核验 `ok: true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高/中/低级别缺陷；沙箱端到端验收闭环完整且零真实外部调用。 | 读代码 + `vitest` 实跑 | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/CH6-H7-F2-F3-ACCEPTANCE-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测：`./node_modules/.bin/vitest run -c /working_dir/c_5964099cbea86855/vitest.xr.config.mjs packages/orchestration/tests/ch6-h7-f2-f3-acceptance.test.ts` → **2/2 passed**（47ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/CH-6-cross-review.md --json`
