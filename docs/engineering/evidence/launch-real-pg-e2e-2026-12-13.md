# 测试服部署回执核验与真库 PostgreSQL 18.7 端到端验收证据（2026-12-13）

对照 [上线差距复盘（LAUNCH-GAP-2026-12-13）](../LAUNCH-GAP-2026-12-13.md) 与 [部署回执判据](../LAUNCH-GAP-AUTOMERGE-DEPLOY-RECEIPT.md)，本文记录 **路径 ①（测试服部署回执）**、**路径 ②（商户开户到买家目录与搜索及跨租户 FORCE RLS）**、**路径 ③（买家重复询盘幂等、轮派、成员与租户收件箱隔离、授权回复触发器与沙盒回执）** 的实测证据与诚实边界。

> **口径声明**：不把 PGlite 冒充真实 PostgreSQL，不把沙盒邮件冒充公网真实送达，不把 PR 合并绿灯冒充服务器已部署。下文明确区分「远端测试服回执」「本机真实 PostgreSQL 18.7 + Playwright 实测」与「尚未覆盖项」。

---

## 1. 路径 ①：测试服真实部署回执（`38.55.254.22`）

- **工作流运行**：GitHub Actions `deploy.yml` Run [#49116723552](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49116723552)（触发方式 `workflow_dispatch`，时间 `2026-12-13T13:40:43Z`，结论 `completed / success`）
- **实机部署 SHA**：`195d85d4c642767b9f828a8e639dfeb8bf361066`
- **经 `infra/deploy/check-deploy-run.mjs`（`verifyServerReceipt`）核对通过的 5 行服务器回执**：
  1. `迁移就绪：本次应用 6 个迁移，最新 1011_b3_story_revision.sql`
  2. `后台健康状态码：200`
  3. `后台健康：{"ok":true,"db":"ok"}`
  4. `经 nginx 访问（不带密码应为 401）：401`
  5. `已部署提交：195d85d4c642767b9f828a8e639dfeb8bf361066`
- **主线祖先核对**：
  - `git merge-base --is-ancestor 5fb190fb 195d85d4` 返回 `0`，确认前期合入主线的 16 个前端切片 PR（含 `ADM-DESK-SALES` #704、`ADM-DESK-CATALOG` #705、`ADM-DESK-OPS` #706 及 Wave 1 全部 13 个前端 PR）以及 `DEPLOY-ADMIN-PROFILE`（#461）、`DEPLOY-AUTOMERGE-HANDOFF-TEST`（#710）均已包含在当前测试服运行版本内。
- **未覆盖项**：预发环境（staging）尚无独立部署工作流与服务器回执。

---

## 2. 路径 ② 与 路径 ③：真实 PostgreSQL 18.7 独立锁定端到端验收

- **锁定测试文件**：`packages/launch-readiness/tests/launch-real-pg-e2e.test.ts`
- **测试锁清单**：`.eng/test-locks/locks-launch-real-pg-e2e-tests.json`
- **SHA-256**：`20dec6a372cd0c01a1e2a8e9fcaae37a490202f1903399b71ab469da51ae01dc`
- **数据库引擎与权限**：
  - 真实数据库：`PostgreSQL 18.7` + `pgvector 0.8.6`（`127.0.0.1:54329`，全量应用 `packages/db/migrations` 全部 **79 个 SQL 迁移**，最新 `1011_b3_story_revision.sql`，与测试服迁移水位完全一致）
  - 连接身份：最小权限非超级用户登录角色（`app_login` / `app_login_admin`，经 `@platform/db` `assertAppIdentity` 启动自检通过，无法绕过 `FORCE ROW LEVEL SECURITY`）
- **双引擎 Vitest 实测结果**：

| 执行命令 / 引擎 | 范围 | 结果 | 耗时 |
| --- | --- | --- | --- |
| `node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/launch-readiness exec vitest run tests/launch-real-pg-e2e.test.ts`（`TEST_DB=real`，PostgreSQL 18.7） | 路径 ② + 路径 ③ 独立锁测 | **1 file / 2 tests passed** | `3.55s` |
| `pnpm --filter @platform/launch-readiness test`（`TEST_DB=pglite`，默认 CI 引擎） | `@platform/launch-readiness` 全包回归 | **6 files / 77 tests passed** | `119.85s` |
| `pnpm --filter @platform/launch-readiness typecheck` & `biome check` | 类型检查与格式检查 | **0 errors** | `< 2s` |

### 2.1 路径 ② 验证明细（商户开户 → 商品与事实账本 → 受控发布 LIVE 站点 → 买家站目录与搜索 → 权限与 FORCE RLS 硬拒绝）

1. 在真实 PG 18.7 下创建合成租户 A（`alpha-photonics-e2e`）与对照租户 B（`beta-hardware-e2e`），签署 `TERMS 2026.12`、写入企业档案、品类、素材与商品 `ALP-HB-200W`。
2. 写入并由人工（Owner）确认 3 条事实账本记录（联系电话、光效 `165 lm/W`、质保 `5 years`）；确认未确认草稿事实不可进入发布读集。
3. **真实权限隔离验证**：商户会话（`app_user`）直接执行 `UPDATE site SET status = 'LIVE'` 被 PostgreSQL 按 `0400_c1_site.sql` 列级权限直接报 `permission denied` 拒绝。
4. 通过可信发布工作流（`asSystem`）按 `0440_c6_release_qa.sql` 状态机完成 `site_release(BUILDING) → qa_report(RUNNING → PASSED) → site_release(READY) → site_release(LIVE)` 与 `site.status = 'LIVE'` 原子切换。
5. 由 `@platform/renderer` 编译站点静态产物并通过 CWV 性能预算审计（`withinBudget: true`、`thirdPartyScriptCount: 0`），验证首页 HTML 与离线多语搜索索引（`search-index.en.json`、`search-index.zh-CN.json`）均准确回读 `ALP-HB-200W`、`165 lm/W`、`5 years`。
6. **跨租户 FORCE RLS 读写硬拒绝**：租户 B 读取租户 A 的商品/事实/站点返回 0 行；租户 B 向租户 A 写入商品或事实被 PostgreSQL RLS 策略硬拒绝。

### 2.2 路径 ③ 验证明细（买家重复询盘幂等 → 轮派 → 成员/租户收件箱隔离 → 授权回复触发器与沙盒回执）

1. 在真实 PG 18.7 下为租户 A 开启 `sales_sees_own_inquiries_only = true`，配置 `ROUND_ROBIN` 轮派规则（Sales 1、Sales 2）。
2. 买家以同一 `externalRef` 连续两次提交合成询盘：首次入库 `deduplicated: false` 并自动关联联系人；第二次 `deduplicated: true` 返回同一询盘 ID，数据库 `COUNT(*)` 严格为 `1`。
3. `autoAssignInquiryInDb` 按轮派规则分配给 Sales 1，并验证第二条新询盘按序轮派给 Sales 2。
4. `listMemberInquiryInboxInDb` 实测：Owner 与被指派销售可见；另一名非指派销售不可见；跨租户（租户 B Owner）查询租户 A 收件箱被硬拒绝。
5. 授权成员写入回复并将 `outbound_message` 按 `0540_d3_reply_mail.sql` 约束从 `QUEUED → SENT` 推进，验证 PostgreSQL 触发器 `1003_d2_platform_first_reply` 自动回写 `inquiry.first_replied_at`；同步调用 `createAdapterSuite({ profile: 'local' }).mail` 留存沙盒发送回执（显式标记 `sandbox: true`）。

---

## 3. 全栈 Playwright Chromium 实测（真实 PG 18.7 + `apps/admin` + 编译买家站）

在同台本机真实 PostgreSQL 18.7（`:54329`）之上同时启动：
- `apps/admin` 生产构建（`APP_PROFILE=local`，`http://127.0.0.1:3100`，`app_login_admin` 连接真实 PG 18.7）
- 编译买家渲染站与询盘写入桥（`http://127.0.0.1:4100`，`app_login` 连接真实 PG 18.7，脱敏租户前缀 `20828052`，发布前缀 `362b376c`，搜索索引 `searchDocs: 4`）

Playwright Chromium 实测结果（`ALL_LIVE_PLAYWRIGHT_REAL_PG18_ASSERTIONS_PASSED=TRUE`）：

- **后台健康接口**：`GET /api/health` 返回 `HTTP 200`，响应体 `{"ok":true,"db":"ok","login":"app_login_admin","role":"app_auth","roles":["app_user","app_auth"],"profile":"local"}`。
- **后台真实登录与双视口遍历**：经 `/login` OTP 登录进入 `/`，随后遍历 **13 条桌面业务路由**（`1440×900`：`/`、`/editor`、`/inquiries`、`/customers`、`/quotes`、`/quotes/editor`、`/products`、`/products/catalog`、`/facts`、`/assets`、`/marketing`、`/wallet`、`/settings`）与 **3 条手机路由**（`390×844`：`/more`、`/inquiries`、`/editor`），**16 / 16 全部 `status=200`、`overflow=false`、`page_errors=[]`**。
- **买家渲染站与重复询盘提交**：
  - 桌面（`1440×900`）与手机（`390×844`）均 `status=200`、零水平溢出、零页错、零第三方外链请求（`ext_reqs=[]`）。
  - 滚动触发 `FactoryStats` `count-up` 动效后，页面 DOM 准确展示 `ALP-HB-200W`、`165 lm/W`、`5 years` 与询盘表单。
  - 浏览器内以同一 `externalRef` 连续两次 `POST /_api/inquiries`：
    - 第 1 次：`deduplicated=false`，询盘前缀 `ea5ad2b0`，轮派销售前缀 `a8318272`，`dbCount=1`；
    - 第 2 次：`deduplicated=true`，返回同一询盘前缀 `ea5ad2b0`，`dbCount=1`，`assigneeSeesInquiry=true`，`otherSalesBlocked=true`，`tenantBRejected=true`，`sandboxReceiptAccepted=true`（`sandboxMode: SANDBOX_ONLY`）。

---

## 4. 真库实测发现的基线-全库差距（待后续修复）

在 79 个全量 SQL 迁移的真实 PostgreSQL 18.7 下实测暴露出一处早期 0001-0006 最小基线测试未能覆盖的真实问题：

- **位置**：`packages/db-repositories/src/site-and-inquiry-repo.ts:52-61`（`publishApprovedSiteReleaseInDb`）
- **现象**：该函数当前在 `db.asTenant({ actor: 'MEMBER' })`（`app_user`）事务内尝试 `INSERT INTO site (tenant_id, default_locale, locales, status)`，随后直接以 `status = 'READY'` 写入 `site_release` 并更新 `site.status = 'LIVE'`。
- **真实 PG 18.7 行为**：全库迁移 `0400_c1_site.sql` 已显式收回 `app_user` 对 `site.status` / `site.current_release_id` 的写权限，`0440_c6_release_qa.sql` 强约束 `site_release` 必须按 `BUILDING → qa_report(RUNNING→PASSED) → READY → LIVE` 推进且 `storage_prefix` 需以 `/` 结尾。因此以商户角色调用 `publishApprovedSiteReleaseInDb` 会被真库正确拒绝。
- **建议**：后续单独开修复任务，将 `publishApprovedSiteReleaseInDb` 的站点发布晋升切为 `asSystem` 可信工作流并补齐 `qa_report` 状态推进（不放宽 `0400`/`0440` 安全约束）。

---

## 5. 诚实边界与仍未验证项

1. **远端测试服应用层实测边界**：本云端会话不持有测试服 `38.55.254.22` 的 SSH 凭据与 nginx Basic Auth 密钥，因此路径 ① 核验了远端测试服的真实 `deploy.yml` 实机回执；路径 ②③ 的真库与浏览器闭环在本机同版本 PostgreSQL 18.7（同 79 个迁移）+ 生产构建 `apps/admin` + 买家渲染站上完成，尚未直接在 `38.55.254.22` 公网域名上跑合成租户写入。
2. **公网邮件送达**：本轮验证使用 `APP_PROFILE=local` 沙盒邮件适配器（`sandbox: true`），未接入 AWS SES / 真实公网 SMTP 收发信。
3. **预发环境（staging）**：尚未配置独立预发服务器与部署回执。
