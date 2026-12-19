# 前端 UI 缺口与漏洞任务报告（第三轮，2026-12-14）

## 一、方法与环境

| 项 | 内容 |
|---|---|
| 代码基线 | `main @ 54932659`（第二轮 9 个 PR 已合并） |
| 运行方式 | admin / www / ops 用 `APP_PROFILE=local` 做**生产构建** + `next start`，连**真实 PostgreSQL**（迁移到 1013，演示租户已灌数）；买家站用 renderer 编译演示站点为静态 HTML（chat / plain 两个变体） |
| Playwright | 160 个页面视图（1440 / 390 两档）+ 买家站 72 个视图；检查 HTTP 状态、控制台报错、无障碍、键盘焦点、点击区尺寸、溢出、XSS / 开放重定向探针、安全响应头 |
| Figma | 文件 `7mr9fvY1SlHWP3QUu2ndvK`，19 页、4428 个顶层帧，逐帧对照路由和组件判定（明细：[figma-coverage-2026-12-14.md](figma-coverage-2026-12-14.md)） |

> [!NOTE]
> 证据分两类：**【实测】** 是在生产构建上用 Playwright 复现过的；**【源码】** 是读代码或比对 Figma 得出的，没有跑起来验证。本地环境不等于生产（没有 HTTPS、没有 Cloudflare Worker 前置）。

### Figma 覆盖总览（按帧：已实现 / 部分 / 未实现）

| 页 | 已实现 | 部分 | 未实现 |
|---|---:|---:|---:|
| 00 设计令牌 | 8 | 10 | 0 |
| 01 商户桌面 | 45 | 224 | **1309** |
| 02 商户移动 | 11 | 149 | 160 |
| 03 登录开通 | 31 | 88 | 131 |
| 04 官网 | 62 | 34 | 4 |
| 05 运营台 | **0** | 119 | 125 |
| 06 买家模板 | 12 | 7 | 0 |
| 07 弹窗抽屉 | 1 | 40 | 87 |
| 08 模板库 | 40 | 45 | 13 |
| 09 报价支付 BX | 56 | 369 | 11 |
| 插画 | 0 | 0 | 36 |
| Site Blocks | 42 | 1 | 1 |
| 10 模板拼装 | 73 | 107 | 11 |
| 11 编辑器 | 20 | 109 | 0 |
| 12 动效 | 79 | 3 | 1 |
| 13 SEO | 7 | 64 | 30 |
| 14 交接 F04/F12 | 0 | 16 | 6 |
| 15 买家手机三语 | 334 | 96 | 31 |
| 商户内容 CT | 4 | 38 | 128 |
| **合计** | **825（19%）** | **1519（34%）** | **2084（47%）** |

凡是“待接入”或占位抽屉，一律算“部分”。

---

## 二、P0：阻断上线或安全问题

### P0-1 运营台租户详情、工单详情 500【实测】
- `/tenants/[tenantId]`、`/tickets/[ticketId]` 以及从租户列表点进去的详情页，在生产构建下都返回 HTTP 500（React #441：“Attempted to call parseJitState() from the server”）。
- 原因：服务端页面调用了 `'use client'` 模块里导出的纯函数 `parseJitState` / `parseTicketStatus`，见 [tenant-detail.tsx](../../apps/ops/src/components/workbench/tenant-detail.tsx) 和 [ticket-detail.tsx](../../apps/ops/src/components/workbench/ticket-detail.tsx)。单元测试没有经过 RSC 边界，所以没测出来（#1005 引入）。
- 修复：把这两个解析函数挪到不带 `'use client'` 的共享模块；再补一条对生产构建发 HTTP 请求的冒烟测试。

> （实测截图：ops 租户详情 500，原图留存于审计会话本地缓存）

### P0-2 官网 `/action/[token]` 500【实测】
- 原因和 P0-1 相同：[page.tsx](../../apps/www/src/app/action/%5Btoken%5D/page.tsx) 第 38 行调用了 [confirm-client.tsx](../../apps/www/src/app/action/%5Btoken%5D/confirm-client.tsx) 里导出的 `resolveActionLinkState`（#1006 引入）。`/legal/*` 正常。

> （实测截图：www action 500，原图留存于审计会话本地缓存）

### P0-3 运营台完全没有员工鉴权【实测】
- 不登录直接访问 `/`、`/tenants`、`/audit`、`/staff`、`/kyb`，全部返回 200。规格 I1-08 要求最小权限、强制 2FA、审计、敏感操作双人复核。对比之下，admin 的受保护路由会正确 307 跳到 `/login`。
- 目前它还是空壳、没接真接口，所以没有真实数据泄露；但只要接上接口就是高危漏洞。**必须先做鉴权，再接数据。**

### P0-4 买家站询盘表单在生产环境提交不成功【源码 + 实测】
- Worker 的 `/_api/inquiry` 表单路径要求带 `cf-turnstile-response` / `turnstileToken`（[api.ts](../../apps/storefront-worker/src/api.ts) 约 L291–339），但编译出来的联系表单里没有 Turnstile 组件，也没有令牌字段（renderer 里搜不到 turnstile）。
- 而且 Worker 的 CSP 是 `script-src 'self'`、`connect-src 'self'`、没有 `frame-src`（[http.ts](../../apps/storefront-worker/src/http.ts) L8），加上 Turnstile 时 CSP 也要放行 `challenges.cloudflare.com`。
- 失败时只显示通用的 “Error”，没有本地化。

> （实测截图：买家联系页，原图留存于审计会话本地缓存）

### P0-5 买家站真实发布缺页【源码 / Figma】
- `merchant-site-compile.ts` 没有传 `buyerPages`，所以 `/quote`、checkout、verify-account、payment、`/products`、`/factory`、`/oem-odm`、`/downloads`、`/privacy-center` 都不会生成（涉及 09 P01–P04、06 B06–B09/B11、BQ01）。这些模板 renderer 里已经写好了。演示站编译结果也印证了这一点：只有首页、联系、隐私、条款、404、询盘页，没有产品页和工厂页，也没有 zh-TW。

### P0-6 报价收款流程不完整【Figma / 源码】
- BX `/ac_` 约 110 帧和 P06：缺接受确认、修订、链接撤销/过期、退款/全额退款、争议、尾款里程碑、发货/完成，以及资料下载 `ac_dl*`。PDF 只有报价单和 PI，没有收据和退款单，也没有繁体版。

### P0-7 账号安全与合规拦截缺界面【Figma / 源码】
- 03 页的 oauth、verifyid、limited、recover / recoverhold、devices、switchorg、transfer、supportgrant、L07 都没有界面。
- 2FA（L03 / factor/setup）仍是设置页里的预览抽屉，抽屉里明写“后端 TOTP 绑定与校验服务待接入”。
- 协议重签拦截（L08、legal / legalhold、A1-09）：`packages/tenancy` 已有台账，前端没有拦截页和重签页。
- 域名 D07（37+37 帧）、F03/C8、OX14：身份核验、TXT/CAA、占用、健康事件、绑定/解绑都没有界面，`/site/domains` 只是静态说明，后端 C8 已经有了。

---

## 三、P1：功能缺口与体验缺陷

| # | 问题 | 证据 |
|---|---|---|
| 1 | admin / www / ops 都没有 CSP（已有 XFO、nosniff、Referrer、Permissions） | 实测响应头 |
| 2 | 运营台 05：没有一组算已实现。O31 申诉、O32 拒付、O34 恢复自动化、O35 来函、O17 删除、O30/O46 合规配置、F07/O06 完全没有；O41 导航编号挂错位置 | Figma |
| 3 | 钱包整条流程（F06W 约 115 帧、OW02–05/09/10、OX13、A5-05 首充）：现在只有 4 个只读抽屉 | Figma |
| 4 | 收款对账（D26/D40/D51、RD13–15 等）：收款单详情、水单核销、日结/月结导出、拒付裁决、PSP 沙箱切正式都没有 | Figma |
| 5 | 站点交付：定时发布、版本回滚/重发、版本审阅、质检报告页都没有。另外实测编辑器点“发布”后 3 秒内没看到反馈文字（可能是选择器点错了，需要人工确认） | Figma + 实测 |
| 6 | 社媒授权与发布（FRZ09/F08 Grant 448 帧等）基本没做 | Figma |
| 7 | 模型路由、预算、同意书（D42、F08.3 共 201 帧）未实现；DSAR 只是占位 | Figma |
| 8 | 询盘表单字段设计器（C3-12 共 63 帧）缺失，现在只有只读清单 | Figma |
| 9 | 编辑器无障碍：重复 id `root_text_title` / `root_textarea_description`，有一个 `select` 没有 label，有一个按钮没有可访问名称 | 实测 axe |
| 10 | 买家站联系、隐私、条款、404 页（en 和 zh-CN）都没有 H1 | 实测 |
| 11 | `/facts/incoterms`：没有企业档案时一进页面就弹 role=alert 的“未找到企业档案。”，也没有“去创建”的入口 | 实测 |

## 四、P2：小问题

- 已写好但没挂到页面的组件：[inquiries-notification-recovery.tsx](../../apps/admin/src/components) 对应 F04 的 8 种状态，products-content-states 对应 CT；商户内容工作台没有入口（170 帧里 128 帧未实现）。
- SEO 工作台全是本地状态，不保存也不发布；S03、F11/C9 未实现。
- 全局弹层：⌘K（OG02）、Toast（OG05）、手机底部弹层（OG08–10）、分享（OS01–04）、高敏操作二次验证（OX01）都没有；手机端 M03 询盘详情没有。
- 帮助、自助诊断、工单跟踪：接口已有，界面没有调用。
- T01、T02 没进 `BUILTIN_SITE_TEMPLATES`；插画素材没入库；F04 Nordlicht、BrightHome 两组待复核。
- 手机端点击区：admin 顶栏图标 40×40、部分按钮 38px，www 导航开关 38×36，ops 40px，都低于 Figma 规定的 44px。
- admin `/login` 和买家站首页没有“跳到主内容”链接。
- “演示”字样：`/marketing` 那处是“产品安装演示”视频，属正常用词；www 的 `/cases`、`/templates` 是有意保留的免责说明；买家 zh-CN 那处被 3 条锁定测试固定，需要所有者拍板。

## 五、已验证无问题
- XSS 探针（www `/action`、`/legal`，ops `/tenants`、`/tickets`）没有执行，也没有原样回显。`/login` 的 next / redirect / returnTo 参数不会开放重定向。
- admin 受保护路由正确跳登录。会话 Cookie 是 HttpOnly + SameSite=Lax；生产环境默认带 Secure（[profile.ts](../../apps/admin/src/server/profile.ts)），只有代理声明明文 HTTP 时才去掉，这是为测试服务器有意这样设计的。
- 买家 Worker 自带完整安全头（CSP、HSTS、nosniff 等）。
- 聊天组件：AI 身份提示、焦点停在对话框内、Esc 关闭后焦点回到按钮、断网有提示，都正常。
- 各端焦点可见；admin / www / ops 没有横向溢出；ops 未知路由正常显示 404。

---

## 六、建议任务批次

| 批次 | 任务 ID（建议） | 内容 | 规模 |
|---|---|---|---|
| **A（立即）** | `FIX-OPS-WWW-RSC-CLIENT-FN` | P0-1、P0-2：挪走解析函数，加生产构建 HTTP 冒烟测试，防止同类问题再出现 | 小 |
| **A** | `OPS-STAFF-AUTH-2FA` | P0-3：ops 员工登录、会话、中间件拦截、强制 2FA 骨架 | 中 |
| **A** | `D1-FORM-TURNSTILE-WIDGET` | P0-4：renderer 联系表单接入 Turnstile，放行 Worker CSP，错误文案本地化 | 中 |
| **A** | `BUYER-PAGES-PUBLISH-WIRE` | P0-5：`merchant-site-compile` 传 `buyerPages`，补演示站产品页和 zh-TW | 中 |
| B | `SEC-CSP-HEADERS` | 给三个 Next 应用加 CSP | 小 |
| B | `A11Y-EDITOR-BUYER-H1` | P1-9、P1-10、P1-11，加 skip link，点击区统一 44px | 小 |
| B | `ACCOUNT-SECURITY-SCREENS` / `LEGAL-RESIGN-GATE` / `DOMAIN-C8-UI` | P0-7 | 大 |
| C | `QUOTE-PAY-AC-FLOW` | P0-6 报价收款全流程和 PDF | 大 |
| C | 运营台、钱包、对账、社媒、模型路由、表单设计器、全局弹层 | P1-2 至 P1-8、P2 | 很大，需按 Figma 页拆分 |

> [!IMPORTANT]
> A 批（4 个任务）互不重叠，可以并行开蜂群处理，预计每个 1 个 PR。B、C 批涉及大量新界面，建议先按规程登记任务图，再分波处理。
