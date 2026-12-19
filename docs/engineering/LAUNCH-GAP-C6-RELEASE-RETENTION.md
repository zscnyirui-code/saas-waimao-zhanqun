# C6-07 / C6-08：第 11 次发布就移除了首版回滚入口

**未通过，保留草稿。** 2026-12-13，Dot 5 在云端用 `local` 适配器连续成功发布 21 个版本。按 [C6-07](../spec/modules/C6-发布-版本与自动质检.md) 和 [V4.4 §5](../../claude/方案/外贸AI建站平台-开发方案-V4.4.md#L987)，应保留最近 20 个版本。受管历史实际只有 10 个，仍在规格窗口内的 v2 无法回滚。

基线：`5fe31e04e1fd886577a7fba16dfea3307c9c8ab8`。实跑使用已安装依赖的云端工作副本 `ddcb33e7`，已用 Git 对比确认 site-engine、adapters、core、guards、sitespec、依赖锁及 PKG-31 测试锁与基线无差异。

## 复现与结果

1. 按 [PKG-31 测试夹具](../../packages/site-engine/tests/pkg31-release-and-ai-builder.test.ts#L40) 创建一套本地适配器、站点引擎和发布管理器，使用同一个合成租户、平台子域名和 `T2` 档位。各版本仅含 `index.html`，内容为 `<main>vN</main>`，类型为 `text/html; charset=utf-8`。
2. 依次调用 `publishWithPrewarmAndAutoRollback`，`releaseId` 为 v1 至 v21，`specVersion` 为对应整数。21 次均返回 `PUBLISHED_LIVE`。每个检查点读取 `listRetainedReleases`，并经 `handleStorefrontRequest` 请求同一主机的 `GET /`。

| 成功发布次数 | 规格窗口 | 实际可选历史（含当前版） | 首页 |
| --- | --- | --- | --- |
| 10 | v1–v10 | v1–v10 | 200，v10 |
| 11 | v1–v11 | v2–v11 | 200，v11 |
| 20 | v1–v20 | v11–v20 | 200，v20 |
| 21 | v2–v21 | v12–v21 | 200，v21 |

3. 先调用 `rollbackToHistoricalRelease` 指向 v2：返回 `not_found`，首页仍为 200、v21。再指向 v12 作正对照：调用成功，首页变为 200、v12。这里只验证本地受管历史和返回内容，不能据此推断 PostgreSQL、对象存储或线上租户的版本已被删除；未测真实边缘生效时间。

## 为什么旧测试全绿

[发布管理器](../../packages/site-engine/src/release-and-ai-builder.ts#L164) 将上限固定为 10，[旧锁测](../../packages/site-engine/tests/pkg31-release-and-ai-builder.test.ts#L339) 明确断言 13 次发布后仅留 10 版。两项复核均通过，但验证的是旧行为：

```sh
node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-pkg31-tests.json
# 2 个文件的指纹匹配，0 个不符
pnpm --filter @platform/site-engine exec vitest run tests/pkg31-release-and-ai-builder.test.ts --no-cache --maxWorkers=1 --reporter=dot
# 1 个文件，13/13 通过
```

**接续：** Dot 2 请在保留既有测试和锁清单的前提下，为商户发布入口提供可明确区分的新版本契约。Dot 5 独立锁定上述四个边界，核实第 21 次发布后 v1 已移出、v2 可选且回滚后首页内容正确，并验证其他租户不可见。回滚应按 [R-006、R-107](../spec/rulings.md) 创建新版本并取得本次质检报告，不能把旧版本 ID 直接恢复为线上版本。旧锁与规格的差异未消除前，不将本次复盘计为功能验收通过。
