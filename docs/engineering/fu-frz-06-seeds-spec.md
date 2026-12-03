# FU-FRZ-06-SEEDS 规格：其他包的签名键按档位取

来源：FIX-FRZ-06-B 安全预审第 2 条。`trade-payments`、`site-engine`、`webhooks-and-channels`、`storage-and-media` 在没传密钥时各自退回公开种子（`local-trade-hmac-seed`、`local-site-hmac-seed`、`local-channel-seed`、`local-storage-signing-seed`），且不看档位；`orchestration`、`local-server` 创建它们时不传密钥。staging/production 下可用公开种子伪造报价令牌、预览令牌、渠道回调签名、存储签名链接。

## A. 公共函数（`packages/adapters/src/guards.ts`）

1. `resolveHmacKeyMaterial(profile, provided)` 在 staging/production 下另外拒绝所有形如 `local-…-seed`（正则 `/^local-[a-z-]*seed$/i`，trim 后）的值（`precondition_failed`）。local 行为不变。
2. 新增 `resolvePackageSigningKey(provided: string | undefined, localSeed: string, env = process.env): string`：
   - 档位取 `resolveAppProfile(env)`（未设且 `NODE_ENV=production` 时按 FIX-FRZ-06-B 抛错）；
   - local：`provided` 非空白则返回 `provided`，否则返回 `localSeed`（与现在一致）；
   - staging/production：返回 `resolveHmacKeyMaterial(profile, provided)`（缺失、公开种子、短于 16 字符都抛 `precondition_failed`）。
3. 新增 `deriveSigningKey(master: string, purpose: string): string`：`hmacSha256Hex(master, 'platform-subkey:' + purpose)`；`purpose` 只允许 `/^[a-z][a-z0-9-]{1,39}$/`，否则抛 `invalid_input`。同一主密钥、不同用途得到不同子密钥。

## B. 四个包改用 A.2

`trade-payments` 的 `resolveSigningKeyMaterial`、`site-engine` 的 `resolveHmacMaterial`、`webhooks-and-channels` 的 `resolveChannelHmacKey`、`storage-and-media` 的 `createTenantStorageAndMediaGateway` 里的签名键，一律改为 `resolvePackageSigningKey(provided, <原来的本地种子>)`。local 下行为与原来逐字一致（现有测试不改）。

## C. 组装处传子密钥

`packages/orchestration/src/index.ts` 创建 `site-engine`、`trade-payments`（以及其他用到上述包的地方）、`packages/local-server/src/cluster.ts` 创建 `webhooks-and-channels`（以及 storage 网关，若在此创建）时：`PLATFORM_SIGNING_SECRET` 非空白则传 `deriveSigningKey(secret, '<用途>')`（用途分别为 `trade`、`site`、`channel`、`storage`）；为空时不传（local 走种子，staging/production 由 A.2 失败关闭）。

## 测试约束

- 由非实现方编写并锁定（`.eng/test-locks/locks-fu-frz-06-seeds-tests.json`），新文件 `packages/adapters/tests/fu-frz06-seeds.test.ts`（A 节）与各包新文件 `packages/{trade-payments,site-engine,webhooks-and-channels,storage-and-media}/tests/fu-frz06-seeds.test.ts`（B 节：local 无密钥可用、staging 无密钥/公开种子/短密钥失败关闭、staging 16 字符以上可用；改 `process.env` 的用例结束时恢复）。
- 不改已有锁定测试。未在真库验证（不涉及数据库）。
