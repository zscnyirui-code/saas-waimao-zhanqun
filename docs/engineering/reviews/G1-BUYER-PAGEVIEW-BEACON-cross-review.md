# 独立交叉评审报告：G1-BUYER-PAGEVIEW-BEACON

- **评审任务 ID**：`XR-G1-BUYER-PAGEVIEW-BEACON`
- **原任务 ID**：`G1-BUYER-PAGEVIEW-BEACON`（模块 `G1` / 优先级 `P1`）
- **目标 PR / 合并提交**：PR `#1710` / `d4715f40d688d1f888e373792b24e08a8de2df0e`（合入提交 `d864a14710d27c18cd15daba055974b45aa8e138`，`2026-12-21T22:43:59Z`）
- **锁测清单**：`.eng/test-locks/locks-g1-buyer-pageview-beacon-tests.json`
- **评审作者**：`gemini:agy6`（独立异构于实现方 `gemini`）
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 规格与裁定符合度

- `apps/storefront-worker/src/buyer-pageview-beacon.ts` 新增本地第一方匿名汇总路由 `FIRST_PARTY_PAGEVIEW_BEACON_PATH = '/_api/beacon/pageview'`，并在 `apps/storefront-worker/src/api.ts`（第 1529–1538 行）、`index.ts`（第 9、66 行）与 `types.ts`（第 47 行）接线，默认关闭（`enabled !== true` 直接短路返回 `{ ok: true, counted: false, reason: 'disabled' }`）。
- 纯函数 `evaluateBuyerPageviewBeacon`（第 118–169 行）严格按失败关闭顺序过滤全部 6 类不计情形：`cross_origin`、`disabled`、`release_mismatch`、`self_test`（含 `selfTest`/`synthetic`/`isPreview`/`trafficKind` 及探针头）、`merchant_session`（含 `isMerchant`/`merchantSession`/商户头/`authorization` 及会话 Cookie 名匹配）、`bot_filtered`（含空 UA 与爬虫/无头浏览器正则）及 `consent_rejected` / `missing_consent`。
- 仅在同源、显式启用、无过滤命中且 `analyticsConsent` 为 `'granted'` / `true` 时向同域第一方 `runtime.growthOps.recordStorefrontVisit` 计数 1 次。

## 2. 多租户隔离与权限安全

- `handleFirstPartyPageviewBeacon` 强制仅允许 `POST` 方法（否则 405），并执行 `verifyBeaconSameOrigin`（校验 `sec-fetch-site` 与 `origin` 主机名及协议一致，跨域返回 403）。
- 通过 `runtime.adapters.edgeKv.resolveHost(hostname)` 解析当前站点 `route.tenantId` 与 `route.releaseId`，计数严格归属对应租户，未知站点返回 404。

## 3. 数据模型/事务与幂等性

- 不新增数据库表或持久化标识；`normalizeBeaconPathname` 剥离 `#hash` 与 `?query` 并截断至 256 字符。
- `sanitizeCountryCode` 仅保留合法两位大写 ISO 国家代码，拒绝任意脏数据注入。

## 4. 锁测覆盖率与实跑复核

- **锁测完整性校验**：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-g1-buyer-pageview-beacon-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- **本地实跑命令**：`./node_modules/.bin/vitest run --config /working_dir/c_87157b4c68a53637/vitest.xr.config.mjs apps/storefront-worker/tests/g1-buyer-pageview-beacon.test.ts`（工作区 `apps/storefront-worker` 未预建独立 `node_modules` 符号链接，通过临时解析配置直连本工作树 `HEAD` 源码执行）
- **实跑结果**：`Test Files 1 passed (1)`，`Tests 11 passed (11)`（耗时 `49ms`）。

## 5. 双语/Tokens v2/无外泄合规

- 向 `growthOps` 写入时固定传递匿名常量 `ANONYMOUS_FIRST_PARTY_UA = 'StorefrontFirstPartyAnonymous/1.0'`，真实买家 `User-Agent` 原文与 IP 绝不下传或落库。
- `MERCHANT_SESSION_COOKIE_PATTERN` 仅检测 Cookie 名称存在性，绝不读取、记录或回显 Cookie 值。
- 响应均带 `noindex: true`，零 `Set-Cookie`、零访客标识、零第三方网络请求。

## 6. 结论与余项分级

- **评审结论**：`APPROVED`
- **阻断项**：无。
- **非阻断观察项（低风险）**：第 129 行 `if (input.activeReleaseId && input.requestReleaseId && input.requestReleaseId !== input.activeReleaseId)` 在客户端省略 `releaseId` 时不会拦截。本地第一方沙盒场景下可接受；未来若需上线强版本绑定，建议将 `requestReleaseId` 提升为必填校验。
