# 交叉评审报告：FU-FRZ-06-SEEDS · 其他包签名键按档位取与主密钥按用途派生

- 任务编号：`FU-FRZ-06-SEEDS`
- 交叉评审任务：`XR-FU-FRZ-06-SEEDS`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-e`，PR `#56`，随 PR `#60` 重放合入 `main`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fu-frz-06-seeds-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本修复不涉及数据库表变更；四个子包（`trade-payments`、`site-engine`、`webhooks-and-channels`、`storage-and-media`）原有租户隔离与签名校验逻辑保持完整，且在 `orchestration` 与 `local-server` 组装层通过 `deriveSigningKey(signingMaster, purpose)` 按用途（`site`、`trade`、`channel`）实现子密钥域分离。
- [x] **权限矩阵**：`resolvePackageSigningKey` 在 `staging`/`production` 档位下强制走 `resolveHmacKeyMaterial(profile, provided)`，缺失密钥、公开种子（`/^local-[a-z-]*seed$/i`）或短于 16 字符均失败关闭；`orchestration` 与 `local-server` 在派生子密钥前先用 `resolveHmacKeyMaterial(resolveAppProfile(), process.env.PLATFORM_SIGNING_SECRET)` 校验主密钥，防止弱主密钥或公开种子经 HMAC 派生后“洗白”成 64 位 hex。
- [x] **幂等性**：`resolvePackageSigningKey` 与 `deriveSigningKey` 为确定性纯函数（仅读取显式或默认 `env`），同一主密钥与同一 `purpose` 输出稳定，不同 `purpose` 输出独立子密钥；`local` 档位行为与既有逻辑逐字一致，不破坏既有签名兼容性。
- [x] **错误处理**：非法 `purpose`（不匹配 `/^[a-z][a-z0-9-]{1,39}$/`）抛确定性 `AppError('invalid_input')`；`staging`/`production` 缺失密钥、公开种子、短密钥或控制/零宽字符均抛确定性 `AppError('precondition_failed')`。
- [x] **敏感数据**：全仓检索 `packages/` 与 `apps/` 源码确认目标四处公开种子退路已全部收敛至 `resolvePackageSigningKey`（`editor-engine` 预览默认键已另立 `FU-EDITOR-PREVIEW-KEY`）；无硬编码真实密钥，测试均使用合成测试密钥并恢复 `process.env`（J2-08）。
- [x] **规格逐条对照**：对照 `docs/engineering/fu-frz-06-seeds-spec.md` §A、§B、§C 逐条核验全部落实；锁定清单 `.eng/test-locks/locks-fu-frz-06-seeds-tests.json` 5/5 指纹 100% 一致，6 个相关包全量测试全绿。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现 High / Medium / Low 级缺陷（原预审发现的“派生前未先校验主密钥”已在 `b9ee7fe` 中闭环修复）。 | 实测 + 读代码核验 | - |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-frz-06-seeds-tests.json` → `{"ok": true, "checked": 5, "mismatches": []}`
- 关联包全量测试：
  - `pnpm --filter @platform/adapters --filter @platform/trade-payments --filter @platform/site-engine --filter @platform/webhooks-and-channels --filter @platform/storage-and-media --filter @platform/orchestration test` → 6 个包全部通过（含 5 份 `fu-frz06-seeds.test.ts`、`storage-and-media` 298/298、`site-engine` 69/69、`orchestration` 51/51 等）
- 全仓源码检索：确认 `packages/` 与 `apps/` 中 4 个目标包均经 `resolvePackageSigningKey` 取键，无遗漏未受档位保护的公开种子。
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-FRZ-06-SEEDS-cross-review.md`
