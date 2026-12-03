# 交叉评审报告：FIX-FRZ-06 · 适配器与收款链路修复（档位、路由、收款状态机、停用、验证码）

- 任务编号：`FIX-FRZ-06`
- 实现作者（actor）：`claude.fix-frz-06-residential-agent`
- 评审作者（actor）：`claude.project-thread-du7ewm-xr`
- 评审结论：`CHANGES_REQUESTED`（中 1 条：原高危只修了一半；低 5 条；原 8 条中级与 1 条低级已修）

评审范围：PR #25 合入的修复（`git diff e0fa10e^1...e0fa10e^2 -- packages apps`：`packages/adapters/src/{guards,auth-storage-edge,mail-payment-social-kyb,oss-builtin-adapters,external-sandbox-adapters}.ts`、`apps/storefront-worker/src/webhook.ts`、`packages/orchestration/src/index.ts`），以及这些文件在当前 `main`（`556715f`，已含 PR #34 FIX-FRZ-06-AMT）上的样子。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-xr`，非实现分支），加一个独立的只读安全审查子代理。未改动任何实现与测试。

## 必查六维清单（J2-04）

- [x] **租户隔离**：`putRoute` 已按主机名归属拦截跨租户覆盖（大小写、首尾空白、制表符变体都拦）；清退统一规范租户号（全角空格、BOM）。不涉及新表。残留见低 L3。
- [x] **权限矩阵**：`suspendAll` 后所有对外副作用入口都经 `assertActive` 拦截，先停用后开户的租户同样被拦；回调与只读接口不拦（合理）。残留见低 L5。
- [x] **幂等性**：退款按原单累计，换幂等键超额退款被拒（检查到写入之间无 `await`，并发也被拒）；同一 `requestId` 覆盖已成功的单抛 `conflict`；被拒回调不进去重表。残留见低 L1、L2。
- [ ] **错误处理**：显式设置的 `production`、`staging` 已失败关闭，`PRODUCTION`、`prod` 等非法写法抛 `invalid_input`；**但未设置 `APP_PROFILE` 时仍按 local 处理并退回公开签名种子**（中 M1）。
- [ ] **敏感数据**：验证码同码错 5 次作废，重发作废旧码不能清零次数；但 M1 下公开种子可伪造回调与签名 URL；staging 接受公开种子与过短密钥（低 L4）。
- [x] **规格逐条对照**：原报告 R1–R8 逐条复核，结果见下；锁定测试未被改动。

## 原发现逐条复核

| 原发现 | 复核结果 | 依据 |
|---|---|---|
| 高 R1 档位 fail-open | **部分修复** | `resolveAppProfile` 读 `process.env`（`guards.ts:31`），显式 `production` 无密钥时 `createAdapterSuite()` 抛 `precondition_failed`，原复现脚本 `frz-06/repro.mts` 现在第 8 行即失败关闭。未设置时仍返回 local（`guards.ts:33-34`），见 M1 |
| 中 R1b staging 默认键 | 已修 | staging 无密钥或全空白抛错；沙盒仍允许（已登记为待决定） |
| 中 R2 `putRoute` 跨租户 | 已修 | `auth-storage-edge.ts:356-359` |
| 中 R3 退款不累计 | 已修 | 6000 + 6000（不同幂等键）第二笔被拒，`mail-payment-social-kyb.ts:390-399` |
| 中 R3 回调倒退、不核对金额 | 已修 | 迟到 PENDING/FAILED 被拒；金额为字符串或缺失被拒；未知会话 `not_found`；worker 对被拒回调返回 200 不入账（`webhook.ts:98-104`） |
| 中 R4 同 requestId 覆盖成功单 | 已修 | `mail-payment-social-kyb.ts:253` 抛 `conflict` |
| 中 R5 停用不生效 | 已修 | 各副作用入口 `assertActive` |
| 中 R6 验证码不限次 | 已修 | 错 5 次作废；重发作废旧码（`auth-storage-edge.ts:79-83`） |
| 低 R8 清退不 trim | 已修 | 全角空格、BOM 规范化 |

PR #34（FIX-FRZ-06-AMT）没有让以上修复回退：worker 新增的预验签用同一个常量时间比较，手续费校验在推进会话前完成。AMT 本身另由 `XR-FIX-FRZ-06-AMT` 评审。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `packages/adapters/src/guards.ts:31-36、160-167`；`packages/local-server/src/cluster.ts:139`；Workers 入口 | M1：未设置 `APP_PROFILE`（或为空串）时按 local 处理，签名键退回公开种子 `local-dev-hmac-seed`。`NODE_ENV=production`、不设 `APP_PROFILE` 时，用公开种子伪造的 SUCCEEDED 回调 `accepted:true`，伪造别的租户的存储签名 URL `valid:true`。与 `@platform/db` 的“未设置按线上”（`db/src/scram.ts:133`）方向相反。自托管 compose 默认 `production`，不受影响；修复记录已把“未设置按 local”列为待决定，但不能算原高危已修 | 实测（`env -u APP_PROFILE NODE_ENV=production`，评审脚本未入库，步骤见下） | 待修（FIX-FRZ-06-B，默认值需所有者裁定 B-017） |
| 低 | `mail-payment-social-kyb.ts:252` 对比 `:302` | L1：建单的 `requestId` 不 trim、回调会 trim；`'R1 '` 能绕过 R4 冲突检查另建一张单，且该单永远推进不了（同租户内数据错乱） | 实测 | 建议（FIX-FRZ-06-B） |
| 低 | `mail-payment-social-kyb.ts:243-250、373-377` | L2：建单、退款的幂等缓存不核对参数；同幂等键请求另一张单的退款，返回旧单的退款结果 | 实测 | 建议（实现方已登记为低级待办） |
| 低 | `auth-storage-edge.ts:296` | L3：适配器层 `normalizeHostname` 不去尾点、端口、不做 IDN 转换；`shop-a.com.`、`shop-a.com:443`、`bücher.com` 可被别的租户写入。上游 `site-engine.assertValidCustomHostname` 与 worker 已拦，现有调用链劫持不到，属纵深缺口 | 实测（适配器直调） | 建议 |
| 低 | `guards.ts:160-162` | L4：staging/production 显式传入公开种子或单字符密钥都被接受，没有拒默认值、没有最小长度 | 实测 | 建议（FIX-FRZ-06-B） |
| 低 | `guards.ts:241`、`orchestrator.provisionAll` | L5：开户重放（换幂等键）会清掉停用标记，停用后若发生开户重试，租户被静默恢复 | 读代码推断（plausible） | 建议 |

另记（plausible，低）：验证码签发没有频率上限、过期记录不回收，实际尝试速率 = 签发速率 × 5；商户后台登录（FRZ-09）在应用层已限次。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz06-full-contract-tests.json`、`locks-fix-frz06-tests.json`、`locks-fix-frz06-round2-tests.json`（均 ok，0 处不一致）
- 包测试：`pnpm --filter @platform/adapters exec vitest run`（129/129）、`@platform/orchestration`（51/51）、`@platform/storefront-worker`（76/76）；三个包内无 `skip`
- 原复现：`node --experimental-strip-types docs/engineering/reviews/frz-06/repro.mts` → 第 8 行抛 `production 档位必须显式传入签名密钥材料`（R1 显式档位已失败关闭）
- M1 复现步骤：删掉 `APP_PROFILE` 与 `PLATFORM_SIGNING_SECRET`、设 `NODE_ENV=production`，无参 `createAdapterSuite()` → `profile local`；用 `hmacSha256Hex('local-dev-hmac-seed', body)` 签一条 SUCCEEDED 回调 → `accepted:true`；同一把键签 `VICTIM\nsecret.pdf\n<exp>` → `verifySignedReadUrl` 返回 `valid:true`
- 统一验收门禁：未重跑 `pnpm accept`（只读评审，三个相关包已全绿）

## 结论与后续

- FIX-FRZ-06 重开，FRZ-06 继续阻塞。M1 与 L1、L4 由 `FIX-FRZ-06-B` 修（先由非实现方补锁定测试）。
- M1 的默认值涉及本机开发体验（FRZ-09 锁定测试要求未设置时本机登录可用），登记 B-017 请所有者裁定。评审建议：部署入口（Workers、`local-server` 集群、后台生产构建）启动时必须显式设置 `APP_PROFILE`，或至少在 `NODE_ENV=production` 且未设置时失败关闭；纯单测与开发服务仍可默认 local。
- **未在真库验证**（本修复不涉及数据库）。
