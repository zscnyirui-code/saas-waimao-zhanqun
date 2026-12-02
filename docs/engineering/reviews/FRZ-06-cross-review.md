# 交叉评审报告：FRZ-06 · 18 个外部系统适配器契约与 builtin/sandbox 实现

- 任务编号：`FRZ-06`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（1 条高级、7 条中级、6 条低级发现）

评审范围：`packages/adapters/src/{types,index,guards,oss-builtin-adapters,external-sandbox-adapters,auth-storage-edge,mail-payment-social-kyb}.ts` 及测试，锁定清单 `.eng/test-locks/locks-frz06-full-contract-tests.json`，证据 TR-000144、TR-000145。反例用只依赖内存实现的独立 vitest 脚本复现（R1–R6），未改项目文件。

## 1. 租户隔离

- 成立部分：键均带 tenantId 前缀，按租户删除后经 `hasAnyTenantData` 复核，两租户互不误伤。
- 破口：`putRoute` 不检查主机名是否已归其他租户，可直接覆盖（`auth-storage-edge.ts:323-332`，R3），而同文件 `deleteRoute`（339-350 行）是查归属的；租户停用只写 `suspended` 标志（`guards.ts:243-247`），没有任何适配器读取它，停用后仍可发信、发帖、建会话、发起收款（R4）。

## 2. 权限矩阵

- 适配器层不做角色校验，跨租户审批、写消息、打分均抛 `forbidden`（`oss-builtin-adapters.ts:433,554,762`），可接受；角色校验归 `packages/core` 调用方。

## 3. 幂等性

- 写操作都带幂等键，Webhook 按 eventId 去重。
- 支付状态机不做单调校验，乱序回调可让 SUCCEEDED→PENDING、REFUNDED→SUCCEEDED（`mail-payment-social-kyb.ts:297-306`，R2）；退款无累计上限，同一笔 5000 可全额退两次（337-353 行，R2）；同一 requestId 换幂等键可覆盖已成功的支付单（238-251 行，R2）。

## 4. 错误处理

- 缺省档位不是失败关闭：`resolveAppProfile()` 不传 env 时不读 `process.env`、直接返回 `local`（`guards.ts:31-36`）；`createAdapterSuite()` 不传参时（`index.ts:60`）因此在 `APP_PROFILE=production` 下仍启动沙盒，并回退到公开固定密钥 `local-dev-hmac-seed`（`guards.ts:164-167`），伪造的支付回调被接受并标为 SUCCEEDED（R1）。`packages/launch-readiness/src/quality-gate-matrix.ts:521` 正是这样调用的。
- 沙盒工厂可被直接导出调用，自身不检查档位；production 下 Turnstile 对任意令牌放行（`index.ts:35-39`、`external-sandbox-adapters.ts:50`，R6）。

## 5. 敏感数据

- OTP 无失败次数上限（`auth-storage-edge.ts:82-93`，R5 穷举 33 万次成功）。
- 会话把 tokenHash 本身当持有凭据、原始令牌被丢弃，“只存摘要”注释与实际不符（101-115 行）。
- 卡号守卫漏拦点号分隔的 PAN、`exp_month`/`csc` 字段、拆成数字数组的卡号（`guards.ts:7-28,77`，R6；目前 extraPayload 不落盘，定为低）。

## 6. 规格逐条对照

- J5-11：18 个适配器都有 `replaceGuide`，满足。
- J5-08“恢复”、J5-09“导出”在契约中缺失（`types.ts:37-43`）。
- 锁定测试 60/60 通过、指纹一致，覆盖面不错，但以上反例一条都没覆盖。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高 | `guards.ts:31-36,164-167`；`index.ts:60` | `APP_PROFILE=production` 时无参 `createAdapterSuite()` 仍按 local 启动沙盒并用公开固定密钥，伪造支付回调被接受为 SUCCEEDED | 实测 R1 | 待修复 |
| 中 | `mail-payment-social-kyb.ts:297-306` | 回调状态可倒退（SUCCEEDED→PENDING、REFUNDED→SUCCEEDED） | 实测 R2 | 待修复 |
| 中 | `mail-payment-social-kyb.ts:337-353` | 退款无累计上限，已 REFUNDED 仍可再退 | 实测 R2 | 待修复 |
| 中 | `mail-payment-social-kyb.ts:238-251` | 同一 requestId 换幂等键覆盖原单的状态、金额、币种 | 实测 R2 | 待修复 |
| 中 | `auth-storage-edge.ts:323-332` | 跨租户覆盖边缘路由（主机名劫持） | 实测 R3 | 待修复 |
| 中 | `guards.ts:243-247`；`types.ts:37-43` | 停用不拦截写操作；契约缺 J5-08 恢复、J5-09 导出 | 实测 R4 + 读代码 | 待修复 |
| 中 | `auth-storage-edge.ts:82-93,101-115` | OTP 无限次尝试；令牌摘要即凭据 | 实测 R5 + 读代码 | 待修复 |
| 中 | `index.ts:35-39`；`external-sandbox-adapters.ts:50` | 沙盒工厂自身不检查档位，production 下 Turnstile 放行任意令牌 | 实测 R6 | 待修复 |
| 低 | `guards.ts:7-28,77` | 卡号守卫漏拦三种变形 | 实测 R6 | 建议 |
| 低 | `mail-payment-social-kyb.ts:61`；`oss-builtin-adapters.ts:275` | ses-mail 与 novu 的删除证明 ID 相同 | 实测 R6 | 建议 |
| 低 | `mail-payment-social-kyb.ts:229-236,326-329`；`oss-builtin-adapters.ts:191` | 同一幂等键配不同载荷静默返回旧结果，不报冲突 | 实测 R2e | 建议 |
| 低 | `index.ts:65,83` | 存储签名链接与支付回调共用一把密钥 | 读代码推断 | 建议 |
| 低 | 各 `purge` / `hasAnyTenantData` | tenantId 未 trim；复核漏查幂等表；OTP 记录（含邮箱）不按租户清除 | 读代码推断 | 建议 |
| 低 | `oss-builtin-adapters.ts:575,627-632` | Umami 只拦 IPv4，原始 IPv6 可写入 | 读代码推断 | 建议 |

修复建议：`resolveAppProfile` 缺省读 `process.env`，非 local 档位不回退固定密钥；支付状态单调转移、累计退款上限、requestId 不可覆盖；`putRoute` 校验归属；停用后拒绝写操作；OTP 失败上限，会话返回原始令牌只存摘要；沙盒工厂接收 profile 自行守卫。以上反例由独立测试作者写入新锁定清单。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz06-full-contract-tests.json`（ok，1 个文件，0 处不一致）
- `pnpm --filter @platform/adapters run test`（3 个文件 60/60 通过）
- 反例复现：独立 vitest 脚本 R1–R6（只用内存实现）
- 评审报告结构：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-06-cross-review.md`
