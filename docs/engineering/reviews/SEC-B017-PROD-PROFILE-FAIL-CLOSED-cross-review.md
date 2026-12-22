# 独立交叉评审报告：SEC-B017-PROD-PROFILE-FAIL-CLOSED

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `SEC-B017-PROD-PROFILE-FAIL-CLOSED`（模块 `J4` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1276 / `ca69751f`（`2026-12-15T12:04:35Z`，分支 `agent/agy2-sec-b017-prod-profile-fail-closed`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `packages/adapters/src/boot-guard.ts`、`packages/api-server/src/boot-guard.ts` 与 `apps/ops/src/lib/boot-guard.ts` 统一对齐 B-017 启动环境与生产档位失败关闭守卫，惰性读取仓库唯一真源 `infra/environments/environments.json`，强制确保 `staging` 与 `production` 严格执行 `REAL_TENANT_ISOLATED` 与 `ADAPTER_MODE=live`，杜绝生产态误回退 `local` 导致开发种子或沙盒适配器污染真实租户数据。

## 2. 权限矩阵

- 当 `NODE_ENV=production` 且 `APP_PROFILE` 未设置或为空白时立即抛出 `AppError('precondition_failed')` 拒绝启动；环境标识只认 `APP_PROFILE`（忽略 `APP_ENV`），未知环境枚举或 `staging`/`production` 开启 `allowSandboxAdapters` 均直接失败关闭。

## 3. 幂等性

- `b017ProductionProfileProblem` 与 `assertAdaptersBootEnvironment` 均为无副作用纯校验函数，同环境变量输入下结果完全确定且可重复调用。

## 4. 错误处理

- 配置文件缺失、JSON 解析失败或矩阵字段畸形均抛出结构化 `AppError('precondition_failed')` 并附带清晰 B-017 诊断指引，不吞错、不静默降级。
- 静态扫描涉及的 5 个 `.ts` 文件，危险调用命中 `0`。

## 5. 敏感数据

- 错误消息设计明确禁止回显环境变量原值，防止敏感配置或密钥进入启动日志；全仓密钥扫描 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `packages/adapters/src/{boot-guard.ts,guards.ts,index.ts}`、`packages/api-server/src/{boot-guard.ts,index.ts,types.ts}` 与 `apps/ops/src/lib/{boot-guard.ts,index.ts}`。
- 锁测清单 `.eng/test-locks/sec-b017-prod-profile-fail-closed-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`packages/adapters` 单测 **36/36 全部通过**，`packages/adapters`、`packages/api-server` 与 `apps/ops` 三包 `tsc -p tsconfig.json --noEmit` 退出码均为 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
