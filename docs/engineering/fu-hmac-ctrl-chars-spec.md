# FU-HMAC-CTRL-CHARS 规格：签名密钥拒绝控制字符；演练脚本补预览子密钥

来源：FU-EDITOR-PREVIEW-KEY 安全预审低级两条。HMAC 会给短密钥补零，`公开默认键 + '\0'` 与公开键等价，可绕过“等于公开键”检查；`packages/perf-and-chaos/src/drills.ts` 创建编辑器不传 `previewSecret`，staging 下必然失败。

1. `resolveHmacKeyMaterial(profile, provided)`：非 local 档位下，trim 后的密钥含以下任一字符时抛 `AppError('precondition_failed')`：C0 控制字符 U+0000–U+001F、U+007F–U+009F、零宽与方向控制 U+200B–U+200F、U+202A–U+202E、U+2060–U+2064、U+2066–U+2069、行分隔符 U+2028/U+2029、U+FEFF。检查在公开种子与长度检查之前做。local 档位行为逐字不变。
2. 因此 `resolvePackageSigningKey` 与编辑器 `resolvePreviewSigningKey` 在非 local 下同样拒绝这些密钥（含 `公开默认键 + '\0'`、`local-dev-hmac-seed + '\0'`）。
3. `drills.ts` 的 `runEditorLockAndAutosaveRaceDrill`：`PLATFORM_SIGNING_SECRET` 非空白时先 `resolveHmacKeyMaterial(resolveAppProfile(), secret)` 校验，再传 `previewSecret: deriveSigningKey(secret, 'editor-preview')`；为空不传（local 沿用默认键，非 local 由引擎失败关闭）。
4. 测试（非实现方编写并锁定 `.eng/test-locks/locks-fu-hmac-ctrl-chars-tests.json`）：新文件 `packages/adapters/tests/fu-hmac-ctrl-chars.test.ts`（staging/production 下各类控制字符在首、中、尾的合法长度密钥被拒，`公开种子 + '\0'` 被拒，合法密钥通过，local 下同样输入不抛且原样返回）与 `packages/perf-and-chaos/tests/fu-hmac-ctrl-chars-drill.test.ts`（staging 配合法主密钥时编辑器竞态演练可跑完；staging 未配主密钥时抛 `precondition_failed`；local 不配也能跑）。改 `process.env` 的用例结束时恢复。不改已有锁定测试。不涉及数据库。
