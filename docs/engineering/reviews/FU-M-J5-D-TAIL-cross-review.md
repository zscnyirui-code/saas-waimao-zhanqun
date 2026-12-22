# 交叉评审报告：FU-M-J5-D-TAIL · 租户数据导出与清理并发隔离及 UTC 保留期收尾

- 任务编号：`XR-FU-M-J5-D-TAIL`（评审对象：`FU-M-J5-D-TAIL`，主线提交 `4957095b9`）
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，异体独立评审）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`deleteTenantSystems`、`exportTenantSystems`、`purgeExpiredTenantSystems` 与 `INQUIRY_SLA_AND_RETENTION` 外部清理钩子均严格按 `tenantId` 作用域隔离执行，Umami 访客去重桶在整租户 `purgeTenantData` 时同步清空，绝无跨租户串写。（核查文件：`FU-M-J5-D-TAIL` 主线落盘文件）
- [x] **权限矩阵**：保留期策略由受控 `resolveRetentionPolicy` 统一解析，未注册系统键直接拒绝；并发活跃 `PURGE` 期间严禁导出落审计或重复触发删除。
- [x] **幂等性**：活跃同 `requestId` 清理抛出 `AppError(conflict, { busy: true })` 防并发重入；导出在步骤开始与收尾双阶段复核 `hasActivePurge`（冲突时 `completed=false, records=null` 不写伪完成审计）；保留既有 C3 墓碑去重锁定语义。
- [x] **错误处理**：UTC 截止时间统一采用 `(now() AT TIME ZONE 'UTC') - make_interval(...)` 消除会话时区偏移，未注册系统键抛 `precondition_failed` 失败关闭。
- [x] **敏感数据**：访客统计仅保留哈希桶标识，测试全程采用合成租户标识，零真实 PII 与密钥。
- [x] **规格逐条对照**：对照 J5-D 尾项清单（L1-L4、L6-L8 落地及 L5 既有 C3 锁测兼容边界记录），锁测 `fu-m-j5-d-tail.test.ts`（7/7）与 `fu-m-j5-d-tail-scheduler.test.ts`（1/1）全绿通过，`SCHEDULED_JOB_KEYS` 保持 8 项不变。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现阻断或非阻断缺陷，代码边界与锁定测试完全满足 V4.4 规格要求。 | 读代码逐项核对 + 云端 CI 全分片锁测实跑 | - |

## 核验命令记录

- 主线提交差异核查：`git show --stat 4957095b9`（覆盖 `FU-M-J5-D-TAIL` 主线落盘文件）
- 云端门禁核验：`agents-policy` + `agents-ci`（`locked-tests (1/2/3)` + `accept-core`）全绿合入主线
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-M-J5-D-TAIL-cross-review.md --json`
