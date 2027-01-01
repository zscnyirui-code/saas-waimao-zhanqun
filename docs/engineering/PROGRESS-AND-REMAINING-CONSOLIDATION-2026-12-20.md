# 当前项目进度与未完成项收敛总表（2026-12-20）

> **用途**：在暂停主动编码窗口期内，基于 Git 提交史、GitHub PR、Actions 部署回执、本地工作树与 `.eng/state.json` 源码事实，形成唯一可核对的当前进度与未完成事项收敛基线，供所有者复核与下一会话无缝接续。
> **校验基线**：
> - `origin/main` HEAD：`2df1e32b1e69ce51b3731d77b760ec11ec1a7acd`（`2026-12-20T09:16Z`）
> - 数据库迁移：`86` 份 SQL 迁移，最新已应用至 `1018_c6_fact_qa_location.sql`（含 `1015_i7_referral.sql`、`1016_ops_kyb_case_version.sql`、`1017_ops_processing_activity.sql`、`1018_c6_fact_qa_location.sql`）
> - 测试服实时部署回执（`deploy.yml` → `38.55.254.22`）：Run [`50606465109`](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/50606465109)（目标 SHA `2df1e32b1e69ce51b3731d77b760ec11ec1a7acd`，`2026-12-20T09:16:13Z` → `09:17:38Z`，**`success`**），`装依赖、迁移数据库、构建、重启、健康检查` 与 `核验买家站域名分流、运行版本与未知域隔离回执` 双步均通过（`waimao-admin` + `waimao-storefront` + PG 18.7 均在线）。
> - 自 `6acdb489`（2026-12-19 上午基线）以来已合入 `main`：`109` 个 PR（其中功能/修复/文档实现 PR `32` 个，异体独立交叉评审 `XR-*` PR `77` 个，涵盖 `#1148`..`#1542`）。

---

## 一、Wave 4 上线 P0 白名单完成度（`launch-directive.json`）

| 顺序 | 任务 ID | 实现状态 | 合并提交 / PR | 独立交叉评审（`XR-*`） | 当前结论 |
|---:|---|---|---|---|---|
| **P0-1** | `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT` | **已合入 & 已部署** | `#1443`（`d3a04847`） | `#1450` **APPROVED & 已合入** | **闭环**（统一服务端 Turnstile + 明确同意前置门禁 + 禁信 `syntheticProbe`） |
| **P0-2** | `AUTH-MERCHANT-SESSION-FACTOR-PG`（`M-A1`） | **已合入 & 已部署** | `#1452`（`ed44528a`） | `#1466` **APPROVED & 已合入** | **闭环**（商户真实身份会话 + `0105` `auth_factor` TOTP/10 恢复码 + `login_event`） |
| **P0-3** | `BUYER-QUOTE-CHECKOUT-PG` | **已合入 & 已部署** | `#1456`（`4606db28`） | `#1484` **APPROVED & 已合入** | **闭环**（`/_api/quote/:token` PG 只读仓储 + 编译报价/结账入口 + 商户发报价链接） |
| **P0-4** | `FIX-DB-ENTRY` | **已合入 & 已部署** | `#1448`（`9e1b6bb1`） | `#1460` **APPROVED & 已合入** | **闭环**（`connectFromEnv` / `createEntryDb` / `assertAppIdentity` 运行时失败关闭守卫） |
| **P0-5** | `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT` | **未合入（唯一剩余 P0）** | 锁测已备（本地分支 `test-lock/launch-testserver-dual-e2e-receipt` @ `c07a1a0a`） | 待实现合并后评审 | **就绪待收尾**：`P0-1..P0-4` 与 `B-024` 均已上线 `38.55.254.22`，可直接采录 `deploy.yml` 同 SHA 双服务回执、跑通锁测 `2/2` 并开 PR |
| 前序 | `LAUNCH-P0-ADMIN-CORE-WIRING` / `INQUIRY-WORKER-PG` / `PUBLISH-ATOMIC-EDGE` / `TESTSERVER-STOREFRONT` / `REAL-PG-E2E` | **已合入** | `#1213` / `#1212` / `#1215` / `#1218` / `#1222` | 均已 `APPROVED`（余项由 P0-1/P0-5 承接） | **主体闭环**（待统一台账核销） |

> **P0 小结**：Wave 4 五项核心 P0 缺口中，**P0-1 至 P0-4 已 100% 合入 `main`、通过异体 `XR-*` 交叉评审并部署到 `38.55.254.22`**；**仅剩 P0-5 `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT` 待采录回执与提交 PR**。

---

## 二、Wave 4 六赛道 P1 任务完成度与未完成项

### 2.1 六赛道逐项核对表

| 赛道 | 任务 ID | 代码状态 | 独立交叉评审（`XR-*`） | 未完成原因 / 备注 |
|---|---|---|---|---|
| **Track-1（后台 API 与认证）** | `AUTH-MERCHANT-SESSION-FACTOR-PG` | 已合入（`#1452`） | 已合入（`#1466`） | 完成 |
| | `ADM-HOME-SUMMARY-API` | 已合入（`#1478`） | 已合入（`#1482`） | 完成 |
| | `ADM-AUTOMATION-PAUSE-API` | 已合入（`#1462`） | 已合入（`#1486`） | 完成 |
| | `ADM-NOTIFY-PREFS-PUT-API` | 已合入（`#1461`） | 已合入（`#1471`） | 完成 |
| | `ADM-SEO-META-REDIRECT-API` | 已合入（`#1463`） | 已合入（`#1491`） | 完成 |
| | `ADM-WALLET-REFUND-INVOICE-API` | 已合入（`#1467`） | 已合入（`#1488`） | 完成 |
| | `A7-OWN-TICKET-LIST-READ-PG` | 已合入（`#1459`） | 已合入（`#1470`） | 完成 |
| | `ADM-INQ-QUARANTINE-SOURCE-GUARD` | 已合入（`#1477`） | 已合入（`#1487`） | 完成 |
| | **`ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY`** | **未完成（本地已锁测）** | — | 见 §四：`worktrees/p0-auth` 已有锁测提交 `bd41b17c`，待写实现与开 PR |
| **Track-2（设计令牌与桌面 UI）** | `DS-DESIGN-TOKENS-PKG` | 已合入（`#1446`） | 已合入（`#1453`） | 完成 |
| | `ADM-EDITOR-TOKENS-V2` | 已合入（`#1455`） | 已合入（`#1472`） | 完成 |
| | `ADM-BUTTON-SM-TOUCH-TARGET` | 已合入（`#1457`） | 已合入（`#1474`） | 完成 |
| | `DSN-AUTO` | 已合入（`#1465`） | 已合入（`#1475`） | 完成 |
| | `ADM-MOBILE-SHEETS-ONBOARDING-WIRE`（§3.2 收口） | 已合入（`#1473`） | 已合入（`#1503`） | 完成；三端生产构建（`admin`/`www`/`ops`）已验证全过 |
| **Track-3（买家文案与官网）** | **`BUYER-ZH-DEMO-WORDING`** | **开放正式 PR `#1445`** | 待合并后评审 | `agents-ci` 全绿，因修改既有锁测触发 `lockedChangeProblems`，待所有者手工合并 |
| | `C5-BUYER-LOCALE-RETURN` | 已合入（`#1207`） | 已合入（`#1492`） | 完成 |
| | `C10-REPORT-ENTRY` | **已被主线取代（草稿 `#1209`）** | — | `#1265` + `#1334` 已在主线实现并锁定 `/_api/report` 表单页，草稿 `#1209` 保持冻结不合并 |
| **Track-4（DB 守卫与运营台迁移）** | `FIX-DB-ENTRY` | 已合入（`#1448`） | 已合入（`#1460`） | 完成 |
| | `OPS-MIG-KYB-CASE-VERSION`（`1016`） | 已合入（`#1454`） | 已合入（`#1468`） | 完成 |
| | `OPS-DISPUTE-EVIDENCE-PG` | 已合入（`#1447`） | 已合入（`#1451`） | 完成 |
| | `OPS-MIG-PROCESSING-ACTIVITY`（`1017`） | 已合入（`#1458`） | 已合入（`#1476`） | 完成 |
| | `J4-ADMIN-STAGED-ARTIFACT-BUILD` | 已合入（`#1171`） | 已合入（`#1493`） | 完成 |
| | **`OPS-KYB-PROCESSING-API-WIRE`**（Track-4 延伸 API 接线） | **未完成（本地已锁测）** | — | 见 §四：`worktrees/p0-db-ops` 已有锁测提交 `e56ad0c6`，待写 `apps/ops/src/app/api/ops/**` 路由并开 PR |
| **Track-5（买家站与报价）** | `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT` | 已合入（`#1443`） | 已合入（`#1450`） | 完成 |
| | `BUYER-QUOTE-CHECKOUT-PG` | 已合入（`#1456`） | 已合入（`#1484`） | 完成 |
| | `D1-PUBLIC-INQUIRY-TARGET-READ-PG` | 已合入（`#1464`） | 已合入（`#1469`） | 完成 |
| | `D5-CHAT-INCREMENTAL` | 已合入（`#1156`） | 已合入（`#1489`） | 完成 |
| | `C6-FACT-QA-LOCATION-PG`（`1018`） | 已合入（`#1148`） | 已合入（`#1483`） | 完成 |
| | `C7-CATEGORY-MATCH` | 已合入（`#1158`） | 已合入（`#1479`） | 完成 |
| | `C7-PRODUCT-GRID` | 已合入（`#1202`） | 已合入（`#1480`） | 完成 |
| | `C7-PRODUCT-SPEC` | 已合入（`#1208`） | 已合入（`#1496`） | 完成 |
| | `C7-VIDEO-ENTRY` | 已合入（`#1181`） | 已合入（`#1485`） | 完成 |
| | **`D5-CHAT-WIDGET-LEAD-BRIDGE`** | **开放草稿 PR `#1172`** | — | **CI 与 policy 双绿**，原为避让 `#1456` 暂留草稿；现 `#1456` 已合入，同步 `main` 后即可转正式 PR |
| | **`C7-DOWNLOAD-FILE`** | **开放草稿 PR `#1157`** | — | **CI 与 policy 双绿**，同步 `main` 后即可转正式 PR |
| | **`C6-PRODUCT-MAIN-PHOTO`** | **未开始实现** | — | 主线仅含 `#1161` 登记提交，尚无实现 PR |
| **Track-6（台账、文档与联合 QA）** | `ENG-CONNECTOR-INBOX-DOCS` | 已合入（`#1449`） | 已合入（`#1497`） | 完成 |
| | 联合回放 QA（6 项） | **均已合入主线并锁测全绿** | 5 项已合入 XR（`#1498`..`#1502`），`B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4` 已合入（`#405`）待补 XR | 源码与锁测均已在主线通过 |
| | **`LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT`** | **未合入（见 P0-5）** | — | 唯一剩余 P0，待采录实机回执并开 PR |
| | **`ENG-GITV2-AUDIT-RECONCILE`** | **未执行（需静默合并窗口）** | — | 需在并发 PR 静默窗口单次串行核销 `.eng/events.jsonl` 与 `.eng/state.json`（见 §五） |
| **其他关注项** | **`J4-DEPLOY-MIGRATION-PROOF`** | **未合入** | — | `state.json` 为 `ready`，主线暂无实现提交 |
| | **`XR-FIX-ENG-16`** | **开放草稿 PR `#988`** | — | `agents-policy` 与 `locked-tests 1..3` 绿，`accept-core` 失败，需同步 `main` 复核 |

---

## 三、GitHub 全部开放 PR 分类清单（共 31 个）

### 3.1 正在自动合并流转中的正式 PR（1 个）
| PR # | 任务 ID | 分支 | 检查状态 | 下一步 |
|---:|---|---|---|---|
| `#1543` | `XR-B3-BRAND-LOGO-ASSET-KIND-PG` | `agent/agy2-xr-b3-brand-logo-asset-kind-pg` | `agents-policy: SUCCESS`，`agents-ci` 运行中 | 等待 `agents-automerge` 自动合入 |

### 3.2 CI 全绿、仅待所有者手工覆盖锁测合并的正式 PR（3 个）
> 说明：以下 3 个 PR 均已按所有者 2026-12-18 裁定落实（去除买家站“演示”字样、官网开放注册移除“凭邀请码开户”），`accept-core` 与 `locked-tests (1..3)` **全部 `SUCCESS`**，并已贴 `agents:manual`；但 `tools/eng/github/cli.mjs` 的 `lockedChangeProblems` 规则对修改既有锁定测试/清单的 PR **即使贴 `agents:manual` 也不自动放行**，须由所有者在 GitHub 界面复核合并。

| PR # | 任务 ID | 分支 | 检查状态 | 所有者动作 |
|---:|---|---|---|---|
| `#1445` | `BUYER-ZH-DEMO-WORDING` | `agent/agy2-buyer-zh-demo-wording` | `agents-ci` 全绿 | 复核锁测重锁后手工合并 |
| `#1440` | `WWW-JOIN-OPEN-SIGNUP` | `agent/gemini-www-join-open-signup` | `agents-ci` 全绿 | 复核后手工合并 |
| `#1439` | `WWW-HOME-REDESIGN` | `agent/gemini-www-home-redesign` | `agents-ci` 全绿 | 复核后手工合并 |

### 3.3 高价值、可直接推进的可执行草稿 PR（3 个）
| PR # | 任务 ID | 分支 | 当前状态 | 建议动作 |
|---:|---|---|---|---|
| `#1172` | `D5-CHAT-WIDGET-LEAD-BRIDGE` | `agent/agy1-d5-chat-widget-lead-bridge` | `agents-policy` + `agents-ci` **双绿** | `#1456` 已合入；同步 `origin/main` 复核无冲突后转 Ready 自动合并 |
| `#1157` | `C7-DOWNLOAD-FILE` | `agent/agy1-c7-download-file` | `agents-policy` + `agents-ci` **双绿** | 本地 `worktrees/pr-shepherd` 已同步 `main`（`b8f7caa7`），推分支并转 Ready 自动合并 |
| `#988` | `XR-FIX-ENG-16` | `agent/swarm-b-xr-fix-eng-16` | `agents-policy` + `locked-tests 1..3` 绿，`accept-core` 红 | 同步 `origin/main` 排查 `accept-core` 失败项后转 Ready |

### 3.4 已被主线取代或历史过期的草稿 PR（24 个）
- **明确已被主线取代（1 个）**：
  - `#1209`（`[C10-REPORT-ENTRY]`）：已被主线 `#1265` + `#1334` 的 `/_api/report` 真实表单页及锁测取代，保持草稿冻结（不合并）。
- **历史过期/冲突草稿（23 个，均带 `agents:stale-takeover`）**：
  - Dot5 验收/登记类草稿（14 个）：`#1186`、`#1143`、`#1142`、`#1140`、`#1139`、`#1138`、`#1126`、`#663`、`#532`、`#395`、`#386`、`#372`、`#360`、`#356`；
  - 其他历史冲突/未完草稿（9 个）：`#1311`（`I6-SCHEDULER-OUTAGE-CANDIDATE`）、`#1197`（`C7-MARQUEE-STATIC-CONTROL`）、`#948`（`D1-INFLIGHT-RECEIPT-QA`）、`#688`（`ADM-MOBILE-TABS-KEYBOARD`）、`#576`（`B5-MERCHANT-IMAGE-ALT-WRITE-PG`）、`#563`（`ADM-FACT-DNT-UNLOCK`）、`#470`（`A3-ONBOARDING-ROLLBACK-RPC`）、`#324`（`C10-FORM-PRIVACY-POLICY-LINKS`）、`#312`（`C1-THEME-HEADING-FONT-SCALE`）。
  - 建议：非上线关键路径，后续按需在 P2 批次中逐项评估关闭或重开，不阻塞 Wave 4 上线。

---

## 四、本地工作树未推送工作核查（防止断点丢失）

对本机 6 个并行工作树只读核查结果如下：

| 工作树路径 | 当前分支 | 领先 `origin/main` 提交 | 包含文件与状态 | 续做方式 |
|---|---|---|---|---|
| `/home/antigravity/worktrees/p0-auth` | `agent/agy1-adm-ai-consent-member-progress-authority` | `bd41b17c`（1 个提交，未推） | 仅含锁测 `apps/admin/tests/adm-ai-consent-member-progress-authority.test.ts` + `.eng/test-locks/adm-ai-consent-member-progress-authority-tests.json` | 直接实现 `apps/admin/src/app/settings/ai/consent/**` 至测试全绿并开 PR |
| `/home/antigravity/worktrees/p0-db-ops` | `agent/agy4-ops-kyb-processing-api-wire` | `e56ad0c6`（1 个提交，未推） | 仅含锁测 `apps/ops/tests/ops-kyb-processing-api-wire.test.ts` + `.eng/test-locks/ops-kyb-processing-api-wire-tests.json` | 直接实现 `apps/ops/src/app/api/ops/{kyb/cases,compliance-registry}/**` 至测试全绿并开 PR |
| `/home/antigravity/worktrees/pr-shepherd` | `agent/agy1-c7-download-file` | `b8f7caa7`（2 个提交，含 `e7a0179f`） | `C7-DOWNLOAD-FILE` 实现 + 锁测 + 分片，已合并最新 `origin/main` | 推送分支并执行 `gh pr ready 1157` |
| `/home/antigravity/worktrees/test-author` | `test-lock/ops-kyb-processing-api-wire` | `f8e1664c`（同 `p0-db-ops`） | 另保有分支 `test-lock/launch-testserver-dual-e2e-receipt`（`c07a1a0a`） | 供 P0-5 `LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT` 直接 `cherry-pick` |
| `/home/antigravity/worktrees/p0-quote` | `agent/dot2-c6-fact-qa-location-pg` | `0`（已合入 `#1148`） | 工作区干净 | 可直接切回 `origin/main` |
| `/home/antigravity/worktrees/p1-ui` | `agent/agy2-adm-mobile-sheets-onboarding-wire` | `0`（已合入 `#1473`） | 工作区干净 | 可直接切回 `origin/main` |

---

## 五、阻塞项（`BLOCKERS.md`）与工程台账滞后（`.eng/state.json`）

### 5.1 `BLOCKERS.md` 未解决项（共 16 项）分类
1. **已实质打通、待台账销项（1 项）**：
   - **`B-024`**：测试服 `38.55.254.22` 的 `waimao-storefront.service`、`deploy-init` 与 `verify-storefront.sh` 已在 `deploy.yml` 连续多次实机运行通过（最新 Run `50606465109` @ `2df1e32b` 全绿），待 P0-5 收口时一并销项。
2. **外部商业凭据/合规审核依赖（不阻塞代码研发，阻塞正式对外商业切换，6 项）**：
   - `B-005`（产品推理模型 API Key）、`B-006`（Cloudflare/域名/云主机正式配置）、`B-007`（社媒聚合商/PayPal & Airwallex 沙箱/视频模型）、`B-008`（SES/短信/微信/WhatsApp/Telegram）、`B-009`（20 家种子商户授权评估集）、`B-010`（律师条款审核与渗透测试）、`B-011`（企业验证与制裁筛查服务商选型）。
3. **工程/安全/所有者裁定项（8 项）**：
   - `B-017`（未设 `APP_PROFILE` 生产默认失败关闭裁定；注：核心入口与 DB 入口均已实现失败关闭，待所有者确认销项）；
   - `B-025`（远端 `refs/heads/eng-claim-v2/07c6d32b...` 历史异常引用树待所有者远端清理）；
   - `B-014`（历史 `XR-ENG-12/13/15`、`XR-FRZ-08` 与 `PKG-01..37` 补评决策）；
   - `B-012`（规格裁定确认）、`B-016`（`docs/ENVIRONMENT.md` 历史 IP/登录信息清理）、`B-002` / `B-003` / `B-013`（本机环境可选项）。

### 5.2 `.eng/state.json` 台账滞后与 `ENG-GITV2-AUDIT-RECONCILE`
- 当前 `.eng/state.json` 共登记 `1,534` 项任务，状态分布：`ready: 1,235`、`completed: 136`、`pending: 110`、`passed: 20`、`blocked: 18`、`in_progress: 9`、`testing: 6`。
- `node tools/eng/cli.mjs audit` 报 **`26` 处不一致**：`15` 项 `in_progress_without_lock`、`4` 项 `lock_without_task`（`AUTH-MERCHANT-SESSION-FACTOR-PG`、`BUYER-QUOTE-CHECKOUT-PG`、`ENG-CONNECTOR-INBOX-DOCS`、`FIX-DB-ENTRY`）、`7` 项历史 `agent_active_task_mismatch`。
- **原因与安全核销策略**：由于 ENG-22 并发分片（`.eng/inbox/*.json`）仅允许追加 `task_add`/`task_note`/`changelog`（不直接流转 `completed`），而 `.eng/events.jsonl` 为 SHA-256 哈希链且每次 PR 自动合并均由 `inbox-rollup` 追加写入，**`ENG-GITV2-AUDIT-RECONCILE` 必须在无并发自动合并的静默窗口内，以单个带 `agents:manual` 的 PR 一次性核销已合入任务状态与 `26` 处审计异常**，避免哈希链并发冲突。

---

## 六、下一阶段收敛路线图（按严格优先级排序）

1. **第 1 优先级 · 清零唯一剩余 P0（`LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT`）**：
   - 从 `test-lock/launch-testserver-dual-e2e-receipt`（`c07a1a0a`）`cherry-pick` 锁定测试；
   - 从最新绿色 `deploy.yml` Run（如 `50606465109` @ `2df1e32b` 或更新 SHA）原样采录 5 行 `admin-deploy-receipt` 与 `storefront-deploy-receipt` 写入 `docs/engineering/LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT.md`；
   - 本地跑通 `apps/admin/tests/launch-testserver-dual-e2e.test.ts`（`2/2` 全绿）并开正式 PR + 异体 `XR-LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT`，同时将 `B-024` 移入已解决。
2. **第 2 优先级 · 所有者手工合并 3 个已绿正式 PR**：
   - 复核并合并 `#1445`（`BUYER-ZH-DEMO-WORDING`）、`#1440`（`WWW-JOIN-OPEN-SIGNUP`）、`#1439`（`WWW-HOME-REDESIGN`）。
3. **第 3 优先级 · 10 分钟快速落地 2 个双绿草稿 PR**：
   - 将 `#1172`（`D5-CHAT-WIDGET-LEAD-BRIDGE`）与 `#1157`（`C7-DOWNLOAD-FILE`）同步最新 `origin/main` 并转为 Ready 自动合并，随后补齐对应 `XR-*`。
4. **第 4 优先级 · 完成 2 个本地已锁测的 Track-1 / Track-4 API 收口**：
   - `worktrees/p0-auth` 完成 `ADM-AI-CONSENT-MEMBER-PROGRESS-AUTHORITY` 实现并开 PR；
   - `worktrees/p0-db-ops` 完成 `OPS-KYB-PROCESSING-API-WIRE` 实现并开 PR；
   - 视需要补齐 `C6-PRODUCT-MAIN-PHOTO`、`J4-DEPLOY-MIGRATION-PROOF`、`XR-FIX-ENG-16`（`#988`）与 `XR-B3-NUMERIC-SYNC-ROUNDTRIP-QA-DOT4`。
5. **第 5 优先级 · 静默窗口执行台账总核销（`ENG-GITV2-AUDIT-RECONCILE`）**：
   - 待上述 PR 全部合并后，在无并行自动合并的静默窗口单次提交 PR 清理 `eng audit` 全部 26 处异常、批量核销已合入任务至 `passed`/`completed`、刷新 `HANDOVER.md`/`TASKS.md`/`PROGRESS.md`，并请所有者清理 `B-025` 远端异常引用。
