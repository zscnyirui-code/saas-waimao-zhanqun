# 独立交叉评审报告：OPS-TENANT-OFFBOARD-WORKFLOW

- **评审任务 ID**：`XR-OPS-TENANT-OFFBOARD-WORKFLOW`
- **原任务 ID**：`OPS-TENANT-OFFBOARD-WORKFLOW`（PR #1429，合并提交 `e152b1e612af51b91baa9db79d4903ac9d312e20`，锁测清单 `.eng/test-locks/ops-tenant-offboard-workflow-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/ops/src/app/tenant-offboard/page.tsx`
- `apps/ops/src/app/tenant-offboard/loading.tsx`
- `apps/ops/src/app/tenant-offboard/error.tsx`
- `apps/ops/src/app/tenant-offboard/ops-route-session.ts`
- `apps/ops/src/app/tenant-offboard/tenant-offboard-model.ts`
- `apps/ops/src/app/tenant-offboard/tenant-offboard-workbench.tsx`
- `apps/ops/src/app/tenant-offboard/tenant-offboard-dialog.tsx`
- `apps/ops/src/app/tenant-offboard/messages.en.json`
- `apps/ops/src/app/tenant-offboard/messages.zh-CN.json`
- `apps/ops/tests/ops-tenant-offboard-workflow.test.ts`
- `.eng/test-locks/ops-tenant-offboard-workflow-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/ops-tenant-offboard-workflow-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/ops && ./node_modules/.bin/vitest run tests/ops-tenant-offboard-workflow.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`11 passed (11)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/OPS-TENANT-OFFBOARD-WORKFLOW-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/ops/src/app/tenant-offboard/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 134 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制执行 `requireTenantOffboardOpsSession('/tenant-offboard')` 2FA 平台运营会话校验，顶栏仅展示经 `toShortEntityRef(session.staffId, 'STF')` 脱敏后的运营员工短码与角色。
- 五子系统删除编排（`database`/`object_storage`/`cdn_cache`/`social_grants`/`mail_queue`）逐租户锁定，法律保全激活（`legalHoldActive === true`）时硬拦截一切跨系统删除与重试（`legal_hold_blocked`）。

### 权限矩阵
- 写动作前严格校验 `canWrite`（只读返回 `FORBIDDEN_READONLY`）、工单编号（`>=4` 字符且不含原始 UUID）、审计理由（`8..2000` 字符且不含原始 UUID）与 6 位 TOTP 验证码（`/^\d{6}$/`）。

### 幂等性
- 部分失败场景（`partial_failed`）支持 `RETRY_FAILED_ONLY` 模式，重试请求载荷严格仅包含失败子系统集合，绝不重复触发已成功子项；时间统一格式化为吉隆坡时区（`UTC+8`）。

### 错误处理
- 当外部边缘凭据未配置（`cdnConfigured === false`）时，强制将 `cdn_cache` 钳制为 `pending_external` 绝不伪造 `succeeded`；任一子系统处于 `failed` 或 `pending_external` 时整体状态严禁标为 `completed`；目录具备完整 `loading.tsx` 与 `error.tsx`。

### 敏感数据
- 领域模型内置正则脱敏清洗 36 位原始 UUID、电子邮箱、国际/连续手机号及 URL 查询串签名参数；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含冷备滚动提示 / Tokens v2 / 双语对称）
- **删除完成回执与合规说明**：完成回执显式标注 `activeDataPurged: true` 与 `rollingColdBackupNotice` 冷备滚动过期说明。
- **Tokens v2 与双语对称**：零硬编码十六进制色值与危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 134 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行代码审阅、11 项锁测、类型检查与静态扫描均未发现阻塞性或安全缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `OPS-TENANT-OFFBOARD-WORKFLOW`（PR #1429）严谨实现了停用租户五子系统删除编排、法律保全互斥硬拦截、边缘未配置诚实降级与失败子项精准重试，11 项锁测与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
