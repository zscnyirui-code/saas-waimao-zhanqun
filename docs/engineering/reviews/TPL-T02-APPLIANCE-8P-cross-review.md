# 独立交叉评审报告：TPL-T02-APPLIANCE-8P

- **评审任务 ID**：`XR-TPL-T02-APPLIANCE-8P`
- **原任务 ID**：`TPL-T02-APPLIANCE-8P`（PR #1343，合并提交 `ce532a56`，锁测清单 `.eng/test-locks/tpl-t02-appliance-8p-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/renderer/src/builtin-template-t02.ts`
- `apps/renderer/src/builtin-site-templates.ts`
- `apps/renderer/src/index.ts`
- `apps/renderer/tests/tpl-t02-appliance-8p.test.ts`
- `.eng/test-locks/tpl-t02-appliance-8p-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/tpl-t02-appliance-8p-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd /working_dir/c_0d439532830842d6/repo/apps/renderer && ./node_modules/.bin/vitest run tests/tpl-t02-appliance-8p.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`10 passed (10)`（4.88s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. 源码静态扫描（`apps/renderer/src/builtin-template-t02.ts`）
   - 十六进制硬编码色值（`#[0-9a-fA-F]{3,8}\b`）：零命中
   - 外链 URL（`https?://`）：仅 `T02_DEFAULT_BASE_URL = 'https://brightway-appliances.example.com'`
   - 危险 DOM/脚本调用（`innerHTML`、`dangerouslySetInnerHTML`、`eval(`、`new Function`）：零命中
   - 密钥/令牌模式：零命中

## 3. J2-04 六维清单

### 租户隔离
- `buildT02ApplianceCompileInput` 支持显式传入 `options.tenantId`（默认 `T02_DEFAULT_TENANT_ID = 00000000-0000-4000-8000-000000001200`），模板内 UUID 命名空间（`1200..1254`）与既有模板相互隔离。
- `renderT02TermsPreviewPage` 通过 `sanitizeSameOriginReturnHref` 拦截跨站 URL（非 `/` 开头或 `//` 协议相对）、`/_api/` 内部接口路径及控制字符（`\r\n\t`），异常时回退到当前语言的同源首页路径。

### 权限矩阵
- 属纯静态买家站内置模板构建器与预览页渲染器，不涉及后台写权限或越权操作。
- 导出的 `T02_APPLIANCE_TEMPLATE`、`T02_PAGE_SPECS`、`T02_PAGE_IDS`、`T02_TERMS_PREVIEW_FIGMA_NODES`、`FULL_BUILTIN_SITE_TEMPLATES` 及 `renderT02TermsPreviewPage` 返回对象均执行 `Object.freeze`，防止运行期篡改。

### 幂等性
- `buildT02ModelInquiryHref`、`buildT02InquiryContext`、`buildT02ConfirmedFacts`、`buildT02Assets`、`buildT02ApplianceSiteSpec`、`buildT02ApplianceCompileInput` 与 `renderT02TermsPreviewPage` 均为纯函数，输出确定且可重复复现。
- 向后兼容注册清晰：`BUILTIN_SITE_TEMPLATES` 维持 8 套（`T03..T10`）、`ALL_BUILTIN_SITE_TEMPLATES` 维持 9 套（`T01 + T03..T10`），仅在 `FULL_BUILTIN_SITE_TEMPLATES`（10 套：`T01 + T02 + T03..T10`）与统一查找函数（`findBuiltinSiteTemplate`、`getBuiltinSiteTemplate`、`resolveBuiltinSiteTemplate`、`findBuiltinSiteTemplatesForIndustry`）中接入 `T02`。

### 错误处理
- 当 `T02_THEME_ID`（`appliance-minimal`）缺失时显式抛出明确异常。
- `approvedTermsText` 为空或未提供时，按 `FRZ09-UI-DESKTOP-TERMS` 诚实展示缺文案预览状态并标记 `noindex, nofollow`，不编造法务条款。
- `renderT02TermsPreviewPage` 中所有动态插值文本（`brandName`、`productSku`、`returnHref`、`approvedTermsText` 与本地化文案）均经 `escapeHtml` 转义，避免 XSS 注入（已由单测验证 `<script>alert(1)</script>` 被安全转义）。

### 敏感数据
- 源码无任何真实密钥、口令、Token 或个人信息；联系信息使用 `.example.com` 域名的示例占位配置。
- `sitemap.xml` 与编译产物无第三方脚本、无外链图片、无 `/_api/` 锚点泄漏。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 8 页模板规范）
- 8 页结构严格对齐 `SITE_PAGE_KINDS` 与 Figma 页 10（`113:255..113:1700`）及页 15 `BM/T02`（24 个唯一三语移动帧）：`Home / Collection / Model / About / Customization / Evidence / FAQ / Contact`。
- 绑定内置主题 `appliance-minimal`（`Fresh` 模式），通过 `themeSchema.parse` 与 `checkContrast`（WCAG 2.2 AA 4.5:1），且 `builtin-template-t02.ts` 零硬编码十六进制色值，符合 Tokens v2。
- 桌面（`2247:16880`）与手机（`2213:127891`）双端 `renderT02TermsPreviewPage` 使用 CSS 自定义属性、逻辑属性（`min-block-size: 44px`、`min-inline-size: 44px`、`inset-inline-start` 等）、跳转主内容链接、`aria-current="page"`、`role="status"`、`aria-labelledby` 与 `@media (prefers-reduced-motion: reduce)`，并通过 `auditBuyerTemplateHtml` 零违规审计。
- 旗舰型号 `AF-55` 与 `productSku="AF-55"` 询盘上下文完整贯穿 `Model`（`/products/af-55`）与 `Contact`（`/contact`）三语链路；全站 24 张三语 HTML 通过 `validateSite` 零错误零警告及性能预算检查；`zh-TW` 零简体字泄漏。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | 无 | — | 未发现阻塞性或功能性缺陷；所有 6 维及 Tokens v2 / 无障碍 / 8 页模板规范均核验通过 | — |

## 5. 结论

经独立代码审查与本地门禁实测，任务 `TPL-T02-APPLIANCE-8P` 满足全部交付契约与 J2-04 六维要求，未发现缺陷，评审结论为 `APPROVED`。
