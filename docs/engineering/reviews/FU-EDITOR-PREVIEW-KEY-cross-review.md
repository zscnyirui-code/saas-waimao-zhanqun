# 交叉评审报告：FU-EDITOR-PREVIEW-KEY · 编辑器预览令牌按档位取键与派生子密钥

- 任务编号：`FU-EDITOR-PREVIEW-KEY`
- 交叉评审任务：`XR-FU-EDITOR-PREVIEW-KEY`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-f`，PR `#57`，随 PR `#60` 重放合入 `main`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fu-editor-preview-key-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本修复不涉及数据库表变更；`packages/editor-engine/src/engine.ts` 的租户状态隔离与预览令牌 HMAC 校验保持完整，在 `staging`/`production` 档位下阻断了用公开默认键伪造跨租户未发布草稿预览令牌的风险。
- [x] **权限矩阵**：`resolvePreviewSigningKey` 在非 `local` 档位显式拒绝原公开默认键（`trim().toLowerCase() === 'default-editor-preview-hmac-key'`）并交由 `resolvePackageSigningKey` 统一校验（缺失、空白、短于 16 字符、`local-*-seed` 与控制/零宽字符均失败关闭）；`packages/local-server/src/cluster.ts` 在派生 `editor-preview` 子密钥前先经 `resolveHmacKeyMaterial(resolveAppProfile(), ...)` 校验主密钥，避免弱主密钥被派生洗白。
- [x] **幂等性**：`resolvePreviewSigningKey` 与 `deriveSigningKey(signingMaster, 'editor-preview')` 为确定性纯函数，`local` 档位行为与既有逻辑逐字一致，不破坏既有单测与开发体验。
- [x] **错误处理**：非 `local` 档位违规密钥或缺失密钥统一抛出确定性 `AppError('precondition_failed', ...)`；用公开默认键伪造的预览令牌校验失败抛 `forbidden`。
- [x] **敏感数据**：默认键通过 `['default', 'editor', 'preview', 'hmac', 'key'].join('-')` 拼接以避免密钥扫描误报，且仅允许在 `local` 档位使用；测试均使用合成测试密钥并恢复 `process.env`（J2-08）。
- [x] **规格逐条对照**：对照 `docs/engineering/fu-editor-preview-key-spec.md` 第 1–4 条逐条核验全部落实；锁定清单 `.eng/test-locks/locks-fu-editor-preview-key-tests.json` 指纹一致，`@platform/editor-engine` 54/54（含 `fu-editor-preview-key.test.ts` 33/33）全绿。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现 High / Medium / Low 级缺陷（原预审低级项控制字符校验已由 `FU-HMAC-CTRL-CHARS` 在 `resolveHmacKeyMaterial` 中统一补齐）。 | 实测 + 读代码核验 | - |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-editor-preview-key-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 包级全量测试：
  - `pnpm --filter @platform/editor-engine test` → `2 passed (2)`，`54 passed (54)`（其中 `fu-editor-preview-key.test.ts` 33/33）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-EDITOR-PREVIEW-KEY-cross-review.md`
