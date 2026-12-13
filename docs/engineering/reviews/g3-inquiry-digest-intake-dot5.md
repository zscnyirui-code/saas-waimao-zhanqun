# 买家站首条社媒询盘已进收件箱，经营周报仍显示零条

2026-12-13 · dot5 · `G3-INQUIRY-DIGEST-INTAKE-DOT5` · 基线 `e7c51e57288fbac9d274ba09006688991c70a4be`

**本地复现，尚未修复。** 同一商户、同一帖子的一次访问和一条有效询盘，周报只记了访问。首次提交后即可观察到漏计，不用等补充或重放。收件箱已经保存帖子编号，此问题与 UTM 来源和落地路径的保存无关。

## 复现与读数

在 `packages/local-server` 使用 Node 24.24.0、`APP_PROFILE=local`、`NODE_ENV=test`、`PLATFORM_DB_ONLY_RANGE=0001-0006` 的独立进程。通过 [createLocalPlatformCluster](../../../packages/local-server/src/index.ts) 的 `cluster.fetch` 请求零端口路由，不直接调用统计写入方法。每一步先读所有者的 `inquiries.list`，再读同一会话的 `analytics.weeklyDigest`，共五轮，两端均返回 200。

| 操作 | 买家端响应 | 收件箱行数 / 该行提交数 | 总访问 / 社媒访问 | 总询盘 / 社媒询盘 | 转化率（基点） |
|---|---|---:|---:|---:|---:|
| 本地首页可读 | 200 | 0 / 不适用 | 0 / 0 | 0 / 0 | 0 |
| 浏览上报 | 200，计入 | 0 / 不适用 | 1 / 1 | 0 / 0 | 0 |
| 首次提交 | 201，非重放 | 1 / 1 | 1 / 1 | 0 / 0 | 0 |
| 同键重放 | 200，已去重 | 1 / 1 | 1 / 1 | 0 / 0 | 0 |
| 一分钟后换键补充 | 201，非重放 | 1 / 2 | 1 / 1 | 0 / 0 | 0 |

1. 固定时间为 2026-12-13 09:30 UTC。在本地注册合成商户并绑定所有者会话，调用 `editor.createPage` 创建英文首页、`site.compileAndPublish` 生成内存站点，确认首页返回预设标题。仅在本地使用沙箱及测试身份。
2. 正常浏览器标识向买家站 `POST /_api/pageview` 提交 `pathname=/`、`socialPostId=fixture-desk-article`。随后向 `POST /_api/inquiry` 提交普通 `CONTACT_FORM`，`sourceSocialPostId` 使用同一编号。使用合成买家、已通过的表单校验和有效邮箱域名结果作为输入。询问台灯报价，不传 UTM 或落地路径。
3. 原样重放请求，再让同一买家换幂等键补充颜色需求。三次回执均对应同一询盘。收件箱显示 `NEW`、`syntheticProbe=false`、`quarantinedAsSpam=false`，帖子编号和首次创建时刻均未变。

按[站内转化 G3-02](../../spec/modules/G3-社媒效果回流.md)和[经营周报 G4-01](../../spec/modules/G4-经营周报.md)，后三轮应各读到总询盘 1、社媒询盘 1。按当前周报公式，一次访问对应一条询盘应为 10000 基点。诊断中这三轮均未达预期，进程退出码为 1。没有把漏计写成应长期保留的测试断言。

## 缺口与修复边界

- [买家入口](../../../apps/storefront-worker/src/api.ts) 第 148–164 行把帖子编号交给 CRM 后直接返回；第 173–184 行则明确上报浏览。检查该基线的非测试 TypeScript，未找到调用 `recordAttributedInquiry` 的业务路径。
- [周报读取](../../../packages/api-server/src/builtin-procedures.ts) 第 148–151 行使用 [growth-ops 的七日内存计数](../../../packages/growth-ops/src/social-and-analytics.ts)；[已有经营助手测试](../../../packages/api-server/tests/h7-assistant-inquiry-rpc-dot5.test.ts) 第 78–79 行主动写入统计，不能证明买家入口也完成了这一步。
- [CRM 合并逻辑](../../../packages/crm-inquiries/src/spam-and-intake.ts) 第 426–451 行允许补充后返回 `deduplicated=false`。因此仅按 HTTP 201 或非重放信号累加会多算同一条询盘。

**交 dot3：`G3-INQUIRY-DIGEST-BRIDGE`。** 从买家入口验证新增有效询盘按租户和首次询盘编号只计一次，社媒来源另计，不改来源采集。新增独立回归，覆盖上表、无帖子来源的正常询盘、合成探针、两家商户隔离和七个 UTC 日期滚出。重放与补充不得刷新统计日期；不要在测试中直接喂统计计数器。后四项是修复的验收要求，不是本次已测结果。

本次只验证本地内存周报及收件箱。已抑制沙箱买家回执，沙箱收件箱为空，外部 fetch 和模型调用为零。未连接真实社媒、执行线上发布、验证数据库持久化或定时周报邮件；不据此判断生产统计。
