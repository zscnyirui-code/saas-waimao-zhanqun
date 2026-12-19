# 交叉评审报告：XR-J4-ADMIN-STAGED-ARTIFACT-BUILD · 隔离目录构建候选后台并保留上一版可启动产物

- 评审任务：`XR-J4-ADMIN-STAGED-ARTIFACT-BUILD`
- 任务编号：`J4-ADMIN-STAGED-ARTIFACT-BUILD`（Wave 4 P1，PR #1171，合并提交 `253602e763c1bd9a8540fe4ae448a537e23c1111`，实现分支 `agent/dot1-j4-admin-staged-artifact-build`）
- 实现作者（actor）：`gemini-dot1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `dot1` 异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-j4-admin-staged-artifact-build`）执行，逐行复核 PR #1171（合并提交 `253602e7`）的全部变更：

1. `packages/launch-readiness/src/stage-admin-build.ts`（158 行）：离线隔离目录构建与清单回执签发脚本；
2. `docs/engineering/runbooks/J4-admin-staged-artifact-build.md`（32 行）：隔离构建与回退说明手册；
3. `packages/launch-readiness/tests/j4-admin-staged-artifact-build.test.ts`（238 行，13 组验收测试）与 `.eng/test-locks/J4-ADMIN-STAGED-ARTIFACT-BUILD-tests.json`。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：纯离线发布准备工具，严禁读取生产数据库或租户业务数据；构建前显式拒绝候选目录内的 `.env`、`.env.local`、`.env.production`、`.env.production.local`，并以受控最小环境变量（`APP_PROFILE=local`、`NODE_ENV=production`）运行。
- [x] **权限矩阵**：通过 `spawn(process.execPath, [executable, 'build'])` 与 `execFile` 直接调用已校验真实路径的二进制，零 Shell 拼接（免疫命令注入）；新建候选 `.next` 采用 `mkdirSync(artifact, { mode: 0o700 })` 独占权限。
- [x] **幂等性**：严禁复用、覆盖或清理已有构建目录，重复调用或中断后二次调用对同一目录直接失败关闭；`previous` 与 `candidate` 严格校验互不包含、无符号链接别名，确保旧版可启动产物绝对不被破坏。
- [x] **错误处理**：默认失败关闭（fail-closed）。校验 Linux 平台、40 位非全零提交哈希、旧版合法 `BUILD_ID`、未发布标记 `.deployed-commit`；中断信号（`SIGINT`/`SIGTERM`/`SIGHUP`）向独立进程组（`-child.pid`）发 `SIGTERM` 并在 3 秒后升级 `SIGKILL`；`prepareInventory` 强制校验 `realpathSync.native`、`nlink === 1`、总条目 `<=10,000`、单文件 `<=32MB`、总量 `<=512MB` 及必需 JSON 可解析为对象；`finally` 仅清理本次临时清单拷贝目录；异常输出固定中文提示不泄露宿主机路径或堆栈。
- [x] **敏感数据**：不打印子进程输出或环境变量，无真实密钥或租户数据，`secret-scan` 0 命中。
- [x] **规格逐条对照**：完整满足 J4 隔离目录构建、保留上一版可启动产物与清单回执核验要求；测试锁 SHA-256 核验通过且 13/13 用例实测全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/launch-readiness/src/stage-admin-build.ts:151-157` | 顶层 `catch` 统一吞掉具体失败原因仅输出固定中文提示，利于防路径泄露，但运维排障时需自行比对输入参数与产物目录；保留静默安全策略的同时可在后续按需提供脱敏错误分类码。 | 读代码核验 | 非阻塞 |
| 低（观察 O-02） | `packages/launch-readiness/src/stage-admin-build.ts:116-118` | 已拦截 `.env` / `.env.local` / `.env.production` / `.env.production.local`，若未来引入 `.env.staging` 等自定义环境文件可同步纳入拒绝清单。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 合并提交核查：`git show --stat 253602e7` → 5 个文件变更（`+456`）
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/J4-ADMIN-STAGED-ARTIFACT-BUILD-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定验收测试（主仓实跑）：`pnpm --filter @platform/launch-readiness exec vitest run tests/j4-admin-staged-artifact-build.test.ts` → `Test Files 1 passed (1)`，`Tests 13 passed (13)`（`4552ms`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/J4-ADMIN-STAGED-ARTIFACT-BUILD-cross-review.md` → `ok: true`
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → `0` 处疑似密钥
