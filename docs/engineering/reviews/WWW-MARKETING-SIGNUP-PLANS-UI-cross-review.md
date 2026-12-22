# 独立交叉评审报告：WWW-MARKETING-SIGNUP-PLANS-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `WWW-MARKETING-SIGNUP-PLANS-UI`（模块 `I7` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1266 / `da8990fd`（分支 `agent/agy2-www-marketing-signup-plans-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/www` 营销官网入驻漏斗（`join-funnel.tsx`、`join-handoff.ts`）与套餐/费率/案例页仅处理公开营销参数与白名单枚举上下文，不读取或写入任何特定租户的私有后台数据。

## 2. 权限矩阵

- 官网公开页严格采用单向安全交接跳转至商户后台 `/login`（`resolveSafeAdminLoginUrl`），强制校验 `http:` / `https:` 协议并拒绝 `//` 协议相对地址、`javascript:` 与开放重定向，不存在未授权访问后台接口的风险。

## 3. 幂等性

- `parseMarketingJoinHandoff`、`pickAttributionParams` 与 `parseJoinReferralParam` 均为纯函数参数归一化；用户反复切换计费周期（`monthly`/`annual`）、套餐档位（`starter`/`growth`/`scale`）或中英文语言时 URL 与视图状态收敛一致。

## 4. 错误处理

- `sanitizeParamValue` 自动截断超长参数（120 字符上限）并过滤 ASCII 控制字符，非白名单枚举值一律安全丢弃；静态扫描本次改动的 9 个 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，严格遵循 Tokens v2 与 `>=44px` 触控基线。

## 5. 敏感数据

- `join-handoff.ts` 明确仅透传白名单归因键（`utm_*` / `ref`）及合法格式邀请码/推荐码，严禁将邮箱、公司名称等敏感字段拼入查询字符串；全仓密钥扫描 0 处泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/www/src/app/join/page.tsx`、`join-funnel.tsx`、`join-handoff.ts`、`www-pricing-page.tsx`、`www-rates-page.tsx`、`www-cases-page.tsx`、`www-shell.tsx`、`www-mobile-drawer.tsx`、`language-switcher.tsx` 与双语文案文件。
- 中英文 `apps/www/src/components/messages/{en,zh-CN}.json` 键值 **594/594 完全对称**；锁测清单 `.eng/test-locks/www-marketing-signup-plans-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`）；`apps/www` 目标单测 **12/12 全部通过**，`tsc -p tsconfig.json --noEmit` 0 错误。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
