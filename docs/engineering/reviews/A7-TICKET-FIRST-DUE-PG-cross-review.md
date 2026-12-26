# 独立交叉评审报告：A7-TICKET-FIRST-DUE-PG

- **实现作者**: `agy1`
- **评审作者**: `gemini:agy4`
- **目标任务**: `A7-TICKET-FIRST-DUE-PG`（模块 `A7` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1153 / `49ad8838`（分支 `agent/agy1-a7-ticket-first-due-pg`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `packages/db-repositories/src/support-ticket-first-due.ts` 在事务内通过 `assertUuidInput` 强制校验 `tenantId` 与 `ticketId`，仅更新当前租户归属普通工单的首次响应期限字段，无跨租户越权写入。

## 2. 权限矩阵

- 仅针对普通支持工单（`GENERAL` / `SITE`）按工作日历规则计算与落库 `firstResponseDueAt`，不放宽工单权限边界或影响安全告警通道。

## 3. 幂等性

- 基于工作日历（IANA 时区、常规工作日、法定节假日、调休补班与每日工作时段）计算 1 个工作日截止时刻为确定性纯函数；返回 `changed` 标志精确反映是否发生实际状态变更，重复调用严格幂等。

## 4. 错误处理

- `parseStartedAt` 要求显式时区偏移并结合 `isoDateSchema` 校验合法日历日期；`parseMinuteOfDay` 与 `parseIsoDateSet` 拦截非法时段与日期并抛出结构化 `AppError('invalid_input', ...)`，扫描上限 `MAX_CALENDAR_SCAN_DAYS = 370` 防止死循环；静态扫描 2 个变更源码文件，危险调用命中 `0`。

## 5. 敏感数据

- 仅处理工单 UUID、品类、工作日历与 UTC 时间戳，不涉及凭证、密钥或用户隐私内容。

## 6. 规格逐条对照

- 交付物完整覆盖 `packages/db-repositories/src/support-ticket-first-due.ts`、`src/index.ts` 导出及锁测 `apps/admin/tests/a7-ticket-first-due-pg.test.ts`。
- 锁测清单 `.eng/test-locks/a7-ticket-first-due-pg-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`）；`apps/admin` 单测 **4/4 通过**，`packages/db-repositories` `tsc -p tsconfig.json --noEmit` 0 错误。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
