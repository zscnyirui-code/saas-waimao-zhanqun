# 前端 UI 遗漏核查报告（2026-12-15 · agy2）

> **基准**：[前端 UI 上线全量需求报告](frontend-ui-launch-2026-12-14/README.md)（#1237，197 个 WP，§0.2 进度台账）+ [Tokens v2](DESIGN-STANDARD-UNIFY-2026-12-11.md)。
> **代码基线**：`main @ e47a22a6`（2026-12-15 03:38 PT，含 #1266 / #1269 / #1270 / #1272）。
> **方法**：只读源码核查（`rg` / `find` / `.eng/state.json`），每条结论附文件与行号。本次**没有重跑** Playwright；运行时结论引用 2026-12-15 已合入 PR 的双视口实测记录。
> **用途**：给接手的 Agent 一份“还差什么”的清单。凡标“✅ 已完成”的 WP 不必再查（见 §0.2 和本报告 §1）。

## 0. 结论速览

| 维度 | 结果 |
|---|---|
| 已合入的 agy2 前端 PR | **30 个**：#1231–#1260（26 个，见 #1237 §0.2），以及 #1266、#1269、#1270、#1272 |
| 在途 PR | #1274 `ADM-MOBILE-APPROVAL-AUTH-LOOP`（agy2，UI-MB-03..05）、#1275 `OPS-PLATFORM-CORE-PG-WIRING`（agy4，UI-OP-00..04）、#1216 草稿 `ADM-OVERLAY-TOAST-STEPUP`（OG05 / OX01） |
| 按 187 行 §7 索引 | 索引表里标 ✅ 的 15 行、🟡 的 5 行，其余 167 行未标记（另有 www / ops / renderer 全站打磨等 PR 不在索引里）。P0 共 23 行，已完成 4 行，**剩 19 行**（🟡 2 行 + 未开工 17 行）。其中纯前端能推进的只有 UI-OV-01 / DK-09 收尾和 UI-BY-04，其余卡在后端接口或所有者裁定 |
| **新发现的遗漏（本报告重点）** | ① 已合入但没挂到页面的组件 5 处；② 写死 `disabled` 或只改本地状态的按钮 8 处；③ 台账里已合入的任务仍是 `ready` / `pending`，`next` 会再次派出；④ Tokens v2 违规：编辑器 Puck 覆盖层有 82 处硬编码色值，`size="sm"` 按钮约 28px，共 55 处低于 44px；⑤ 买家站页脚英文、`/_api/report` 是 GET（UI-BY-04 仍开着） |

## 1. 本轮新增完成（#1237 §0.2 之后，需补进台账）

| PR | 任务 ID | WP | 核查结果 |
|---|---|---|---|
| #1266 | `WWW-MARKETING-SIGNUP-PLANS-UI` | UI-WW-01（部分：仅套餐与交接）/ WW-02 / WW-04（部分） | ✅ `/pricing`、`/rates`、`/cases`、`/join` 交接已合入。**注意**：W08 一次性令牌（WW-01 的主体）**没有**做，见 §3 P0-6 |
| #1269 | `ADM-EDITOR-BLOCK-PROPS-I18N-UI` | 编辑器区块属性 / 事实绑定 / 多语种预览 | 🟡 **组件已合入，但没挂载**，见 §2-1 |
| #1270 | `RENDERER-BUYER-RTL-THEME-QA` | 买家多模板 RTL 与对比度回归 | ✅ 改动只在 `packages/launch-readiness` 和测试，没有改模板样式 |
| #1272 | `ADM-INQUIRY-CATALOG-ACTIONS-WIRE` | UI-DK-02（部分）/ DK-11a（部分）/ DK-04a（打印预览） | 🟡 “接单”走真实 `POST …/assign`；其余 4 个状态按钮只改本地状态，见 §2-2 |

## 2. 已合入但没真正闭环的遗漏（纯前端，可以直接领）

### 2-1 组件写好了，但没挂到任何页面

| # | 组件 | 证据 | 影响 | 建议 |
|---|---|---|---|---|
| 1 | `EditorBlockPropsWorkbench` / `BlockPropsPanel` / `FactBindingPicker` / `I18nViewportPreview`（#1269） | 只在 [components/editor/index.ts](../../apps/admin/src/components/editor/index.ts) 里导出；`rg` 显示 `apps/admin/src/app/**` 没有引用，只有 `tests/adm-editor-block-props-i18n-ui.test.ts` 用到 | `/editor` 用户看不到属性面板和多语种对比 | 新任务 `ADM-EDITOR-BLOCK-PROPS-MOUNT`（P1），挂进 `app/editor/editor-client.tsx` 侧栏。挂载前先确认不会碰到 `adm-editor-publish*` 锁测 |
| 2 | `mobile-action-sheets.tsx`（OG08 充值 / OG09 分享 / OG10 询盘更多，#1256） | `rg "mobile-action-sheets"` 除了文件本身没有引用；`app/inquiries/[inquiryId]/page.tsx` 没有用 `ActionSheet` | 手机底部弹层没有入口 | 新任务 `ADM-MOBILE-ACTION-SHEETS-MOUNT`（P1）：OG10 挂到询盘详情，OG09 挂到分享入口，OG08 等钱包接口就绪后再挂 |
| 3 | `ui/input`、`select`、`checkbox`、`switch`、`tabs`、`progress`（#1255，UI-DS-02） | 在 `components/ui/**` 之外引用数为 **0**；`ui/dialog` 也是 0（只被 `confirm-dialog` 间接使用） | 原语存在，但页面仍各自手写，视觉不统一 | 不单独开 PR，在后续各页面 WP 里顺手替换。下一个页面 PR 起按 DoD 强制使用 |
| 4 | `ConfirmDialog` | 只在 `app/editor/editor-client.tsx`（离开守卫）和 `components/desktop/fact-review-queue.tsx` 里用到 | 发布、发送报价、回滚仍是点一下就执行 | 见 §4-1，等所有者裁定 |
| 5 | `/content` 内容工作台（#1257） | [components/nav.ts](../../apps/admin/src/components/nav.ts) 没有 `/content`，只能直接输入 URL 进入 | 用户找不到入口 | 新任务 `ADM-NAV-CONTENT-ENTRY`（P1）。改 `nav.ts` 前先查 nav 锁测（之前就是为了避开它才没加） |

孤儿文件 `components/desktop/catalog-products-shell.tsx`、`sales-quotes-readonly.tsx` 没有被引用，最后一次修改在 #1060。建议由维护者确认后删除，agy2 不擅自删。

### 2-2 写死 `disabled` 或只改本地状态的按钮

| # | 位置 | 现状 | 卡点 |
|---|---|---|---|
| 1 | [sales-inquiries.tsx](../../apps/admin/src/components/desktop/sales-inquiries.tsx) L1161–1216“洽谈中 / 已报价 / 成交 / 垃圾” | 只有 `processing` 调 `POST /api/merchant/inquiries/[id]/assign`（L527–550），其余状态只写 `setStatusOverrides`，**刷新后丢失** | `app/api/merchant/inquiries/[inquiryId]/route.ts` 只有 `GET`，缺 `PATCH`（agy1，UI-DK-02 P0） |
| 2 | sales-inquiries.tsx L1116 `record-local-note` | 备注只存在本地 | 缺 `/events` 接口（agy1） |
| 3 | [catalog-products.tsx](../../apps/admin/src/components/desktop/catalog-products.tsx) L959–967、[sales-quotes.tsx](../../apps/admin/src/components/desktop/sales-quotes.tsx) L1206–1211 | 非 live 档位下的按钮写死 `disabled`，属于诚实降级，可以接受 | 无，但建议补一行“为什么不可用”的说明（`aria-describedby`） |
| 4 | [mobile-quotes-view.tsx](../../apps/admin/src/app/mobile/quotes/mobile-quotes-view.tsx) L111–116 手机报价“驳回 / 批准” | 写死 `disabled` | UI-MB-04，看 #1274 是否覆盖；没覆盖就要单独领 |
| 5 | [ops-settings-workbench.tsx](../../apps/admin/src/components/desktop/ops-settings-workbench.tsx) L993“重新生成恢复码” | 写死 `disabled` | UI-AU-02，等 `M-A1` auth_factor 仓储 |
| 6 | [seo-workbench.tsx](../../apps/admin/src/app/seo/seo-workbench.tsx) L362“连接 GSC”，整页 1258 行 **0 个 fetch** | SEO 编辑全部是本地状态 | UI-SEO-01/02（缺 meta / 301 API）+ B-006 |
| 7 | [notify-prefs-editor.tsx](../../apps/admin/src/app/settings/notify-prefs-editor.tsx) L534“保存事件渠道” | 写死 `disabled` | 缺 `PUT /api/notifications/preferences/[eventType]` |
| 8 | [automation-kill-switch.tsx](../../apps/admin/src/app/automation/automation-kill-switch.tsx)，0 个 fetch | GALLOFF 只是本地回执 | 缺 `GET/PUT /api/automation/pause` |

### 2-3 整屏仍是静态 / 本地数据（0 个 fetch，且超过 150 行）

`app/site/domains/domains-workbench.tsx`（DK-08 P0）、`components/desktop/ops-wallet-workbench.tsx`（DX-01..03）、`ops-marketing-workbench.tsx`（DX-16..21，B-007）、`sales-customers.tsx`（DK-03）、`catalog-assets.tsx`（CT-05a）、`app/onboarding/onboarding-wizard.tsx`（AU-14..17）、`app/mobile/chat/mobile-chat-view.tsx`（MB-06，B-008）、`app/mobile/quotes/mobile-quotes-view.tsx`（MB-04）、`components/desktop/assigned-inquiries.tsx`。
这些屏幕的接口都列在 #1237 §4，**卡在后端**，前端不要用演示数据假装接通。

## 3. 按优先级的剩余清单（对照 #1237 §7）

### P0（剩 19 行）

| # | WP | 纯前端可做？ | 卡点与证据 | 建议归属 |
|---|---|---|---|---|
| 1 | UI-OV-01 收尾 / UI-DK-09 确认式回滚与质检闸门 | 是，但被锁测挡住 | §4-1 的 4 份锁测；另外质检闸门 `releases/[id]/qa-report` 接口**已存在**，尚无 UI 消费 → 可以先做“质检报告只读面板”，不碰主按钮 | agy2：`SITE-RELEASE-QA-GATE-UI`（P0） |
| 2 | UI-BY-04 页脚举报 405 + 中文页脚 | 是（renderer） | [compiler.ts](../../apps/renderer/src/compiler.ts) L1772 页脚写死 `Legal` / `Privacy Policy` / `Report this site`，并且是 `<a href="/_api/report">`（GET）；与 agy1 草稿 #1209 重叠 | 等 #1209 落地后衔接，或经 agy1 同意后接手 |
| 3 | UI-DK-02 询盘工作台 | 否 | §2-2 #1/#2，缺 `PATCH`、`/deliveries`、`/events` | agy1 |
| 4–5 | UI-DK-04a / 04b | 部分 | 打印预览已在 #1272；收款单只有 `POST payment-requests` 和 `[id]/status`，没有列表 / 详情 | agy1 |
| 6 | UI-WW-01 W08 令牌 | 否 | [action-link-state.ts](../../apps/www/src/app/action/[token]/action-link-state.ts) L23 还在按令牌前缀模拟 | agy1 落表后 agy2 接 |
| 7 | UI-DK-08 域名 | 否 | §2-3；`app/api/**` 没有 `domains*` | agy1 |
| 8–10 | UI-AU-02 / 03 / 06 | 否 | `M-A1`；`/legal-hold` 仍只写 Cookie（`legal-hold-client.tsx`） | agy1 + swarm |
| 11 | UI-AU-05a/b | 否 | `M-A1`、B-008 | agy1 |
| 12 | UI-BY-03b | 否 | #1265（swarm）在途：`/_api/dsar` | swarm |
| 13–18 | UI-OP-00 / 01 / 02a / 02b / 04 / 05 | 否 | `apps/ops/src` 里 `fetch` / `@platform/db` 引用数都是 0；#1275（agy4）在途，覆盖 OP-01..04。02a/02b 和 05 仍没人领 | agy4 + 后续 agy2 补 UI |

### P1：纯前端、无需等后端即可领（建议下一波）

| 建议任务 ID | WP | 内容 |
|---|---|---|
| `ADM-EDITOR-BLOCK-PROPS-MOUNT` | #1269 延续 | §2-1 #1 |
| `ADM-MOBILE-ACTION-SHEETS-MOUNT` | UI-OV-05 延续 | §2-1 #2 |
| `ADM-NAV-CONTENT-ENTRY` | UI-CT-01 延续 | §2-1 #5 |
| `ADM-NOTIFICATION-DRAWER` | UI-OV-03 | `rg` 查不到任何通知铃铛或抽屉。可先用已有的 `GET /api/notifications` 做只读抽屉，未读数没接上时显示“待接入” |
| `UI-DS-05` Trade Details 区块 | UI-DS-05 | renderer / sitespec 里查不到 `trade-details` |
| `ADM-BUTTON-SM-TOUCH-TARGET` | DoD §8 | §5-2 |
| `ADM-EDITOR-TOKENS-V2` | DoD §9 | §5-1 |
| `UI-BY-03a` Cookie 偏好与隐私中心 | P1 | renderer 已有 cookie 相关字段（`compiler.ts`、`buyer-pages-templates.ts`），需要按 30 帧补齐状态；B-010 文案按降级方案处理 |
| `UI-BY-07a/07b` T01 / T02 模板 | P1 | 静态模板，不依赖接口，但每页都要过视觉基线 |
| UI-DK-07 / DK-10 | 站点页面、主题、模板中心 | `/site/pages`、`/site/theme` 已有页面，需要按帧补状态 |

### P1：等后端（不要抢）
DK-01（`home/summary`）、DK-03 / MB-03（CRM 联系人）、DX-01..03 / OV-06（钱包）、DX-07 收尾、DX-22 收尾、CT-01 收尾（`content/summary`）、SEO-01/02、PAY-01..04 / 06..08、AU-07..17、MB-08..13、OP-03..13。

### P2 / P3
UI-DS-01（等所有者裁定是否新建 design-tokens 包）、DS-03 / 04 / 06、DX-08 / 10 / 14..21 / 23..30、BY-02 / 06..10、ED-01..04、SEO-03..06、CT-02c / 04b / 05b / 05c / 06、OP-12b / 14..16、WW-04 详情页（`apps/www/src/app/templates` 只有列表页 `page.tsx`）、HD-02。P0 清零前按铁律不提交。

## 4. 待所有者裁定（新增和延续）

1. **4 份 1-click 锁测**（#1237 §6 #6，延续）：`adm-quote-price-source-guard.test.ts` L409–415、`launch-p0-admin-core-wiring-ui.test.ts` L560–566 / L846–852、`adm-editor-publish-ui.test.ts` L93–99、`adm-editor-publish-page-revision-guard-ui.test.ts` L181–185。不放行的话，UI-OV-01 和 UI-DK-09 永远是 🟡。
2. **台账未闭环（新增，影响“避免重复核查”）**：`.eng/state.json` 里已合入的 agy2 任务仍停在 `ready` / `pending`，例如 `ADM-ROUTE-STATE-BOUNDARIES`（ready）、`ADM-QUOTE-PRICE-SOURCE-GUARD`（pending）、`ADM-MOBILE-HOME-WIRE`（ready）、`ADM-INQUIRY-CATALOG-ACTIONS-WIRE`（ready）。原因是正式 PR 的分片只写了 `task_add` / `task_note` / `changelog`，没有走 `task_set` 状态流转，`next` 因此可能再次派出这些任务。建议由 orchestrator 统一补登 `testing → passed`（`task_set` 受状态转移守卫约束，需要按序推进），或者授权 agy2 开一个只含 `task_set` 的台账 PR。
3. **两份被拒的分片**：`.eng/inbox-rejected/ADM-MOBILE-HOME-WIRE.json`（依赖了不存在的 `ADM-UI-SHELL`）、`DOCS-UI-LAUNCH-REQUIREMENTS.json`（任务重复登记）。代码已经合入，只缺台账记录和变更日志，归入上一条一起补登。
4. 延续 #1237 §6 #1–#5：design-tokens 包、拒付新迁移、后台 zh-TW、买家 zh-CN“演示”字样锁测、运营台 4 处新迁移。

## 5. Tokens v2 与无障碍抽查

1. **硬编码色值**（`.tsx`，排除测试）：admin **86** 处，其中 82 处集中在 Puck 编辑器覆盖层：`src/editor/fields.tsx`（51）、`variant-picker.tsx`（16）、`block-preview.tsx`（8）、`editor-overrides.tsx`（4）、`placeholder.tsx`（3），例如 `fields.tsx` L202–206 的 `#e2e8f0` / `#ffffff` / `#0f172a`；www 12 处（`www-landing.tsx` 6 处等）；ops 4 处；renderer 0 处。`layout.tsx` 里的 `themeColor` 必须是字面量，可以豁免；其余应改用 `var(--color-*)`，深色模式下才不会白底刺眼。
2. **触控目标**：[button.tsx](../../apps/admin/src/components/ui/button.tsx) L21 `sm: 'px-2.5 py-1 text-xs'` 没有最小高度，约 28px；`icon: 'size-9'` 是 36px。admin 有 **55 处** `size="sm"` 没有加 `min-h-11`，主要在 sales-inquiries（12）、sales-quotes（8）、catalog-products（7）、sales-customers（6）。满足 WCAG 2.5.8 的 24px 下限，但不满足本项目 DoD 的 ≥44px。建议在 `button.tsx` 里给 `sm` 加 `min-h-11`。这是共享原语，改动前要跑全量 admin 锁测，确认没有快照断言。
3. **运行时遗留**（2026-12-15 实测记录）：www `/status/incidents/<不存在的 id>` 在流式 SSR 下返回 HTTP **200**（带 `NEXT_HTTP_ERROR_FALLBACK;404` 和 `noindex`），不是真正的 404 状态码，原因是根级 `apps/www/src/app/loading.tsx`。可以给该段单独加不含 `loading.tsx` 的布局，或改为 `generateStaticParams` + `dynamicParams=false`。建议任务 `WWW-STATUS-404-CODE`（P1）。

## 6. 建议的下一波排程（≤3 个正式 PR 并行）

1. `SITE-RELEASE-QA-GATE-UI`（P0，纯前端，消费已有的 `qa-report` 接口，不碰主按钮锁测）
2. `ADM-EDITOR-BLOCK-PROPS-MOUNT` + `ADM-NAV-CONTENT-ENTRY` + `ADM-MOBILE-ACTION-SHEETS-MOUNT`（P1，挂载类，可以合成一个“挂载收口”PR）
3. `ADM-NOTIFICATION-DRAWER`（P1，UI-OV-03）
4. 等 #1274 和 #1275 合入后，复核 MB-03..05 和 OP-01..04 的帧覆盖，再更新 #1237 §0.2
5. 所有者裁定 §4-1 后：`ADM-PRIMARY-ACTIONS-CONFIRM`（P0，走 `agents:manual`）
