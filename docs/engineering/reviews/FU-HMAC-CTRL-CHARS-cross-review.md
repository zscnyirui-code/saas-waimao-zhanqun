# 交叉评审报告：FU-HMAC-CTRL-CHARS · 签名密钥控制字符拦截与演练子密钥派生

- 任务编号：`FU-HMAC-CTRL-CHARS`
- 交叉评审任务：`XR-FU-HMAC-CTRL-CHARS`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-i`，PR `#60`，merge commit `39d6fba`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fu-hmac-ctrl-chars-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本修复不涉及数据库表变更；`packages/adapters/src/guards.ts` 的密钥守卫与 `packages/perf-and-chaos` 演练编辑器均保持原有租户隔离语义。
- [x] **权限矩阵**：`resolveHmacKeyMaterial`（`packages/adapters/src/guards.ts:168-203`）在非 `local` 档位按码点段全面拒绝 C0/C1 控制字符（含 `\0` NUL 尾缀）、零宽字符（`U+200B..200F`、`U+2060..2064`）、方向控制符（`U+202A..202E`、`U+2066..2069`）、行分隔符（`U+2028..2029`）与 BOM（`U+FEFF`），堵住短键补零导致的 HMAC 等价绕过；`perf-and-chaos` 演练组装处先经 `resolveHmacKeyMaterial` 校验主密钥再派生 `editor-preview` 子密钥。
- [x] **幂等性**：`hasForbiddenKeyChar` 与 `resolveHmacKeyMaterial` 为纯函数，`local` 档位保持原行为不变，不破坏既有单测。
- [x] **错误处理**：非 `local` 档位命中控制字符或不可见字符时抛出确定性 `AppError('precondition_failed', ...)`，报错信息不回显明文密钥。
- [x] **敏感数据**：报错日志不泄露密钥明文；全部 397 条适配器测试与 18 条演练测试均使用合成测试密钥并恢复环境变量，无真实商户数据（J2-08）。
- [x] **规格逐条对照**：对照 `docs/engineering/fu-hmac-ctrl-chars-spec.md` 逐条核验全部落实；锁定清单 `.eng/test-locks/locks-fu-hmac-ctrl-chars-tests.json` 2/2 指纹一致，`@platform/adapters` 930/930（含 `fu-hmac-ctrl-chars.test.ts` 397/397）与 `@platform/perf-and-chaos` 32/32（含 `fu-hmac-ctrl-chars-drill.test.ts` 18/18）全绿。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现 High / Medium / Low 级缺陷。 | 实测 + 读代码核验 | - |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-hmac-ctrl-chars-tests.json` → `{"ok": true, "checked": 2, "mismatches": []}`
- 关联包全量测试：
  - `pnpm --filter @platform/adapters test` → `13 passed (13)`，`930 passed (930)`（其中 `fu-hmac-ctrl-chars.test.ts` 397/397）
  - `pnpm --filter @platform/perf-and-chaos test` → `2 passed (2)`，`32 passed (32)`（其中 `fu-hmac-ctrl-chars-drill.test.ts` 18/18）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-HMAC-CTRL-CHARS-cross-review.md`
