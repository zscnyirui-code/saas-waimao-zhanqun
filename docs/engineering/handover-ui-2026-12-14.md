# 前端 UI 移交单（2026-12-14，同步至 `origin/main @ b6684314`）

> [!IMPORTANT]
> **后续路线已由第四轮报告取代**：[前端 UI 上线全量需求报告](frontend-ui-launch-2026-12-14/README.md)。它按 `main @ 3c8fc54` 复核了 4428 帧，拆出 197 个可领取的工作包，并给出波次排期、去重裁定、接口依赖和统一完成定义。本单 §四 只留作历史参考。

## 一、审计报告与明细（已入库）
- 第三轮前端 UI 缺口与漏洞任务报告：[frontend-ui-gaps-round3-2026-12-14.md](frontend-ui-gaps-round3-2026-12-14.md)
- Figma 19 页 4428 帧逐帧覆盖表：[figma-coverage-2026-12-14.md](figma-coverage-2026-12-14.md)
- Figma 文件：`7mr9fvY1SlHWP3QUu2ndvK`（通过环境变量 `FIGMA_PAT` 经只读 REST API `https://api.figma.com/v1/files/7mr9fvY1SlHWP3QUu2ndvK?depth=2` 拉取；严禁回显或落盘令牌）

## 二、已完成并合入 `main` 的修复（共 8+1 个 PR，无需重复）
| 批次 | 任务 ID | PR | 状态 | 说明 |
|---|---|---|---|---|
| A 批 P0 | `FIX-OPS-DETAIL-RSC-BOUNDARY` | #1195 | 已合入 | 修复 ops `/tenants/[tenantId]`、`/tickets/[ticketId]` 生产构建 500 |
| A 批 P0 | `WWW-W08-ACTION-ROUTE-RENDER` | #1174（dot4） | 已合入 | 修复 www `/action/[token]` 生产构建 500 |
| A 批 P0 | `D1-FORM-TURNSTILE-WIDGET` | #1199 | 已合入 | 买家联系表单按需懒加载 Cloudflare Turnstile、三语错误提示、CSP 放行 |
| A 批 P0 | `BUYER-PAGES-PUBLISH-WIRE` | #1200 | 已合入 | `merchant-site-compile.ts` 接入 `buyerPages`，自动生成多语言产品/工厂/OEM/下载/隐私中心页 |
| A 批 P0 | `OPS-STAFF-AUTH-2FA` | #1201 | 已合入 | 运营台 `proxy.ts` 鉴权中间件、HMAC-SHA256 签名 `ops_session` 与 `/login` 强制 TOTP 2FA |
| B 批安全 | `SEC-CSP-HEADERS` | #1203 | 已合入 | `admin`/`www`/`ops` 补齐 `Content-Security-Policy` 响应头 |
| B 批无障碍 | `A11Y-EDITOR-BUYER-H1` | #1204 | 已合入 | 买家基础页补齐语义化 `<h1>`、`/facts/incoterms` 空档案补齐跳转 `/facts` CTA |
| 第一波核心 | `DOMAIN-C8-UI` | #1205 | 已合入 | `/site/domains` 升级为 D07/F03-C8 自定义域名工作台 |
| 第一波核心 | `LEGAL-RESIGN-GATE` | #1206 | 已合入 | 新增 `/legal-hold`（L08 / A1-09 协议重大更新重签拦截与确认页） |

## 三、接手后立即收尾的 2 个开放 PR
1. **PR #1216**（`ADM-OVERLAY-TOAST-STEPUP`：OG05 全局 Toast + OX01 高敏二次验证弹窗）：`agents-ci` 已 **SUCCESS**，可直接合并进 `main`。
2. **PR #1217**（`SITE-DELIVERY-ROLLBACK-UI`：D08 定时发布排期与回滚）：**不要直接覆盖合并**！主线已合入接通真接口的 `apps/admin/src/app/site/releases/site-releases-console.tsx` 与 `/api/releases/[releaseId]/rollback`。需基于最新 `main` 改造 #1217，只把“定时发布排期（D08）”叠加集成到现有 `site-releases-console.tsx` 上。

## 四、后续三波 UI 剩余路线（基于 Figma 4428 帧审计：已实现 825 / 部分 1519 / 未实现 2084）
- **第一波收尾（上线必做）**：
  1. 合并 #1216、改造并合并 #1217；
  2. 账号安全 `03`：设置页 2FA 真实绑定与恢复码（`L03`）、找回账号/受限/设备管理/切换组织/支持授权；
  3. 全局弹层 `07`：⌘K 命令面板（`OG02`）、手机底部弹层（`OG08–10`）、分享弹层（`OS01–04`）。
- **第二波（商业化闭环）**：
  1. 报价收款 `09`（`BX /ac_*` 约 110 帧、`D26` 收款单/水单核销/退款与争议、收据与退款单 PDF 及繁体版）；
  2. 钱包全流程 `F06W`（转账凭证、自动充值、超额授权、退款、争议）；
  3. 商户内容工作台 `CT`（挂载已写的 `products-content-states.tsx`、`inquiries-notification-recovery.tsx`）与事实溯源/版本比对（`F02/D36`、`D45`）。
- **第三波（运营与增长，受 `B-005`/`B-007` 外部凭据约束）**：
  1. 运营台 `05` 接真实接口，补齐 `O31`/`O32`/`O34`/`O35`/`O36`/`O46`；
  2. SEO 工作台 `13` 接真实保存/发布接口与指标；
  3. 模型路由与同意书（`D42`/`F08.3`）、询盘表单字段设计器（`C3-12`）、社媒授权与发布（`FRZ09/F08`）。

## 五、本地复现环境命令
```bash
PORT=4099 STACK_ONLY=none node tools/dev/stack.mjs          # 启动 PG（54329）、跑迁移、灌演示数据
APP_PROFILE=local pnpm --filter @platform/ops build          # admin、www 同理
node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/ops exec next start -p 3303
```

## 六、硬性规范（照 `AGENTS.md`）
- 认领任务与记录进度带 `--actor`，业务 PR 用 `.eng/inbox/<TASK>.json`（schema 1）登记，不直接手改 `.eng/events.jsonl`、`.eng/state.json`、`HANDOVER.md`、`DEVELOPMENT.html`。
- TDD 测试先行并用 `node tools/eng/collab.mjs lock-tests ... --out .eng/test-locks/<name>-tests.json` 锁定；禁止修改既有锁定测试、已应用迁移与冻结接口。
- 改前端前先跑 `node tools/dev/mwg.mjs search`；服务端 `page.tsx` 禁止从 `'use client'` 导入纯函数；改 `apps/renderer` 必跑 `pnpm --filter @platform/launch-readiness test` 保证视觉基线零漂移。
- PR 标题带 `[任务ID]`，正文不含字面量 `agents-pr`；不回显 `$FIGMA_PAT`；双池额度耗尽停下等重置，不换账号。
