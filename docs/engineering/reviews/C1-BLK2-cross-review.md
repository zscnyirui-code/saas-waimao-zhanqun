# XR-C1-BLK2：PR #110 首批买家站渲染独立评审

- 实现作者：`zscnyirui-code`（当前补丁 Git 作者；PR 说明原五项实现来自 Claude，当前提交是抽取回收）
- 评审作者：`codex-dot-eng16`
- 评审结论：`CHANGES_REQUESTED`，限此 PR 首批。两类表单可在合法页面上丢失标签关联；另有非默认语言的搜索跳转问题。未提交 GitHub 审批，未合并或部署。
- 基线 `c9d55f99f99e2cb1e135ba809ceb4c4e53a3fb25`；头提交 `6f66c980af46d9c6f607676ef0687b9f8a4e9bf6`；工作树对象 `320d80b6b492db39f10e83708770fe1f164b2ce4`。独立轻量检出后，GitHub API 按该提交读取的 7 个变更文件 blob 均与本地 Git 匹配。

## 要修改的买家体验

| 优先级 | 位置 | 实际结果与验收建议 |
|---|---|---|
| P2 · 阻断本批可访问性验收 | `apps/renderer/src/compiler.ts:376–381,390–395,402–405` | 页面中区块 ID 彼此不同，但控件 ID 是用区块 ID 加后缀生成的，能和另一块的根元素重名。正常编译公告 `updates-email` 在前、订阅 `updates` 在后；以及公告 `help-q` 在前、搜索 `help` 在后，两次都得到 **2 个同名 ID**。离线 DOM 读到的首个元素均是公告，两个 `label.control` 都是 `null`；输入框本身存在。用户点击标签不能聚焦正确输入，读屏的字段命名也不能靠该标签保证。建议给整个文档分配不冲突的控件 ID，或消除对易碰撞 ID 的关联依赖。回归测试须断言每个输入都有唯一 ID 且标签实际指向目标，而不是只比对字符串。 |
| P2 · 搜索跳出当前语言 | `apps/renderer/src/compiler.ts:384–395`；`docs/engineering/C1-BLK2-SPEC.md` §2 | 用一个发布了中英文搜索目的页的站点编译：两份目的文件 `search/index.html`、`zh-CN/search/index.html` 都存在；中文搜索表单仍提交到默认语言的 `/search`，而同页分享链接使用正确的中文规范地址。构建器已知道当前 locale。请同时修正规格中的固定路径和实现：默认语言仍使用 `/search`；非默认语言使用已发布的本语言路径。若确实设计成统一入口，应给出保留语言的明确契约并测试。此处只要求正确导航，不要求实现 R2 搜索引擎或完成全语言翻译。 |

## 不能用绿测宣称的范围

- **商品网格没有可见商品卡（既有数据接线缺口，不归咎于本 PR 新增回归）。** `packages/sitespec/src/blocks/index.ts:108–123` 接受手选商品的 `source.productIds`，不接受 `items`；`apps/renderer/src/compiler.ts:664–677` 从 `props.items` 取卡片。对两个合法商品 ID 编译三个变体，分别得到正确的 variant 类，但三组都是 **0 张卡片**。首批 §3 的加类要求做到了；不能据此说真实商品的三种呈现经过验收。请单列数据接入后续，并加一条有商品的端到端用例。
- **确定性摘要不是新区块的视觉验收。** `packages/launch-readiness/src/quality-gate-matrix.ts:639–650` 的组合是 6 个主题 × Hero、FactoryStats、InquiryForm 三个既有块；18 个摘要并非九个新区块各自的浏览器截图。本次不把历史摘要、Figma 或真实视口对照计入通过数。
- **搜索索引覆盖（后续）**：分别以三个单一区块作为首页主体。社媒帖子正文进入 HTML 和静态索引；套餐名称、案例摘要则只进入 HTML。原因见 `compiler.ts:769–812,1490–1502` 的固定取词范围。属于 C7-10/R2 后续，不是本批封锁项。订阅后端投递、额外 Hero 及第二轮变体、完整翻译和线上 Figma 比对同样不在本评审内。

## 核验记录

- `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c1-blk2-tests.json --json`：锁定文件 **1/1**，无漂移。`vitest run apps/renderer/tests/c1-blk2-blocks.test.ts` **52/52**；既有 `c1-var-hero-variant.test.ts` **7/7**。渲染器 `tsc -p apps/renderer/tsconfig.json --noEmit` 通过。
- 直接调用 `createStaticSiteRenderer().compileStaticSiteRelease`，使用仓库演示站和本地合成数据；逐项读取成品 HTML、按语言的索引和 DOM 标签关联，结果如上。没有使用真实商品、第三方请求、Figma、订阅服务或生产系统。离屏浏览器未能启动，所以没有把 CSS 推断当成真实命中区域或像素证据。
- **租户隔离、权限矩阵、敏感数据**：只审静态渲染器，不涉及数据库、鉴权或真实个人信息；未重新认证整站边界。**幂等性**：无外部写入、交易或部署。**错误处理、规格逐条对照**：本批以锁定 52 项、实际页面及以上反例为准；需修复标签和语言路由，再以相同夹具复审，不据此关闭整个 C1-BLK2。
