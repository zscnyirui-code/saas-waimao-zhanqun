# PR #73 商户后台云端验收

- 日期：2026-12-09（UTC）
- 验收代码：`ac7db4a5e7ccba570d4f608433d5a14f01073946`
- 环境：临时隔离云工作区，PostgreSQL 18.7、pgvector 0.8.6，`TEST_DB=real`。应用连接使用测试登录角色，测试库独立创建并销毁。不是现有部署服务器或生产环境。
- 本分支初始化验证实跑 78 个迁移，最新为 `0980_fix_f3_autonomy_gates.sql`。

## 锁定的模块用例

| 模块 | 测试文件 | 通过 |
| --- | ---: | ---: |
| ADM-INQ 询盘 | 2 | 82 |
| ADM-CRM 客户 | 2 | 98 |
| ADM-QUOTE 报价 | 2 | 92 |
| ADM-PROD 产品 | 2 | 75 |
| ADM-FACT 事实 | 2 | 93 |
| ADM-ASSET 素材 | 2 | 100 |
| ADM-MKT 营销 | 2 | 136 |
| ADM-WALLET 钱包 | 2 | 77 |
| ADM-SET 设置 | 2 | 112 |
| 合计 | 18 | 865 |

九组各含原验收和预审回归测试。18 份测试源与分支锁清单的 SHA-256 均相符。真实 PostgreSQL 上 865 项通过，零失败、零跳过；PGlite 对照也通过 865 项。另行运行的商户后台 TypeScript 类型检查通过。

使用项目真库启动方式在同一个临时环境内启动 PostgreSQL 和执行前缀 `TEST_DB=real` 的测试。不使用生产连接串。工作区 Bash 中可按以下两组重跑（先提供该临时数据库对应的 `TEST_DATABASE_URL` 和 `TEST_APP_DATABASE_URL`）：

```sh
TEST_DB=real pnpm --filter @platform/admin exec vitest run --maxWorkers=2 tests/adm-{inq,crm,quote}-*.test.ts
TEST_DB=real pnpm --filter @platform/admin exec vitest run --maxWorkers=2 tests/adm-{prod,fact,asset,mkt,wallet,set}-*.test.ts
pnpm --filter @platform/admin typecheck
```

## Web 入口抽查

六个扩展模块以合成数据、PGlite 预览、默认 Next.js Turbopack 启动，走实际登录页面并维持正常会话。14 个受保护入口均返回 HTTP 200，页面 H1 符合预期，未呈现权限或数据库异常提示。[HTTP 检查明细](pr73-extended-http-2026-12-09.json)。

该检查只验证服务端登录及页面入口：不等于这 14 页已在真实 PostgreSQL 上逐页渲染，不覆盖浏览器视觉、客户端交互或真实社媒、支付、邮件和邀请等外部集成。未联系外部服务，也未写入外部测试服务器。

真实 PostgreSQL 上另用专用商户应用登录角色通过登录页访问 `/products`、`/facts`、`/assets`，三页均返回 200 且未显示错误。测试 Web 进程随后停止响应，因此这次试跑没有验证余下 11 处真库入口；不得把无响应当作产品断言失败。[真库 HTTP 检查明细](pr73-extended-http-real-2026-12-09.json)。

主链路另用 Chromium、默认 Next.js、真实 PostgreSQL 和专用商户登录角色：合成商户可以通过登录页进入 `/inquiries` 并看到预置的合成买家询盘。尝试打开详情前 Web 进程停止响应，没有取得客户详情或保存未发送报价的浏览器证据。没有通过外部门户提交询盘。模块级真库测试仍覆盖询盘、客户与报价服务行为；不得将其描述为完整浏览器端到端验收。询盘详情的可选报价快捷入口未接通，报价列表提供关联询盘的草稿入口（源码复核，未用浏览器走完）。 [主链路分项证据](pr73-core-evidence-2026-12-09.json)。

## 全仓门禁及发布边界

`test:migration-auditor` 可在单 worker 下复现 3 项失败（99 项通过）：锁定测试仍断言迁移总数为 72，当前分支为 78。数据库实际执行 78 项成功，不能据此把锁定门禁标绿。未改锁文件、已应用迁移和仓库门禁；应单独获批后把固定的历史基线与后续追加迁移分开校验。

全仓 `pnpm accept` 初跑 75/82。将 `VITEST_MAX_WORKERS` 设为 1 后，数据库、上线就绪、开源治理、商户后台全套这四步单独复跑 4/4 通过；不能把两轮的结果当作一次全仓绿灯。工程校验、链接、工作流和账本核验也单独复跑 4/4 通过。

剩余三步为 `test:migration-auditor`、`test:gates`、`gate:secrets`。后两步同因：密钥扫描将英、中翻译包中的六个普通状态或 Token 计价文案识别为疑似密钥。已核对这六项为界面文案，没有修改扫描器、规则或白名单。

未在项目现有测试服务器上部署或验证。未使用真实数据，未发送报价、收款、发邮件或发布内容。原分支保持草稿，本报告只交付可重复的测试证据，不代表可合并或可上线。
