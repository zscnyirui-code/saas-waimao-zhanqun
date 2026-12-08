# FU-EDITOR-PREVIEW-KEY 规格：编辑器预览令牌按档位取键

来源：FU-FRZ-06-SEEDS 安全预审第 1 条。`packages/editor-engine/src/engine.ts` 的 `createVisualEditorEngine` 在没传 `previewSecret` 时用公开默认键 `default-editor-preview-hmac-key`，不看档位；`packages/local-server/src/cluster.ts` 创建编辑器时不传。staging 下可用公开默认键伪造别的租户的预览令牌，读到未发布草稿。

1. `createVisualEditorEngine` 的签名键改为 `resolvePackageSigningKey(deps.previewSecret, <原默认键>)`（`@platform/adapters`，FU-FRZ-06-SEEDS 新增）。local 下行为逐字不变（没传时仍用原默认键）。
2. staging/production 下：没传、空白、短于 16 字符、`local-…-seed` 形式、或等于原默认键（trim 后、不分大小写）时，创建编辑器抛 `AppError('precondition_failed')`。
3. `local-server` 组装处：`PLATFORM_SIGNING_SECRET` 非空白时先按档位校验（`resolveHmacKeyMaterial`），再传 `previewSecret: deriveSigningKey(secret, 'editor-preview')`；为空不传。
4. 测试（非实现方编写并锁定 `.eng/test-locks/locks-fu-editor-preview-key-tests.json`）：新文件 `packages/editor-engine/tests/fu-editor-preview-key.test.ts`。覆盖：local 无密钥能生成并验证预览令牌；staging/production 无密钥、公开默认键（含大小写与空白变体）、短密钥、`local-…-seed` 时创建抛 `precondition_failed`；staging 合法密钥时，用公开默认键伪造的令牌被拒（`forbidden`）、合法令牌可用；改 `process.env` 的用例结束时恢复。不改已有锁定测试。不涉及数据库。
