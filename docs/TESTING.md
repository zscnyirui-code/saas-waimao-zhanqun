# 测试

依据：方案 J3（测试与质量门禁）、J2（多模型协作规程）、`CLAUDE.md` 第 4 节。本文件写**现在怎么跑、现在有什么**；还没有的层明确标出。

## 1. 三条规矩

1. **验收测试由不负责实现的 Agent 写，实现者不许改测试。**测试作者从规格出发写期望值；实现与规格不符时让测试失败并报告，不迁就实现。实现者认为测试有错，提出来由负责人裁定（裁定结果写回规格）。
2. **没有通过真实测试的功能不标“通过”。**证据用 `node tools/eng/cli.mjs test run --task <ID> --suite <名字> -- <命令>` 记录：它真的执行命令、保存输出、按退出码判定，不接受手填的结果。任务标 `passed` 时必须有认领之后的通过记录。
3. **写清在什么上面通过的。**只在进程内数据库上通过的，不写成“已在真实数据库验证”；沙盒假实现上通过的，不写成“真实集成”；联网才能做的检查连不上时报“没有验证”，不算通过。

## 2. 怎么跑

一条命令跑完全部必过项（工作区脚本检查、类型检查、规范检查、各包测试、工程状态系统测试与校验、门禁自测、许可闸门、密钥扫描、工程底座自检、文档相对链接和 Workflow 脚本检查）。报告写到 `.eng/runtime/accept/latest.md`。

```bash
pnpm accept                                  # 全部必过项；--only / --skip 选步骤（写错的步骤名报用法错误）
pnpm accept --with-audit                     # 另跑依赖漏洞扫描（要联网）：高危及以上的通告即不通过
pnpm accept --with-build                     # 另跑 apps/* 的构建（next build），默认不跑
```

判定规则见第 7 节。

单独跑某一层：

```bash
pnpm --filter @platform/admin run test       # GET /api/health 的成功和故障响应
pnpm --filter @platform/db run test          # 数据库层：默认 PGlite，驱动相关用例也覆盖内存桥
pnpm --filter @platform/core run test        # 领域共享结构
pnpm --filter @platform/sitespec run test    # 站点配置
pnpm test:eng                                # 工程状态系统（恢复、任务流转、并发）
pnpm test:gates                              # 质量门禁自身
pnpm lint                                    # 规范检查
pnpm gate:license && pnpm gate:secrets       # 许可闸门、密钥扫描
node tools/accept/dep-audit.mjs              # 依赖漏洞扫描（要联网）
node tools/accept/check-links.mjs           # 工程文档相对链接
```

要连真实 PostgreSQL 的（沙盒内连不了本机端口，需对这一条命令单独申请脱离沙盒）：

```bash
node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test
```

## 3. 各层现状

| 层（J3） | 现在有什么 | 状态 |
|---|---|---|
| 类型与静态检查 | 各包 `tsc`（严格模式）；Biome 规范检查；许可闸门；密钥扫描；依赖漏洞扫描 | 已有 |
| 单元测试 | `packages/core`（1123 项）、`packages/sitespec`（1481 项）、`packages/i18n`（7 项）、`packages/industry-packs`（25 项）、`packages/guards`（124 项）、`packages/ai-gateway`（138 项）、`packages/workflows`（22 项）、`packages/adapters`（38 项）、`packages/tenancy`（23 项）、`apps/parser`（18 项）、`packages/catalog-facts`（21 项）、`packages/site-engine`（28 项）、`packages/crm-inquiries`（24 项）、`packages/trade-payments`（21 项）、`packages/growth-ops`（22 项）、`packages/orchestration`（27 项）、`apps/storefront-worker`（22 项）、`packages/api-server`（23 项）、`apps/renderer`（20 项）、`packages/oss-governance`（18 项）、`packages/db-repositories`（双引擎 20 项）、`packages/scheduler`（18 项）、`packages/webhooks-and-channels`（19 项）、`packages/launch-readiness`（14 项） | 均遵循 J2-03 独立 TDD 编写并经 `lock-tests` 校验通过，详见 [验收记录](../ACCEPTANCE.md#22-工程底座) |
| 商户后台健康接口 | 用替身模拟数据库连接及事务，直接调用 `GET /api/health` 的处理器。覆盖租户和公开角色探测成功、连接失败及查询失败 | 4 项通过，已接入默认验收的 `test:admin`。[专项记录](../.eng/evidence/TR-000047.log) |
| 数据库测试 | 全库不变量、SQL 断言、数据访问层、驱动语义、迁移器、连接身份。覆盖 PGlite、内存桥和真实 PostgreSQL 18 | 基线已有三种引擎的验证记录。九组迁移及相应 SQL 断言已经写入，跨域整合与真实 PostgreSQL 全量通过待 FRZ-04 验证 |
| 工程状态系统 | 十二项恢复验收（R01–R12）、任务流转、Agent 与并发、崩溃注入、多模型协作规程（M-J2 9 项） | 已有（由独立 Agent / 协作者写） |
| 集成测试 | 纯后端跨包权限/跨租户访问、适配器契约、`CH-1..CH-7` 七条主链路端到端联调（`packages/orchestration` 27 项）、后台/运营台 HTTP 过程路由（`packages/api-server` 23 项）及买家边缘 Worker 与 Webhook 验签网关（`apps/storefront-worker` 22 项）均已全绿 | 已实现（`local` 档 `builtin`/`sandbox`） |
| 端到端测试 | 七条主链路：纯后端业务状态机与适配器联调已全绿（`packages/orchestration`）；用内置浏览器对着本机全套服务栈跑 UI 端到端待 `FRZ-09` 与 `FRZ-04` 完成后执行 | 纯后端已完成，浏览器端待 `FRZ-09` |
| 视觉回归 | 组件与主题的截图对比。FRZ-09 商户后台须留存桌面和移动端的 Figma 与浏览器截图对照 | 待验证 |
| 模型评估 | 各任务的评估集 | 未开始（要种子商户资料，见 `BLOCKERS.md`） |
| 攻击用例 | 提示注入、越权、恶意上传 | 部分：恶意 JSON、原型污染、脚本注入的结构层拦截已有 |
| 性能预算 | 示例站页面性能；后台关键接口 | 未开始 |

## 4. 数据库测试的三种引擎

| `TEST_DB` | 是什么 | 用途 |
|---|---|---|
| `pglite`（默认） | 进程内的 PGlite | 沙盒内，毫秒级，每个测试文件一个全新的库 |
| `bridge` | 同一个 PGlite，但走真实的 node-postgres 驱动与连接池 | 沙盒内覆盖线上那条驱动代码 |
| `real` | 真实 PostgreSQL 上的临时库 | 版本差异、真实连接行为；并发与锁只有它能验 |

三种引擎下，迁移都以不带超级权限的库所有者执行，应用事务都以登录角色执行。细节见 `docs/DATABASE.md` 第 5 节与 `docs/ADR/0002`。

## 5. 写测试的要求

- 每条测试都应该在“实现被改坏”时失败。新增安全或资金相关的逻辑时做变异实验：把那段逻辑弄坏，确认有测试变红。
- 不写恒真的断言；不把实现里的常量引进来再断言它等于自己。
- 断言写具体：错误要断言错误码或具体的报错文字，不要只断言“抛了错”——那样会因为别的原因通过。
- 涉及租户的功能必须有“用甲的身份访问乙的数据必须失败”的用例。
- 涉及外部回调或可能重放的写入，必须有“重放多次只生效一次”的用例。
- 涉及并发的保证（不透支、不重复认领）在真实库上测，不能只在单连接的进程内库上测。
- 测试自己造数据，不依赖别的测试留下的状态；临时目录用完清理。

## 6. 证据与追踪

- 每次 `test run` 生成一条 `TR-编号` 记录和 `.eng/evidence/TR-编号.log`，随检查点入库。
- 需求追踪矩阵 `docs/TRACEABILITY.md` 由工程状态生成：每个功能点对应的任务、代码、测试、证据。
- `node tools/eng/cli.mjs audit` 核对状态记录与实际是否一致：标了“通过”却没有有效证据的任务会被报出来。

## 7. 统一验收与各门禁的判定规则

脚本都在 `tools/accept/`，自测在 `tools/accept/tests/`（`pnpm test:gates`）。门禁只读项目，不改工程状态；报告只写不入库的 `.eng/runtime/`。

**统一验收（`run.mjs`）**

- 已选的必过项全部通过且至少跑了一项必过检查时，命令返回成功。完整验收还需确认报告的 `skipped_required` 为空。
- `--with-audit`、`--with-build` 显式要的步骤都是必过项。依赖漏洞扫描有高危及以上的通告即不通过；没能完成扫描（离线）记为 `unverified`（没有验证），同样不算通过；中低危通告写进报告的 `advisory`，不算失败。
- 工作区里每个包（`apps/*`、`packages/*`）都要提供 `typecheck` 或 `test` 脚本。两者都缺且包的 `package.json` 未声明 `"acceptance": { "exempt": "<理由>" }` 时，`workspace:scripts` 检查失败。只缺一项时，报告会列出包名，并跳过该项。`apps/admin` 的类型检查和测试都随默认验收运行，构建使用 `--with-build`。
- 各包的 `test:<包>` 步骤执行包自己 `package.json` 里的 `test` 脚本，和 `build:<应用>` 一样用 `/bin/sh -c <脚本>`，PATH 依次是包的 `node_modules/.bin`、根目录的 `node_modules/.bin`、原 PATH。脚本里的环境变量前缀照样生效，所以 `pnpm --filter <包> run test` 跑不通时，统一验收也会失败（FRZ-08；以前直接调 vitest，绕过了脚本）。类型检查仍直接调 `tsc -p tsconfig.json --noEmit`。

**工程底座自检（`check-engineering.mjs`）**：会话 Hook 不在项目本身上执行。每条命令都在临时目录里一次性的最小项目上执行（`eng init` 建出状态，`--root` 与 `CLAUDE_PROJECT_DIR` 都指向它），去掉末尾吞输出、吞退出码的 `>/dev/null 2>&1 || true` 再判定：退出码必须为 0；SessionStart 要有“[工程状态]”提示、3 秒内返回、只读，事件日志损坏时也照样退出 0、只读；PreCompact、Stop、SessionEnd 都要有保存检查点的命令，在新项目上第一次执行必须写出一个检查点，`checkpoint save` 紧接着再执行一次（什么都没变）必须报告“没有变化”、不写新检查点。命令里写死项目绝对路径的不执行，直接报问题。

**密钥扫描（`secret-scan.mjs`）**

- 有固定格式的密钥（私钥、AWS、GitHub、Slack、Stripe、Anthropic、OpenAI、Google、JWT）、连接串里的口令、请求头里的 Bearer 令牌都报。
- 键名以 password、passwd、pass、pwd、secret、token、api_key、access_key 等结尾的赋值（`existingSecret`、`from_secret` 这类指向现成密钥对象的键除外，值是对象的名字，按高熵规则判断），不看值的长短和熵：`admin`、`root`、`12345`、`password`、`dev_password` 都报；带引号的值里有空白或中文也照样报（`"P@ss w0rd 2024"`、`"密码Abc12345"`）。源代码里只认引号里的字面量，配置类文件里不带引号的值也算。放过的只有：
  - 明显的占位值：空串、xxx、`****`、`...`、changeme 一类的词、example…、your…、`<…>`；
  - 引用：`${…}`、`$(…)`、`{{…}}`、`$大写环境变量名`、`%NAME%`、`%(name)s` 不论带不带引号；`$小写名字` 只在不带引号时算（带引号的 `"$ecret2024"` 是字面量）；以小写字母开头的带点路径（`secrets.x`），不带引号时大写开头的也算；
  - 类型名（`string`、`number` 等，类型标注、字段说明、接口文档的示例值）；
  - 说明文字：值里只有中文等非 ASCII 文字、没有一个 ASCII 字母或数字（`password=口令`）；
  - 不带引号时的结构写法：空值后面的注释、`/` 开头的路径、`{` `[` 开头的对象与数组、带括号的函数调用、YAML 的布尔值与空值（yes、no、on、off、`~`）、块标量开头（`|` `>`，下面几行的值看不到）、别名（`*name`）、后面跟着参数的标签（`!vault |`）。带引号的值以 `!` `{` 开头或带括号的都是字面量，以 `$` `%` 开头的只有上一条列出的引用写法才放过（`"!QAZ2wsx"`、`"$ecret2024"`、`"%Secret123"`、`"abc(123)Z"` 都报）；
  - 只在测试路径（`tests/`、`__tests__/`、`fixtures/`、`*.test.*`）里：以 test 开头的、带标记词的（secret、token、fake、口令、密钥等）、纯小写单词的、短于 6 个字符的、同一字符连写 5 次以上的、值就是 password 一类字样的、值是某个密钥名字的（如 `pg_edge_password`）。

  界面文案、密钥的名字这类确认的误报（例如 `{ password: 'Password' }`、`secret: 'pg_edge_password'`）在行尾加 `secret-scan:allow`。
- `.env` 与 `.env.*`（`.env.example` 除外）里任何非空的值都报。
- 超过 4000 字符的长行分块扫描，不跳过。二进制文件和超过 2MB 的文件按文件名判断：是密钥类文件（`tools/eng/lib/secret-paths.mjs`）就报。
- 误报：在那一行行尾加 `secret-scan:allow` 并写明原因；整个文件只能放进 `tools/accept/secret-scan.allow.json`，写明原因（只在 Git 模式下生效），而且只放两类：全是测试假值又没法逐行标注的文件；别的小组正在改、暂时没法逐行标注的确认误报（临时，写明由谁逐行标注后删掉）。

**许可闸门（`license-gate.mjs`）**：SPDX 表达式里 `WITH` 后面只认已知的放宽例外（LLVM-exception、Classpath-exception-2.0、GCC-exception-3.1 等），按主许可算；`WITH Commons-Clause` 这类限制性附加条款判禁用，不能豁免；认不出来的例外要核对后加进清单或写豁免。本工作区自己的包（按路径判断）不过闸门；已安装的第三方包即使写了 `private: true` 也照常检查。`license` 字段的旧写法（对象、数组、`licenses` 数组）都认。豁免可以写 `version`，只对那个版本有效。

**Workflow 脚本检查（`check-workflows.mjs`）**：先去掉注释，把字符串和正则字面量的内容换成空格（模板字符串 `${…}` 里的仍是代码），再找会破坏续跑的非确定写法：`Date.now`（含空格、方括号写法、不带括号的引用）、`Date()`、不带参数或不带括号的 `new Date`、`Math.random`、`performance.now`、`crypto.randomUUID`、`crypto.getRandomValues`。每个 `agent()` 调用都要显式写 `model` 与 `effort`（经 `OPTS` 传入的也认）；`model` 不能写档位别名（`CLAUDE.md` 第 5 节）。
