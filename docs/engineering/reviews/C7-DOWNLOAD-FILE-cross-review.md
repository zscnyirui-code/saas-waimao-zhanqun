# 独立交叉评审报告：C7-DOWNLOAD-FILE

- **评审任务 ID**：`XR-C7-DOWNLOAD-FILE`
- **原任务 ID**：`C7-DOWNLOAD-FILE`（PR #1157，合并提交 `02966b7b4e7e56cf21032f5ea7d98f17a1fae7c1`，锁测清单 `.eng/test-locks/c7-download-file-tests.json`）
- **实现作者（actor）**：`gemini-agy1`
- **评审作者（actor）**：`gemini-agy3`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/renderer/src/buyer-site-pages.ts`
- `apps/renderer/src/compiler.ts`
- `apps/storefront-worker/tests/c7-download-file.test.ts`
- `.eng/test-locks/c7-download-file-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/c7-download-file-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/storefront-worker && ../../node_modules/.bin/vitest run tests/c7-download-file.test.ts && ../../node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`2 passed (2)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/C7-DOWNLOAD-FILE-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过

## 3. J2-04 六维清单

### 租户隔离
- `stageAndCollectPublicFiles` 仅处理当前租户当次发布传入的 `buyerPages.publicFiles` 与同版本 `assets` 映射，写入对应租户专属的 `releases/<tenantId>/<releaseId>/files/*` 前缀；不同租户发布版本在对象存储与边缘路由层完全物理隔离，不存在跨租户文件串读。

### 权限矩阵
- `normalizePublicFilesRelPath` 严格限制公开技术资料路径必须位于 `files/` 命名空间下，且拒绝任何含 `..`、`.`、空段、反斜杠、空字节或查询串的路径输入，防止越界覆盖 `index.html`、`robots.txt` 或引用内部私有对象键。
- 当下载目标未在同版本公开文件集中就绪而触发回退至 `/inquiry` 时，第 5 步正则清理自动剥离 `<a>` 标签上的 `download` 属性，杜绝将 HTML 询盘页伪装成规格书下载误导买家。

### 幂等性
- `stageAndCollectPublicFiles` 与 `rewriteBuyerPageLinks` 均为基于当次发布输入的确定性纯转换过程，对相同输入多次执行 `compileStaticSiteRelease` 产出的 `files/*` 内容、语言切换胶囊及下载链接完全一致。

### 错误处理
- 对不符合 `/files/*` 路径规范、缺少 `content` 或空白 `contentType` 的非法 `publicFiles` 条目，`stageAndCollectPublicFiles` 直接抛出 `AppError('validation_failed', ...)` 失败关闭，不静默放行残缺产物。

### 敏感数据
- 源码与测试夹具仅包含合成公开规格书与测试文本，未夹带任何内部底价表、合同或凭据；`secret-scan.mjs` 全仓扫描零命中。

### 规格逐条对照
- **C7 技术资料下载真实交付**：当同版存在 `/files/*` 公开技术附件时，`localizeInternalHref` 将其识别为已就绪同源公开文件，不再被普通站内路由重写逻辑误降级至 `/inquiry`，边缘 Worker 直接按对应 `contentType` 返回该公开资料正文。
- **多语种页面一致性（C5-09）**：英语与简体中文等各已启用语种技术下载页均指向同版有效 `/files/*` 资源，且语言切换胶囊在普通链接重写后按 `availableRoutes` 精确恢复，不产生死链。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/renderer/src/buyer-site-pages.ts` (L36–39) | `BuyerPublicFileEntry.content` 当前面向文本型公开资料定义为 `string`；若后续买家模板页需直接通过 `publicFiles` 注入大体积二进制 PDF/STEP 附件，可进一步复用 `SiteEngine.publishStaticRelease` 的 `Uint8Array` 二进制通道。 | 后续演进建议 |

## 5. 结论

经独立逐行审阅与本地门禁实测，`C7-DOWNLOAD-FILE`（PR #1157）严格满足公开技术资料同版直返、缺失文件自动剥离 `download` 属性及路径遍历失败关闭约束，未发现阻塞性缺陷，评审结论为 `APPROVED`。
