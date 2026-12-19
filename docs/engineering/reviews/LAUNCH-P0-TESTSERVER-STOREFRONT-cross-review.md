# 交叉评审报告：XR-LAUNCH-P0-TESTSERVER-STOREFRONT · 测试服买家站运行入口、B-017 启动守卫与双端健康探针

- 评审任务：`XR-LAUNCH-P0-TESTSERVER-STOREFRONT`
- 被评审任务：`LAUNCH-P0-TESTSERVER-STOREFRONT`（PR #1218，合并提交 `e65c137d743d9aefe3a4b4dd5bf680d7865aa794`，分支 `agent/swarm-c-launch-p0-testserver-storefront`）
- 实现作者：`swarm`
- 评审作者：`gemini-agy4`
- 评审结论：`CHANGES_REQUESTED`
- 评审日期：2026-12-15

## 一、评审范围与证据基线

本次独立交叉评审由非 `swarm` 异体工位 `gemini:agy4`（子代理 w3）执行，完整逐行审计 PR #1218 全量 9 个变更文件（`+1837 / -8`）：

- 静态发布原子落盘器：`apps/renderer/src/release-writer.ts`（296 行）与导出入口 `apps/renderer/src/index.ts`；
- 买家站 B-017 启动守卫与多租户 Node HTTP 运行时：`apps/storefront-worker/src/boot-guard.ts`（51 行）、`apps/storefront-worker/src/server-runtime.ts`（466 行）、`apps/storefront-worker/src/serve.ts`（166 行）；
- 双端健康探针与同版买家页冒烟校验器：`apps/storefront-worker/src/health-probe.ts`（318 行）；
- 锁定验收测试与锁清单：`apps/storefront-worker/tests/launch-p0-testserver-storefront.test.ts`（640 行）与 `.eng/test-locks/locks-launch-p0-testserver-storefront-tests.json`；
- 跨模块联调对照：`apps/storefront-worker/src/{index,http,api,webhook}.ts`、`packages/site-engine/src/edge-serving.ts`、`packages/orchestration/src/index.ts`、`packages/adapters/src/{index,guards,external-sandbox-adapters}.ts`、`packages/migration-auditor/src/env-and-release.ts`、`packages/db/src/{connect,client}.ts` 及 `apps/admin/src/server/merchant-site-compile.ts`。

## 二、专项安全审计（四项重点深度复核）

### 1. 软链穿越防护（Symlink / Path Traversal）
- **路径边界与前缀碰撞防护（通过）**：`apps/renderer/src/release-writer.ts:72-105` 的 `assertSafeStaticRootPath` 使用 `path.resolve` 规范化路径后，严格按 `resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(\`${resolvedRoot}${path.sep}\`)` 校验前缀边界，显式强制尾路径分隔符 `path.sep`，消除了 `/srv/static-evil` 与 `/srv/static` 的前缀碰撞风险。
- **根符号链接、子目录符号链接与悬空符号链接（通过）**：对 `resolvedRoot` 及相对路径 `rel.split(path.sep)` 的每一级目录与目标叶子文件逐段执行 `lstat`（不跟随符号链接）。即使目标为指向外部不存在文件的悬空符号链接（dangling symlink），`lstat` 仍返回符号链接元数据并被 `isSymbolicLink()` 捕获，立即抛出 `AppError('precondition_failed')`。`writeAtomicFile`（`release-writer.ts:107-115`）在 `mkdir` 前后与临时文件 `.tmp-<uuid>` 写入前三次复核路径，最后通过 POSIX `rename` 原子替换目标项并最晚切换 `routes/<encodeURIComponent(hostname)>.json`。
- **URL 双编码、空字节与反斜杠逃逸（通过）**：编译期 `normalizeArtifactRelPath`（`release-writer.ts:117-127`）拒绝 `\0`、`\`、空段、`.` 与 `..`；运行期 `edge-serving.ts:72-96` 单次 `decodeURIComponent` 后拒绝 `\0`、`\`、`.`、`..`（非法编码返回 `400`），而 `createReadOnlyDiskStorage`（`server-runtime.ts:87-115`）不再二次 URL 解码，且读写磁盘前再次调用 `assertSafeStaticRootPath`，双编码 `%252e%252e` 无法逃逸出 `STOREFRONT_STATIC_ROOT`。

### 2. Host 校验与可信代理边界
- **转发头剥离与未匹配 Host 失败关闭（通过）**：`toLiveFetchRequest`（`server-runtime.ts:272-299`）无条件丢弃客户端伪造的全部 `cf-*`、`x-forwarded-*`（含 `X-Forwarded-Host`、`X-Forwarded-For`）与 `x-real-ip` 请求头，仅从 `req.socket.remoteAddress` 注入 `cf-connecting-ip`，并仅采信经 `extractValidatedHostHeader` 校验的单一 `Host` 头；`normalizeHostname`（`http.ts:23-39`）剥离端口、统一小写并去除末尾点号。未注册域名、空 Host 或内网 IP 访问买家页面及业务接口时，`diskEdgeKv.resolveHost` 未命中 `routes/<host>.json` 均失败关闭返回 `404`；管理控制面域名 `ADMIN_CONTROL_PLANE_DOMAIN` 在 `index.ts:33` 严格拦截返回 `403`。
- **边界缺陷（低危 2 项，详见发现清单 L1、L2）**：
  1. `VALID_HOST_HEADER_RE`（`server-runtime.ts:31`）允许 `:99999` 等大于 `65535` 的端口及 `[::1::1]` 等畸形 IPv6 字面量通过正则，随后在 `server-runtime.ts:293` 触发 `new URL(...)` 抛原生 `TypeError: Invalid URL`，因未标记 `{ status: 400 }` 被 `server-runtime.ts:435` 兜底归类为 **HTTP `500`**（实测复现）；同时 `server-runtime.ts:290` 仅检查 `!rawUrl.startsWith('/')`，未拦截 `GET //evil.example/_api/health` 这类协议相对（scheme-relative）请求行，`new URL(rawUrl, ...)` 会将 `evil.example` 解析为 authority 并静默重写 `pathname` 为 `/_api/health`（实测返回 `200` 而非 `400`）。
  2. `server-runtime.ts:414-415` 在 `/_api/health` 分支手动用 `split(':', 1)[0].trim().toLowerCase()` 比对 `adminControlPlaneDomain`，未像 `index.ts:30` 那样复用 `normalizeHostname` 去除 FQDN 尾点（如 `Host: admin.neutral-host.test.` 在 `/_api/health` 会绕过 `403` 返回 `200`）。

### 3. B-017 失败关闭（Fail-Closed）启动守卫
- **入口配置校验（通过）**：`boot-guard.ts:14-50` 直接绑定唯一真源 `infra/environments/environments.json` 与 `productionProfileProblem` / `assertBootEnvironmentFromConfig`，对 `NODE_ENV=production` 未设或空白 `APP_PROFILE`、`staging`/`production` 未显式设 `ADAPTER_MODE=live`、未知 `APP_PROFILE`（如 `prod`、`Staging`）一律抛 `AppError('precondition_failed')` 并拒绝启动；`startStorefrontServer`（`server-runtime.ts:339-345`）在缺失 `STOREFRONT_STATIC_ROOT` 且无显式 `runtime` 时拒绝回退内置演示站点。
- **阻断缺陷（中危 M1，详见发现清单 M1）**：`createStaticRootStorefrontRuntime`（`server-runtime.ts:173-186`）在完成 `siteSigningKey` 派生后，**临时将全局 `process.env.APP_PROFILE` 强行篡改为 `'local'`** 调用 `createPlatformBackendRuntime({ now: opts.now })`，且**未将 `opts.signingSecret` / `opts.env.PLATFORM_SIGNING_SECRET` 同步传给 `createPlatformBackendRuntime()`**，导致两项实质性 B-017 / ADR-0003 安全绕过：
  1. **公开开发签名种子回退（实测复现）**：当通过 `startStorefrontServer({ env, signingSecret })` 参数注入 `staging`/`production` 环境与密钥（而宿主 `process.env.PLATFORM_SIGNING_SECRET` 未设置或不同）时，`createPlatformBackendRuntime()` 在 `APP_PROFILE='local'` 下读取到空的 `process.env.PLATFORM_SIGNING_SECRET`，使 `baseRuntime.adapters.payment` 与 `baseRuntime.tradePayments` 静默回退到公开种子 `'local-dev-hmac-seed'` 与 `'local-trade-hmac-seed'`。**实测在 `APP_PROFILE=staging` + `ADAPTER_MODE=live` 下向 `POST /webhooks/payment` 发送用公开种子 `'local-dev-hmac-seed'` 伪造签名的请求直接通过 HMAC 验签（进入业务查单返回 `404`），而用真实配置的 `PLATFORM_SIGNING_SECRET` 签名的合法回调反而被 `403 支付回调签名校验失败` 拒绝！**
  2. **`APP_PROFILE=production` 绕过 ADR-0003 沙盒禁令**：即便宿主 `process.env.PLATFORM_SIGNING_SECRET` 已设置，强制 `process.env.APP_PROFILE = 'local'` 仍直接绕过了 `@platform/adapters` 的 `assertSandboxAllowed('production', ...)`（`packages/adapters/src/guards.ts:48-52`），使 `APP_PROFILE=production` 得以挂载 `createSandboxTurnstileAdapter`（在 `POST /_api/inquiry` 表单通道接受除 `'fail-bot-token'` 外的任意非空字符串落入真库 `pgEdge`）与内存沙盒支付/会话底座，违背 `boot-guard.ts:5`“严禁启用沙盒适配器”承诺。

### 4. `pgEdge`（`DB_ENTRY=edge` / `app_public`）探库健康检查
- **真实探库与零凭据回显（通过）**：`connectFromEnv({ entry: 'edge' })`（`packages/db/src/connect.ts:209-233`）启动即调用 `assertAppIdentity` 校验登录角色仅具备 `app_public` 切换权、无 `rolbypassrls`/超级用户/直接表权限且 `row_security=on`。`handleHealthWithOptionalDb`（`server-runtime.ts:389-407`）在配置 `pgEdge` 时真实执行 `pgEdge.edgeDb.asPublic({ tenantId: PROBE_TENANT_UUID }, (tx) => tx.query('SELECT 1 AS ok'))`；数据库异常或断连时返回 HTTP `503` 与固定脱敏载荷 `{ ok: false, service: 'storefront-worker', profile, db: 'down' }`（带 `Cache-Control: no-store` 与 `X-Robots-Tag: noindex, nofollow`），绝不向公网泄露 `DATABASE_URL`、口令或内部堆栈。`health-probe.ts` 在未注入自定义 `fetchImpl` 时使用 `node:http` / `node:https` 显式保留买家域名 `Host` 头（规避 Node 22 Undici `fetch` 剥离 forbidden `Host` 头导致的本机回环假 404），同时校验双端 `200`、`ok === true`、`x-content-type-options: nosniff`、零 `Set-Cookie` 及页面内容标记/SHA-256 摘要。
- **资源生命周期观察（低危 L3）**：`startStorefrontServer` 在 `connectEdgeDbFromEnv: true` 自建 `edgeDb` 连接池时，`close()` 及 `server.listen` 异常路径未调用 `edgeDb.close()` 释放连接池。

## 三、必查六维清单（J2-04）

- [x] **租户隔离**：静态对象读取 `createReadOnlyDiskStorage`（`server-runtime.ts:101-102`）强制校验磁盘 `.__meta__.json` 中 `parsedMeta.tenantId === input.tenantId`，不匹配即返回 `null`；域名路由仅按经校验的 `Host` 头读取 `routes/<encodeURIComponent(host)>.json`，绝不信任请求体或查询串中的 `tenantId`；数据库入口固定 `entry: 'edge'`（`app_public` 最小权限角色 + 强制 RLS）。
- [ ] **权限矩阵**：控制面域名 `ADMIN_CONTROL_PLANE_DOMAIN` 严格返回 `403`（仅 `/_api/health` 存在尾点规范化微小差异 L2），静态页仅放行 `GET`/`HEAD`（其余返回 `405`），客户端 `Cookie`/`Authorization` 在进入 `siteEngine` 前被剥离（`index.ts:81`）；但 `createStaticRootStorefrontRuntime`（`server-runtime.ts:177`）篡改 `process.env.APP_PROFILE = 'local'` 绕过了 `APP_PROFILE=production` 档位的 ADR-0003 沙盒适配器禁令与签名密钥边界（M1），需修复后闭环。
- [x] **幂等性**：`writeCompiledReleaseToStaticRoot` 采用确定性排序写入全部 `objects/` 与 `releases/<tenantId>/<releaseId>.manifest.json`（均经 `.tmp-<uuid>` -> `rename` 原子替换），最后原子切换 `routes/<hostname>.json`；重复写入同一或新版本均幂等且免重启热生效。
- [ ] **错误处理**：启动守卫、静态目录缺失/软链、无 `pgEdge` 时的 `staging`/`production` `/_api/inquiry`（`503`）及双健康探针均符合失败关闭（fail-closed）；但 `createStaticRootStorefrontRuntime` 对 `baseRuntime` 的 `APP_PROFILE='local'` 覆盖导致参数传入密钥时静默降级为公开种子而非失败关闭（M1），且超范围端口/畸形 URL 在 `toLiveFetchRequest` 抛未分类异常落入 `500` 而非 `400`（L1）。
- [x] **敏感数据**：响应统一注入 `SECURITY_HEADERS`（CSP、HSTS、`nosniff`、`Referrer-Policy`、`Permissions-Policy`），并在 `buildSafeResponseHeaders` 与 `writeNodeResponse` 双重剥离 `Set-Cookie`；`/_api/health` 断库 `503` 与 `writeEarlyError` 零凭据、零连接串、零堆栈回显；锁定测试已使用合成占位密钥与合成商户事实，符合 J2-08 与 `gate:secrets`。
- [ ] **规格逐条对照**：对照 `docs/spec/modules/J4-环境与发布.md`、`docs/spec/modules/C7-买家站点渲染与托管.md`（C7-02..C7-06、C7-09、C7-12）及 `BLOCKERS.md`（B-017、B-024）：未触碰受保护的 `infra/deploy/`（已由总控登记 B-024），未篡改任何既有锁测，`.eng/test-locks/locks-launch-p0-testserver-storefront-tests.json` SHA-256 指纹校验通过；惟 B-017“拒绝退回 `local` 公开签名种子与沙盒适配器”在 `server-runtime.ts:173-186` 存在 M1 缺口，故裁定 `CHANGES_REQUESTED` 并登记 P0 修复单 `FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY`。

## 四、发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中（M1 · 阻断） | `apps/storefront-worker/src/server-runtime.ts:165-186` | `createStaticRootStorefrontRuntime` 临时覆写全局 `process.env.APP_PROFILE = 'local'` 调用 `createPlatformBackendRuntime()` 且未透传 `opts.signingSecret` / `opts.env.PLATFORM_SIGNING_SECRET`：① 当通过函数参数注入环境/密钥（宿主 `process.env.PLATFORM_SIGNING_SECRET` 未设）时，`baseRuntime.adapters.payment` 与 `tradePayments` 静默退回公开开发种子 `'local-dev-hmac-seed'` / `'local-trade-hmac-seed'`，实测 `staging` + `ADAPTER_MODE=live` 下用公开种子伪造的 `POST /webhooks/payment` 签名通过验签，而真实配置密钥签名反被 `403` 拒绝；② 在 `APP_PROFILE=production` 下直接绕过 ADR-0003 `assertSandboxAllowed`，放行沙盒 Turnstile（表单询盘任意非空 token 通过验证）与内存编排底座。 | Node 22 实测复现 + 逐行读代码 | 待修复（已登记 P0 任务 `FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY`） |
| 低（L1） | `apps/storefront-worker/src/server-runtime.ts:31, 260-270, 289-294, 434-440` | ① `VALID_HOST_HEADER_RE` 放行 `:99999` 等超界端口与畸形 IPv6，在 `new URL(...)` 抛无 `status` 的 `TypeError` 导致返回 `500 Internal error` 而非 `400 Bad Request`（污染 5xx 告警指标）；② `!rawUrl.startsWith('/')` 未拦截 `GET //evil.example/_api/health` 协议相对请求行，`new URL` 将首段当作 authority 并重写路径为 `/_api/health` 返回 `200`。 | Node 22 实测复现 | 并入 `FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY` 一并收敛 |
| 低（L2） | `apps/storefront-worker/src/server-runtime.ts:413-418` | `/_api/health` 控制面域名判断使用 `split(':', 1)[0].trim().toLowerCase()`，未复用 `./http.ts` 的 `normalizeHostname` 剥离末尾 FQDN 点号（`Host: admin.neutral-host.test.` 在 `/_api/health` 返回 `200` 而非 `403`）。 | 读代码推断 | 并入 `FIX-LAUNCH-P0-TESTSERVER-STOREFRONT-B017-KEY` 一并收敛 |
| 低（L3） | `apps/storefront-worker/src/server-runtime.ts:210-228, 374-377, 444-464` | ① `connectEdgeDbFromEnv: true` 内部创建的 `edgeDb` 连接池在 `server.listen` 抛错或调用 `close()` 时未调用 `edgeDb.close()` 回收；② 后台 `merchant-site-compile.ts` 直接落盘 `STOREFRONT_STATIC_ROOT` 时暂未写出 `.manifest.json`（网关可正常 `200` 服务静态页并保守按 `T0` 加 `noindex`，后续可在后台发版器补齐 manifest 同步 `T1+` 与冻结态）。 | 读代码跨模块核对 | ① 并入修复单收敛；② 非阻塞记录 |

## 五、核验命令记录

- 锁定测试指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-p0-testserver-storefront-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`（SHA-256 `e19dd865d7ce7d1be0580674c8d02199b04c87db3fe058f02d205785a4696d63` 完全一致）
  - 全仓锁测巡检：`for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests "$f" >/dev/null || exit 1; done` → 全部通过
- 类型检查（Typecheck）：
  - `pnpm --filter @platform/renderer typecheck` → `tsc -p tsconfig.json` 0 错误通过
  - `pnpm --filter @platform/storefront-worker typecheck` → `tsc -p tsconfig.json` 0 错误通过
- 锁定测试与关联包全量实测：
  - `pnpm exec vitest run apps/storefront-worker/tests/launch-p0-testserver-storefront.test.ts` → `1 passed (1)`，`3 passed (3)`，耗时 `2.69s`（用例执行 `403ms`）
  - `pnpm --filter @platform/storefront-worker test` → `68 passed (68)`，`242 passed (242)`，耗时 `61.39s`
  - `pnpm --filter @platform/renderer test` → `35 passed (35)`，`385 passed (385)`，耗时 `15.97s`（含 `fu-frz09a-symlink.test.ts` 11/11 通过）
- 漏洞实测探针（内存态 Node 22 脚本，未修改工作区任何文件）：
  - 验证 `startStorefrontServer` 参数注入 `staging` + `ADAPTER_MODE=live` + `PLATFORM_SIGNING_SECRET` + `WEBHOOK_API_DOMAIN` 时，公开种子 `'local-dev-hmac-seed'` 伪造回调返回 `404`（验签放行）、真实配置密钥签名返回 `403`（验签拒绝）；`Host: alpha.sites.neutral-host.test:99999` 返回 `500`；`GET //evil.example/_api/health` 返回 `200`。
- 交叉评审报告结构与门禁核验：
  - `node tools/eng/collab.mjs verify-review docs/engineering/reviews/LAUNCH-P0-TESTSERVER-STOREFRONT-cross-review.md`
  - `pnpm lint`、`pnpm format:check`、`pnpm gate:secrets`
