# 独立交叉评审报告：A3-MARKETS-CHECKPOINT-PG

- **实现作者**: `agy1`
- **评审作者**: `gemini:agy4`
- **目标任务**: `A3-MARKETS-CHECKPOINT-PG`（模块 `A3` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1152 / `cfd40b69`（分支 `agent/agy1-a3-markets-checkpoint-pg`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `packages/db-repositories/src/onboarding-markets.ts` 所有数据库读写均接收带租户作用域的事务句柄 `Tx`，并在入口通过 `assertUuidInput` 强制校验 `sessionId` 等 UUID 标识，严格限定在当前租户入驻会话边界内。

## 2. 权限矩阵

- 仅由受鉴权服务端流程调用仓储函数更新入驻目标市场与站点语种检查点，严格校验 ISO 3166-1 alpha-2 正式分配的 249 个国家与地区代码（明确拒绝 `EU`/`EZ`/`UN`/`ZZ`/`XX` 等保留或区域码）与 `@platform/core` `isSiteLocale` 白名单。

## 3. 幂等性

- 重复写入相同目标市场与站点语种集合具备确定性归一化与幂等事务落库，不会产生重复记录或破坏既定 `industry_pack` 绑定。

## 4. 错误处理

- 非法 UUID、非法国家码或非法语种码均抛出结构化 `AppError`，清晰拦截脏数据落库；静态扫描 2 个变更源码文件，危险调用命中 `0`。

## 5. 敏感数据

- 仅持久化入驻会话 ID、标准 ISO 国家码与站点语种列表，不涉及密钥、凭证或个人敏感字段。

## 6. 规格逐条对照

- 交付物完整覆盖 `packages/db-repositories/src/onboarding-markets.ts`、`src/index.ts` 导出及锁测 `tests/a3-markets-checkpoint-pg.test.ts`。
- 锁测清单 `.eng/test-locks/a3-markets-checkpoint-pg-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`）；`packages/db-repositories` 单测 **6/6 通过**，`tsc -p tsconfig.json --noEmit` 0 错误。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
