# C3-PUCK-B 规格：编辑器页面草稿入库与事实绑定

来源：`docs/spec/modules/C3-可视化编辑器.md` 的 C3-03、C3-06（入库部分），C3-PUCK 第一刀（`docs/engineering/c3-puck-spec.md`）留下的“页面不入库、事实绑定传空”。
数据表：`packages/db/migrations/0410_c3_page.sql` 的 `page`、`page_version`（已存在，不改迁移），`0001_init.sql` 的 `site`、`fact`。
不在本任务：编辑锁（C3-07）、版本列表与恢复（C3-08 界面）、自动保存的 2 秒去抖（界面层），整站样式、AI 一句话、Puck 界面本地化（C3-PUCK-C）。

## A. 页面仓库（`apps/admin/src/server/pages.ts`，入参带 `Db`，便于用 PGlite 测）

所有读写都经 `db.asTenant({ tenantId, userId, actor: 'MEMBER' }, tx => …)`，租户号只取会话，不取客户端。

1. `loadHomeDraft(db, session: { tenantId; userId }, locale: SiteLocale)` →
   - 租户没有 `site` 行：返回 `{ status: 'no_site' }`。
   - 有站点但没有 `HOME` 页：返回 `{ status: 'no_page', siteId }`。
   - 有：返回 `{ status: 'ok', pageId, siteId, route, draftVersion, page: PageData | null, factBindings, factValues }`。`page` 取 `draft_data.locales[locale]`，没有这门语言时为 `null`。
   - `factBindings`：用 `@platform/core` 的 `scanFactRefs`（或等价的遍历）扫描 `page` 里所有 `{ $fact }` 引用，得到 `{ blockId, propKey, factId }[]`（只收区块顶层属性的引用；嵌在对象或数组更深处的也要收，`propKey` 为该区块的顶层属性名）。
   - `factValues`：上面出现的事实 id，查本租户 `fact` 表 `status = 'CONFIRMED'` 的行，值转成展示文字（`value.text`、`value.n` 加 `unit`、`value.min`–`value.max`、`value.items`（库里的列表形状）用逗号连接；其他形状用 JSON 字符串），不存在或未确认的事实不出现在结果里。
2. `createHomeDraft(db, session, siteId, locale, page: PageData)`：插入 `HOME` 页（路由 `/`，`draft_version` 为 1，`draft_data = { schemaVersion: 1, locales: { [locale]: page } }`），同时插入 `page_version`（version 1，`author_type = 'USER'`，`author_id = userId`）。返回 `{ pageId, draftVersion: 1 }`。`page` 必须先过 C3-PUCK 的 `fromPuckData`，不通过抛 `AppError('validation_failed')`。
3. `saveDraft(db, session, input: { pageId; locale; baseVersion; data: unknown; requiredBlockIds })`：
   - 在同一个事务里：读当前行（本租户内找不到抛 `AppError('not_found')`）；`draft_version !== baseVersion` 时返回 `{ ok: false, conflict: true, currentVersion }`，**不写入**；
   - `fromPuckData(data)` 不通过返回 `{ ok: false, issues }`，不写入；
   - 按库里的旧数据做 `assertFactBindingsUnchanged`（绑定取自库里旧数据的扫描结果，不信任客户端）与 `assertRequiredBlocksKept`，抛错时转成 `{ ok: false, issues: [message] }`；
   - 通过：更新 `draft_data.locales[locale]`（保留其他语言），`draft_version = baseVersion + 1`，插入 `page_version`（整份文档、`author_type='USER'`），返回 `{ ok: true, draftVersion }`；
   - 并发：两个请求基于同一 `baseVersion` 先后保存，后到的得到 `conflict: true`（库里的触发器也会拒绝，捕获触发器的版本冲突错误同样转成 `conflict: true`）。
4. 跨租户：租户 B 的会话用租户 A 的 `pageId` 调 `saveDraft` 得到 `not_found`，A 的数据不变；`loadHomeDraft` 只看到自己租户的页面。

## B. 编辑器接入（`apps/admin/src/app/editor/`）

1. 页面加载调用 `loadHomeDraft`：
   - `ok` 且 `page` 非空：用库里的数据；`requiredBlockIds` 取页面里 `inquiryEntry` 类型的区块 id；`factBindings`、`factValues` 传给编辑器（事实字段显示事实值）。
   - `no_page`：页面显示“还没有首页”和“用示例内容创建首页”按钮，点了调用 `createHomeDraft`（内容用第一刀的演示首页）。
   - `no_site` 或数据库不可用：退回第一刀的本机演示模式，页面上写明“未连接数据库，改动不入库”。
2. 新增“保存草稿”按钮：调用 server action → `saveDraft`，带当前 `draftVersion`；成功更新本地版本号并显示“已保存（第 N 版）”；冲突时显示“别人刚保存了新版本（第 N 版），请刷新后再改”，不覆盖。
3. “发布”按钮仍只做校验，但绑定与必需区块改用库里的数据。
4. 文案中英文齐全。

## 测试约束

- 由非实现方编写并锁定（`.eng/test-locks/locks-c3-puck-b-tests.json`），新文件，不改已有锁定测试。
- 文件：`apps/admin/tests/c3-puck-b-pages.test.ts`，用 `@platform/db/testing` 的 `createTestDb`（进程内 PGlite，已跑全量迁移），参考 `apps/admin/tests/frz09-health-pglite.test.ts` 的用法。覆盖 A 节全部条目，含跨租户与版本冲突。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 预审补充（补测试见 `apps/admin/tests/c3-puck-b-facts.test.ts`）

1. `saveDraft` 写入前，扫描新数据里所有 `{ $fact }` 引用：每个事实 id 必须是本租户 `status = 'CONFIRMED'` 的事实，否则不写入，返回 `{ ok: false, issues }`（问题里含该事实 id）。这样改区块 id 绕过绑定比对也引用不到未确认、别的租户或不存在的事实。`createHomeDraft` 只由服务端用内置示例内容调用（不接收客户端数据），不加这条检查（已锁定的 A1 用例用它造含各类引用的页面）；发布闸门另行核对事实状态。
2. 发布校验（`publishAction`）的依据由服务端决定：入库模式（`loadHomeDraft` 返回 `ok` 且该语言有数据）一律用库里的数据与绑定，客户端不能选择“演示模式”；只有 `no_site`、数据库不可用时才按演示页校验。
3. 新语言第一次保存时的必需区块约束（预审第 3 条）留给后续任务，不在本任务。
