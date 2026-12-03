# FU-M-I6-PDF-NORMALIZE 目标行为（测试与实现共用）

背景：FIX-M-I6-C 的 `inspectUploadContent` PDF 检查是启发式扫描（见 `fix-m-i6-c-spec.md` A⁗.3–4 的残余）。本任务按 CLAUDE.md 原则 6 引入成熟开源解析器，**在启发式检查之后再加一道语义检查**，启发式检查保留不动（纵深防御）。

## 选型

- `pdfjs-dist`（Mozilla pdf.js，Apache-2.0，活跃维护），版本 `6.5.438`（发布满 14 天，满足 `minimumReleaseAge`）。它是浏览器实际使用的解析器，能解对象流、全部标准过滤器与预测器、交叉引用流、增量更新，并按阅读器的方式容忍不规范写法。
- 不选 `pdf-lib`：自 2021 年起无新版本。不选 qpdf：需系统级安装（CLAUDE.md 第 7 节）。

## A. 适配器：`@platform/adapters` 新增 PDF 主动内容扫描

```ts
export interface PdfActiveContentScanner {
  scan(bytes: Uint8Array, opts?: { timeoutMs?: number; maxBytes?: number }): Promise<PdfScanVerdict>
}
export type PdfScanVerdict =
  | { safe: true; pages: number }
  | { safe: false; reason: string; findings: readonly PdfFinding[] }
export interface PdfFinding { kind: 'javascript' | 'launch' | 'embedded_file' | 'submit_form' | 'import_data' | 'gotor' | 'uri_javascript' | 'xfa' | 'encrypted' | 'parse_error' | 'timeout' | 'too_large'; where: string }
export function createPdfjsActiveContentScanner(): PdfActiveContentScanner
```

1. **隔离运行**：解析在 `node:worker_threads` 的 Worker 里进行，`resourceLimits` 限制堆（如 `maxOldGenerationSizeMb: 256`），超过 `timeoutMs`（默认 15000）即 `worker.terminate()` 并判 `{ safe:false, findings:[{kind:'timeout'}] }`。Worker 崩溃、内存超限同样判 `safe:false`（`parse_error`）。大于 `maxBytes`（默认 50 MiB）直接 `too_large`，不进 Worker。
2. **pdf.js 安全选项**：`isEvalSupported: false`、`disableFontFace: true`、`useSystemFonts: false`、`enableXfa: false`、`stopAtErrors: false`（按阅读器方式容忍，才能看到阅读器会执行的东西）；不加载任何外部资源（`cMapUrl`、`standardFontDataUrl` 不给网络地址）。
3. **检查项**（命中即 `safe:false`，`findings` 记录种类与位置）：
   - 文档级 `getJSActions()` 非空、`getOpenAction()` 含 JavaScript 动作 → `javascript`；
   - 每页 `page.getJSActions()` 非空 → `javascript`；
   - 每页 `getAnnotations()`：带 `actions`（JavaScript）、`action` 为 Launch/GoToR/GoToE/ImportData/SubmitForm、`unsafeUrl` 以 `javascript:` 开头、文件附件注释 → 对应种类；
   - `getFieldObjects()` 里带 `actions` 的表单域 → `javascript`；
   - `getOutline()`（递归）里的 `action`/`unsafeUrl` 同上；
   - `getAttachments()` 非空 → `embedded_file`；
   - 含 XFA（`isPureXfa` 或 `allXfaHtml`）→ `xfa`；
   - 加密文档（打开时报 `PasswordException`，或无密码即可打开但带 `/Encrypt`）→ `encrypted`（无法完整审查，失败关闭）；
   - 解析失败（`InvalidPDFException` 等）→ `parse_error`。
4. 扫描器只读，不写盘、不联网，同一输入结果确定。

## B. 接线

1. `@platform/storage-and-media` 网关 `executePresignedUpload`：`inspectUploadContent` 通过后，若声明为 `application/pdf`，再调用注入的 `PdfActiveContentScanner`；`safe:false` 时抛 `AppError('invalid_input')`，不写存储、不计配额。网关工厂新增可选依赖 `pdfScanner`，**生产工厂默认使用 `createPdfjsActiveContentScanner()`**；测试可注入假实现。
2. `@platform/growth-ops` 的 `inspectUntrustedUploadInSandbox` 保持同步接口不变；新增 `inspectUntrustedUploadInSandboxAsync(input)`，在同步结果为 safe 且是 PDF 时追加扫描器检查。
3. 启发式检查结果为 `safe:false` 时不再调用扫描器（省资源）。

## C. 不做 / 如实记录

- 不渲染页面、不执行脚本；字体与图像解码层面的漏洞不在本任务内。
- 不在真实对象存储或生产流量上验证。

## A′. 修订（测试作者实测 pdfjs-dist 6.5.438 后的裁定）

实测发现 pdf.js 公开 API 有两处看不到危险动作，测试保留，实现按下列规则补足：

1. **注释 Launch / GoToR**：pdf.js 对 Launch、GoToR 不给 `action`，只给 `unsafeUrl`（如 `cmd.exe`）且 `url` 为空。规则：注释或大纲项带非空 `unsafeUrl`，其协议不是 `http:`、`https:`、`mailto:`（大小写不敏感，去首尾空白后判断），且不以 `javascript:` 开头时，判 `launch`；以 `javascript:` 开头判 `uri_javascript`。
2. **大纲项里被丢弃的动作**：pdf.js 的 `parseDestDictionary` 会丢掉大纲里的 JavaScript 等动作，返回 `dest`、`url`、`unsafeUrl`、`action`、`attachment`、`setOCGState`、`resetForm` 全为空的项。规则：大纲项（递归）在这些字段全空时判 `javascript`（`where` 写明“大纲项动作无法解析”），失败关闭。已知误判：仅作分组标题、不带任何目标的大纲项会被拒，记入残余。
3. 其余检查项不变。
