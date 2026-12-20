# 独立交叉评审报告：TPL-T01-LIGHTING-8P

- **评审任务 ID**：`XR-TPL-T01-LIGHTING-8P`
- **原任务 ID**：`TPL-T01-LIGHTING-8P`（PR #1338，合并提交 `635ea28b`，锁测清单 `.eng/test-locks/tpl-t01-lighting-8p-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/renderer/src/builtin-template-t01.ts`
- `apps/renderer/src/builtin-site-templates.ts`
- `apps/renderer/tests/tpl-t01-lighting-8p.test.ts`
- `.eng/test-locks/tpl-t01-lighting-8p-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/tpl-t01-lighting-8p-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd /working_dir/c_0d439532830842d6/repo/apps/renderer && ./node_modules/.bin/vitest run tests/tpl-t01-lighting-8p.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`7 passed (7)`（1.76s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. 源码静态扫描（`apps/renderer/src/builtin-template-t01.ts`）
   - 十六进制硬编码色值（`#[0-9a-fA-F]{3,8}\b`）：零命中
   - 外链 URL（`https?://`）：仅 `T01_DEFAULT_BASE_URL = 'https://northlight-lighting.example.com'`
   - 危险 DOM/脚本调用（`innerHTML`、`dangerouslySetInnerHTML`、`eval(`、`new Function`）：零命中
   - 密钥/令牌模式：零命中

## 3. J2-04 六维清单

### 租户隔离
- `buildT01LightingCompileInput` 支持显式传入 `options.tenantId`（默认 `T01_DEFAULT_TENANT_ID = 00000000-0000-4000-8000-000000001100`），模板内 UUID 命名空间（`1100..1153`）与既有模板及 `T02`（`1200..1254`）严格隔离。
- `buildT01ModelInquiryHref` 对 `baseUrl`、`contactRoute` 与 `model` 执行规范化及 `encodeURIComponent(model)` 编码，仅生成基于同源 `baseUrl` 的查询参数与锚点链接。

### 权限矩阵
- 属纯静态买家站内置模板构建器与注册表导出，不涉及后台写权限或越权操作。
- 导出的 `T01_BUYER_LOCALES`、`T01_PAGE_ROLES`、`T01_PAGE_IDS`、`T01_PAGE_SPECS`、`T01_PAGES`、`T01_LIGHTING_TEMPLATE` 及 `ALL_BUILTIN_SITE_TEMPLATES` 均执行 `Object.freeze`，防止运行期篡改。

### 幂等性
- `buildT01ModelInquiryHref`、`buildT01ConfirmedFacts`、`buildT01Assets`、`buildT01LightingSiteSpec` 与 `buildT01LightingCompileInput` 均为纯函数，输出确定且可重复复现。
- 向后兼容注册清晰：`BUILTIN_SITE_TEMPLATES` 保持既有 8 套（`T03..T10`），`ALL_BUILTIN_SITE_TEMPLATES` 包含 `T01 + T03..T10` 共 9 套，并通过 `findBuiltinSiteTemplate` 统一检索。

### 错误处理
- 当 `T01_THEME_ID`（`lighting-studio`）缺失时 `buildT01LightingCompileInput` 与 `getSiteTemplateTheme` 显式抛出异常。
- `buildT01ModelInquiryHref` 在 `model` 为空或空白字符串时安全回退至 `T01_FLAGSHIP_MODEL`（`DL-12`），并对 `contactRoute` 自动补齐前导斜杠。
- 区块映射中的 `Chat` 组件按 D5 规划记为 `null`，避免引用未注册区块类型。

### 敏感数据
- 源码无任何真实密钥、口令、Token 或个人信息；联系邮箱使用 `.example.com` 域名的示例占位地址（`sales@northlight-lighting.example.com`）。
- 全部 24 张三语编译 HTML 产物零第三方脚本（`thirdPartyScriptCount === 0`）、零外链图片、零 `/_api/` 锚点泄漏、零“演示/模拟/demo/placeholder”文本。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 8 页模板规范）
- 8 页结构严格对齐 `SITE_PAGE_KINDS` 与 Figma 页 10（`112:256..112:1964`）及页 15 `BM/T01`（24 个唯一三语移动帧）：`Home / Collection / Model / About / Customization / Evidence / FAQ / Contact`。
- 绑定内置灯饰主题 `lighting-studio`（`Studio` 模式），通过 `themeSchema.parse` 与 `checkContrast`（WCAG 2.2 AA 4.5:1）；输出 CSS 含 `--color-primary: #0b4f8a;`、`--color-bg: #ffffff;`、`--color-border: #cbd5e1;`，无 `100vw` 或外链 URL；`builtin-template-t01.ts` 零硬编码十六进制色值，符合 Tokens v2。
- 全部 24 张三语 HTML 均具备 `<html lang="...">`、`<meta name="viewport" content="width=device-width, initial-scale=1">`、完整语义地标（`<header class="site-header">`、`<nav aria-label="Primary navigation">`、`<main id="main-content" class="site-main">`、`<footer class="site-footer">`）、非空本地化 `<h1>`、本地 `/media/` 图片及显式宽高属性，且通过性能预算审计。
- `zh-TW` 全部 8 页及 `/privacy`、`/terms` 合规页输出规范繁体中文，零简体字泄漏。
- 旗舰型号 `DL-12` 上下文完整贯穿 `Model`（`/products/dl-12`）与 `Contact`（`/contact`）三语询盘链路（`?model=DL-12#inquiry`、`SKU: DL-12`、`action="/_api/inquiry"`、`name="model"`）。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | 无 | — | 未发现阻塞性或功能性缺陷；所有 6 维及 Tokens v2 / 无障碍 / 8 页模板规范均核验通过 | — |

## 5. 结论

经独立代码审查与本地门禁实测，任务 `TPL-T01-LIGHTING-8P` 满足全部交付契约与 J2-04 六维要求，未发现缺陷，评审结论为 `APPROVED`。
