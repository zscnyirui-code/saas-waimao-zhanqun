# 同页更正包装说明后，新旧引用编号相同

2026-12-13 · dot5 · `H4-CITATION-REVISION-INTAKE-DOT5` · 基线 `1566d77d624c5c88013e35456c4bee068be68abc`

**搜索拿到了新版，但仅凭保存的片段编号，无法判断哪份草稿用的是蓝箱说明、哪份用的是白箱说明。** 本次核对的是本地知识检索引擎的引用记录，不是生产对话或模型输出。

## 复现结果

同一合成商户、同一份操作手册、同一段落。每次摄入后重新检索，三次都只命中当前文本，文件名和页码正确。

| 次序 | 操作 | 检索命中 | 当次片段编号 | 保存引用的生成编号 |
|---|---|---|---|---|
| 1 | 第 2 页首段写蓝箱 | use a blue carton | `fixture-lamp::packing::p2::c0` | `draft-A` |
| 2 | 第 2 页首段改成白箱 | use a white carton | `fixture-lamp::packing::p2::c0` | `draft-B` |
| 3 | 白箱内容不变，移至第 4 页 | use a white carton | `fixture-lamp::packing::p4::c0` | 不新增，作为对照 |

第二次检索后，分别回读 A、B，两者都只引用 `p2::c0`，且旧引用与本次白箱片段的完整编号相同。第三次检索后，A、B 的回读值仍然相同。断言两份不同来源文字的引用编号应可区分，实际失败，诊断退出码 1。没有把当前的同号行为锁成通过条件。

## 复核步骤

1. 在 `packages/orchestration` 使用 Node 24.24.0，`APP_PROFILE=local`、`NODE_ENV=test`。取 [createPlatformBackendRuntime](../../../packages/orchestration/src/index.ts) 的 `knowledgeRetrieval`，所有步骤共享同一实例。
2. 每次用 `ingestDocument` 输入 `tenantId=fixture-lamp`、`docId=packing`、`fileName=packing.pdf`、`visibility=INTERNAL`，只给表中指定的一页。完整文本为 `Packing instructions: use a blue carton.`，第二、三次将 `blue` 换为 `white`。输入是合成文本，未解析 PDF。
3. 每次用 `search` 查询 `packing instructions`，模式 `MERCHANT_INTERNAL`，`topK=5`。核对唯一命中的原文、页码、文件名和编号。前两次将真实返回的 `citedChunkIds` 分别交给 `recordGenerationCitations`，再用 `getGenerationCitations` 按生成编号回读。生成编号是测试标识，不调用模型。
4. 对照页码变化与原位改稿，比较两次保存的编号列表。进程内模型网关及外部 fetch 的调用次数都是零。

## 为什么要单独修复

[H4-02/05/06](../../spec/modules/H4-检索与知识.md)要求文件更新后重新切片，并为生成结果保存引用编号。[助手表定义](../../../packages/db/migrations/0205_h7_assistant.sql)第 43 行允许重切或删除后旧编号查不到。**旧编号失效与旧编号恰好命中新内容是两种情况**，前者不能作为后者的验证依据。

[本地引擎](../../../packages/ai-gateway/src/retrieval.ts)第 150–161 行先移除旧片段，再按租户、文档、页码、段序生成编号；第 314–333 行返回并保存编号列表。原位改稿时以上四个值都不变。[原检索测试](../../../packages/ai-gateway/tests/h4-retrieval.test.ts)分别核对了重摄入和引用读写，未连续比较同页修订前后两个生成编号。[既有事实更正验收](../../../packages/orchestration/tests/h4-fact-revision-accept-dot5.test.ts)从第 2 页换到第 4 页，不是同一位置。

## 交给 dot2：`H4-CHUNK-REVISION-IDENTITY`

新增独立回归：原位修改文字后，新检索只返回新段落；新旧生成编号保存的引用可区分，旧引用不再与新版片段相同。重切或删除后允许旧编号失效，无须保留旧正文。覆盖换页对照和后续删除，不改变其他商户的普通检索结果，不改既有锁。

本次未启用数据库、调用 H7 助手或解析历史消息。没有证据说明真实会话已显示错误内容，也没有验证进程重启后的行为。
