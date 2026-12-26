# 独立交叉评审报告：J4-LOCAL-CONTROL-HOSTS

- **评审任务 ID**：`XR-J4-LOCAL-CONTROL-HOSTS`
- **原任务 ID**：`J4-LOCAL-CONTROL-HOSTS`（锁测清单 `.eng/test-locks/J4-LOCAL-CONTROL-HOSTS-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-22`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅本地集群入口（`packages/local-server/src/index.ts` 中 `createLocalPlatformCluster`）对 `adminHost`、`opsHost`、`wwwHost`、`webhookHost` 四个控制面主机名在启动期执行的规范化、判空与唯一性去重守卫实现及锁定验收测试：
- `packages/local-server/src/index.ts`
- `packages/local-server/tests/j4-local-control-hosts.test.ts`
- `.eng/test-locks/J4-LOCAL-CONTROL-HOSTS-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/J4-LOCAL-CONTROL-HOSTS-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/local-server exec vitest run tests/j4-local-control-hosts.test.ts` → `1 passed (1)`、`28 passed (28)`（187ms）

## 2. 六维必查项核验

### 租户隔离
在集群初始化前置校验阶段即保证 `admin`、`ops`、`www`、`webhook` 四个控制面主机完全互斥，防止任一覆盖配置（含大小写、首尾空格、末尾多句点规范化后）与另一控制面覆盖值或默认主机重合导致路由混淆或越界分流。

### 权限矩阵
默认四主机与合法规范化覆盖四主机均精确路由至对应入口：无鉴权访问 `admin` 返回 `403`、`ops` 根路径返回 `404 not_found`、`www/en` 返回 `200 text/html`、`webhook` GET 请求返回 `405 invalid_input`，四端安全边界严格分离。

### 幂等性
任意两两控制面主机组合（6 组双向共 12 项）及 4 项主机 × 3 类空值（`''`、空白符、纯句点）共 12 项均确定抛出 `AppError('precondition_failed')`；且主机冲突校验发生在读取懒加载 `deps.runtime` 之前（`readRuntime` 零调用），避免无效初始化副作用。

### 错误处理
严格保持错误优先级：生产构建（`NODE_ENV=production`）缺少 `APP_PROFILE` 时优先抛出包含 `APP_PROFILE` 的原档位守卫错误，不被主机冲突错误掩盖。

### 敏感数据
控制面主机冲突与覆盖默认主机拒绝时的错误消息均不回显调用方传入的主机名或默认主机字符串，同时测试拦截全局 `fetch` 确认零外网请求。

### 规格逐条对照
逐条核对 J4-LOCAL-CONTROL-HOSTS 四控制面启动规范化、判空、两两去重、防覆盖默认值、先于 `runtime` 惰性求值、生产缺失 `APP_PROFILE` 优先级保留及默认/自定义合法主机四端路由回归全部要求，28 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
