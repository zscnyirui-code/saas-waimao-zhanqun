# 独立交叉评审报告：C1-BLK2

- **评审任务 ID**：`XR-C1-BLK2`
- **被评审任务**：`C1-BLK2`（买家站首批扩展区块与第二轮 6 类区块 40 变体、Mobile 390px/RTL 渲染、表单无障碍与多语言搜索路由）
- **评审日期**：2026-12-14
- **评审结论**：`APPROVED`（未发现高/中级缺陷，无需登记修复分片）
- **核心核查文件**：
  - `apps/renderer/tests/c1-blk2-blocks.test.ts`
  - `apps/renderer/tests/c1-blk2-round2-blocks.test.ts`
  - `apps/renderer/tests/c1-blk2-form-label-dom.test.ts`
  - `apps/renderer/tests/c1-blk2-search-locale-route.test.ts`
  - `.eng/test-locks/locks-c1-blk2-tests.json`、`.eng/test-locks/locks-c1-blk2-round2-tests.json`

## 1. 租户隔离
- 静态站点编译器按单站点发布输入（`SiteSpec` + `Theme` + `defaultLocale`）完全离线编译生成静态 HTML/CSS 产物，无跨租户全局缓存共享或运行时跨租户状态泄露。
- 站内搜索与订阅表单均生成相对站点根路径（如 `/search`、`/zh-CN/search`），不会错误指向其他租户主机名。
- **结论**：通过。

## 2. 权限矩阵
- 买家站渲染产物为纯静态公开页，不包含管理端会话令牌、内部操作接口或跨租户管理入口。
- 营销订阅表单严格要求独立未勾选同意框（`required` 且无默认 `checked`），符合买家主动授权边界。
- **结论**：通过。

## 3. 幂等性
- `compileStaticSiteRelease` 对同一发布输入产生确定性静态 HTML、规范链接（`rel="canonical"`）与资源路径；多语言搜索页面在目标语言正文缺失回退英文时仍稳定输出对应语言路径（如 `/zh-CN/search`），保证重复编译结果一致。
- **结论**：通过。

## 4. 错误处理
- `c1-blk2-form-label-dom.test.ts` 验证即使页面前置区块使用了与默认输入 ID 冲突的区块 ID（如 `updates-email`、`help-q`），订阅邮箱输入框与搜索框仍能保持文档级唯一 ID 与正确 `<label>` 绑定，避免 DOM ID 冲突导致无障碍与表单点击失效。
- 覆盖原生 `<dialog closedby="any">`、`<details>/<summary>`、WCAG 2.2.2 跑马灯暂停控件与 `prefers-reduced-motion: no-preference` 动效门控。
- **结论**：通过。

## 5. 敏感数据
- 买家站零第三方脚本注入，视频采用点击加载模式，首屏 JS 控制在 `<= 70 KB` 预算内，不存在未经同意的第三方追踪器或商户内部敏感字段泄露。
- **结论**：通过。

## 6. 规格逐条对照
- 对照 `SITE-BLOCKS §1.6` 与 C1 买家站规格：
  1. 补齐 Purchase / Consult / Catalog / GlobalTrade / OverlayPanel / Showcase 6 类区块（共 40 变体）及既有 11 类扩展区块变体：已验证。
  2. Mobile 390px 响应式触控目标 `>= 48px` 与 RTL 支持：已验证。
  3. 订阅与搜索表单在 DOM 解析下具备真实可解析 `<label>` 且避免全局 ID 冲突：已由 `c1-blk2-form-label-dom.test.ts` 验证。
  4. 多语言搜索路由在默认英文/默认中文及正文回退场景下均准确指向当前语言已发布搜索页（`GET /search` / `GET /zh-CN/search` / `GET /en/search`）：已由 `c1-blk2-search-locale-route.test.ts` 验证。
- **结论**：通过。

## 遗留低级观察（非阻塞）
- 无高/中/低级阻塞缺陷；后续新增强制区块或表单字段时建议继续复用 DOM 级 label 唯一性断言模式。
