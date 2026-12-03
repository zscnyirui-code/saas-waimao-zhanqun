# FIX-FRZ-06-B 规格：XR-FIX-FRZ-06 发现的修复

来源：`docs/engineering/reviews/FIX-FRZ-06-cross-review.md` 的 M1、L1、L4。默认档位按 B-017 的“不回复则执行”方案：生产构建下未设档位失败关闭，单测与开发服务仍默认 local。

## A. 未设档位时失败关闭（M1）

`packages/adapters/src/guards.ts` 的 `resolveAppProfile(env = process.env)`：

1. `APP_PROFILE` 未设置或只有空白，且 `env.NODE_ENV === 'production'`（先 trim）：抛 `AppError('precondition_failed', …)`，信息里写明要显式设置 `APP_PROFILE`。
2. `APP_PROFILE` 未设置或空白，且 `NODE_ENV` 不是 `production`（含未设置、`test`、`development`）：仍返回 `'local'`（原行为）。
3. 显式合法值照旧返回；非法值照旧抛 `invalid_input`。
4. 因此无参 `createAdapterSuite()` 在 `NODE_ENV=production`、未设 `APP_PROFILE` 时抛错，不再落到 local 与公开签名种子（评审报告 M1 的复现失败关闭）。

`packages/local-server/src/cluster.ts` 的启动守卫 `assertBootEnvironment` 不再自行 `|| 'local'`：未设或空白且 `NODE_ENV=production` 时同样失败关闭（抛 `precondition_failed`），否则按 local。

## B. 签名密钥（L4）

`resolveHmacKeyMaterial(profile, provided)`：在 `staging`、`production` 下，显式传入的密钥（trim 后）

1. 等于公开开发种子（`local-dev-hmac-seed`）时拒绝（`precondition_failed`）；
2. 长度少于 16 个字符时拒绝（`precondition_failed`）。

`local` 下行为不变（可用种子、可用短密钥）。

## C. 建单 requestId 规范化（L1）

`packages/adapters/src/mail-payment-social-kyb.ts` 的托管结账 `createHostedCheckout`：`requestId` 先 trim；trim 后为空抛 `validation_failed`。会话里存 trim 后的值，冲突检查也按 trim 后的值。因此 `'R1 '` 与 `'R1'` 视为同一张单（已存在时抛 `conflict`），回调按 trim 后的 requestId 能推进这张单。

## 测试约束

- 由非实现方编写并锁定（`locks-fix-frz-06-b-tests.json`），新文件，不改已有锁定测试。
- 文件：`packages/adapters/tests/fix-frz06b.test.ts`、`packages/local-server/tests/fix-frz06b-boot.test.ts`。
- 改 `process.env` 的用例在结束时恢复原值。
