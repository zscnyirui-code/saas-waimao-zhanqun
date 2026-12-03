# FIX-M-I6-C 目标行为（测试与实现共用）

来源：M-I6 交叉评审第 6 节“函数返回 `verifiedIps`，但没有按这些 IP 固定连接的 fetch，防不住 DNS 重绑定”，以及 FIX-M-I6-B 留下的“PDF 压缩对象流里的 /JS”。
Webhook 未注入解析器时的默认 DNS 复核由 PR #34（FIX-M-I6-DNS）处理，不在本任务内。

## A. PDF 压缩流里的主动动作（`@platform/core` 的 `inspectUploadContent`）

1. 入参新增可选字段 `inflate?: (data: Uint8Array, maxOutputBytes: number) => Uint8Array`。
   `@platform/core` 保持不依赖 Node 内置模块，解压由调用方注入；`inflate` 解出的字节超过 `maxOutputBytes` 时应抛错。
2. 不传 `inflate` 时行为与现在完全一致（已有锁定测试不变）。
3. 传了 `inflate` 且声明为 `application/pdf`、魔数通过时：
   - 找出每个 `stream … endstream` 段，其前面的字典含 `/FlateDecode`（含 `#xx` 转义写法，如 `/Fl#61teDecode`）的，用 `inflate` 解压后，对解出的内容做与原文相同的检查：
     `/JavaScript`、`/JS`、`/Launch`（名字可 `#xx` 转义、大小写不敏感，`/JSON` 这类前缀相同的名字不算），以及夹带的 HTML 或脚本标记。
     命中即 `{ safe: false }`，原因写明在压缩流里发现。
   - 对象流（`/Type /ObjStm`）与普通流同样处理。
   - 解压出的内容本身又是 PDF 片段时只解一层，不递归。
   - 解压炸弹：单个流解出上限 8 MiB，整份累计上限 32 MiB，流个数上限 1000；超过任一上限判 `{ safe: false }`（失败关闭）。
   - `inflate` 抛错（数据损坏、超限）判 `{ safe: false }`，原因写明压缩流无法解压，失败关闭。
   - 不含 `/FlateDecode` 的流、不含任何流的 PDF：照旧只做原文检查。
   - 其他过滤器（`/LZWDecode`、`/ASCIIHexDecode` 等）本任务不解，保持原文检查，交付说明里如实写“未覆盖”。
4. 正常的、压缩流里没有主动动作的 PDF 仍为 `{ safe: true }`（不要误杀）。
5. 接线：`@platform/storage-and-media` 网关与 `@platform/growth-ops` 的 `inspectUntrustedUploadInSandbox` 调 `inspectUploadContent` 时注入基于 `node:zlib` `inflateSync`（`maxOutputLength`）的实现。

## B. 固定 IP 的出站请求（`@platform/growth-ops`）

服务对象（`createI6SecurityObservabilityService` 返回的那个，以实际导出名为准）新增方法：

```ts
fetchPublicUrlPinned(
  rawUrl: string,
  init?: {
    method?: string                // 默认 GET
    headers?: Record<string, string>
    body?: string | Uint8Array
    timeoutMs?: number             // 默认 10000
    maxResponseBytes?: number      // 默认 5 MiB
    resolveIps?: (hostname: string) => Promise<readonly string[]>
    requestImpl?: PinnedRequestImpl // 测试注入；默认 node:https.request
  },
): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array; connectedIp: string }>
```

1. 先走与 `assertSafePublicWebhookOrFetchUrl` 相同的校验（仅 https、静态公网、解析后每个 IP 都是公网），失败抛 `AppError('forbidden')` 并计入 SSRF 拦截计数。
2. 建连只用校验过的 IP：传给 `requestImpl` 的选项里 `lookup` 是一个只返回 `verifiedIps` 中地址的函数，**不再做第二次 DNS 解析**（防 DNS 重绑定）；
   `hostname` 与 `servername`（TLS SNI）保持原主机名，`Host` 头为原主机名（含非默认端口），证书按原主机名校验（不关闭证书校验）。
   URL 本身是 IP 字面量时直接连该 IP。
3. 不跟随重定向：3xx 原样返回状态与 `location` 头，由调用方决定（调用方若要跟随，必须对新地址重新调用本方法）。
4. 响应体超过 `maxResponseBytes` 时中止请求并抛 `AppError`（不返回截断内容）；超时同样中止并抛 `AppError`。
5. 返回值里的 `connectedIp` 是实际连接的地址，必须属于 `verifiedIps`。
6. 调用方传入的头里如有 `host`（不分大小写）一律以原主机名覆盖，不能借头部改目标。

`PinnedRequestImpl` 的形状与 `node:https.request(options, callback)` 一致（返回可写的请求对象，回调给出可读的响应流）；测试用假实现捕获 `options` 并调用 `options.lookup` 来断言。

## A′. 安全审查后的修订（2026-12-03，取代 A.3 中“按字典里的 /FlateDecode 找流”的做法）

预审实测：按字典识别过滤器可被注释或字符串里的假 `stream`、字典里的 `obj`、超长字典、间接 `/Filter`、过滤器链、PNG 预测器绕过，且向后搜索是平方级耗时。改为不解析字典、失败关闭：

1. **逐个 `stream` 关键字尝试解压**：对文件里每个 `stream` 关键字（前面不是 `end`），跳过其后的空格、`\r`、`\n`，若紧接的两字节是合法 zlib 头（`CMF & 0x0f == 8`、`(CMF*256+FLG) % 31 == 0`），就把从这里到文件末尾的**视图**（不复制）交给 `inflate`（zlib 在流结束处自行停止）。不跳到 `endstream`，所以假 `stream` 吞不掉后面的真流。解压抛错即失败关闭。
2. 解出的内容：原文同样的检查；若内容整体是十六进制文本（`/ASCIIHexDecode` 链）先解十六进制再查；按 PNG 预测器还原后再查一遍，列宽取文件中出现过的所有 `/Columns n`（再加默认 1，去重后最多 16 个）。
3. **失败关闭**（判 `safe:false`，原因写明“不支持的 PDF 编码，已拦截”）：
   - `#xx` 还原后的全文出现非图像过滤器 `/ASCIIHexDecode`、`/AHx`、`/ASCII85Decode`、`/A85`、`/LZWDecode`、`/LZW`、`/RunLengthDecode`、`/RL`、`/Crypt`；
   - 出现 `/Encrypt`（加密 PDF 无法检查内容）；
   - `/Predictor` 的值为 2（TIFF 预测器）或是间接引用；`/Columns` 的值是间接引用或不同取值超过 16 个。
   - `stream` 关键字超过 1000 个。
4. 线性：每个关键字只做常数量的工作加一次有界解压；向后搜索一律不用。单流解出上限 8 MiB、累计 32 MiB 不变。
5. 接线方的 `inflate` 用 `inflateSync(data, { maxOutputLength, finishFlush: constants.Z_SYNC_FLUSH })`：被截断的流也能拿到已解出部分（阅读器同样会宽容处理），数据损坏仍抛错。

## B′. 安全审查后的修订

- `connectedIp` 在收到响应时立即从 `res.socket.remoteAddress` 读取，读不到或不在 `verifiedIps` 内一律失败关闭，不再回退到 `verifiedIps[0]`。
- `timeoutMs`、`maxResponseBytes` 必须是正的有限整数，否则抛 `AppError('invalid_input')`。

仍未覆盖（如实记录）：`/DCTDecode` 等图像编码内的数据、非 PNG 的其他预测器组合、需要真正渲染才会暴露的结构；彻底的办法是按 CLAUDE.md 原则 6 在沙箱里用 qpdf 或 pdf.js 规范化后再扫，另行登记。

## A″. 第二轮复审后的修订（2026-12-03）

本节是启发式检查的最后一轮加固；彻底方案（沙箱里用 pdf.js 或 qpdf 规范化后再扫）登记为后续任务 `FU-M-I6-PDF-NORMALIZE`。

1. **多级 Flate**：解出的内容开头若又是合法 zlib 头，继续解，最多 3 层；第 4 层仍是 zlib 头即失败关闭。每层产出都计入累计上限。
2. **解出内容同样过失败关闭检查**：A′.3 的非图像过滤器、`/Encrypt`、`/Predictor`、`/Columns` 规则对每个解出的内容（含多级）同样执行，其中的 `/Columns` 取值并入列宽集合。
3. **间接引用的解码参数**：原文或解出内容里 `/Filter`、`/F`、`/DecodeParms`、`/DP` 的值是 `N G R` 时失败关闭。
4. **数字与注释**：`/Predictor`、`/Columns`、`/Colors`、`/BitsPerComponent` 后的数字按 `[+-]?\d+(\.\d*)?` 解析，名字与值之间允许空白和 `%` 注释（到行尾）。`/Predictor` 不是 1、10–15 之一即失败关闭（含 2、负数、小数）。`/Columns` 不在 1..65536 内即失败关闭。出现 `/Colors` 不为 1 或 `/BitsPerComponent` 不为 8 的取值，且文件里有 `/Predictor`（原文或解出内容）时失败关闭。
5. **`stream` 行尾**：`stream` 关键字到换行之间出现空格、CR、LF 以外的字节时失败关闭。
6. **扫描预算**：原文检查之外，所有解出内容及其变体（十六进制还原、各列宽的预测器还原）送去做主动内容检查的字节数合计不超过 64 MiB，超出即失败关闭；十六进制还原只在内容长度为偶数且至少含一个 `0-9` 以外的十六进制字符或其中有空白分隔时才做。
7. 误拦：字符串里出现 `/Encrypt` 等文字、`stream` 超 1000 个的大文档会被拦，作为已知代价记录。

## A‴. 第三轮复审后的修订（2026-12-03）

1. **去掉正则回溯（严重）**：所有参数检查前，先用线性扫描把 `%` 到行尾的注释替换成等长空白（字符串 `( … )` 里的 `%` 不算注释，按括号深度与 `\` 转义线性跟踪；扫描本身有界、线性），之后的正则里不再出现 `%` 分支，空白用单层 `[\s\0]*`，不得有嵌套量词。任何 PDF（含 `'%'.repeat(64)` 一类构造）参数检查须在 100ms 量级内完成。
2. **`/Colors`、`/BitsPerComponent` 只在解码参数字典里判断**：只看 `/DecodeParms` 或 `/DP` 之后、最近一个 `>>` 之前（不超过 512 字节）的内容。预测器还原按每像素字节数 `bpp = ceil(Colors × BPC / 8)` 计算，行宽 `ceil(Colors × BPC × Columns / 8)`；支持 Colors 1–4、BPC 8 与 16；其他组合（含 BPC 1、2、4）与预测器同时出现时失败关闭。图像字典自身的 `/BitsPerComponent` 不再参与判断。
3. **列宽种数上限提到 64**，CPU 由 64 MiB 扫描预算兜底。
4. **不再按行尾失败关闭**（取代 A″.5）：对每个词法上的 `stream` 关键字，在两个位置各尝试一次 zlib 头：跳过空白（含 `\t`、`\f`、`\0`）后的位置，以及其后第一个换行（256 字节内）之后的位置。这样 `stream\t\n`、`stream%c\n` 等写法里的真流同样会被解压检查，而 `/Title (Live stream guide)`、XMP 里的 `data stream for` 不再误拦。
5. **缩写过滤器名**（`/AHx`、`/A85`、`/LZW`、`/RL`、`/Fl` 等）在内联图像 `BI … ID` 段内（向前 512 字节内有 `BI` 记号且其后未出现 `ID`）不算；在其他位置仍按 A′.3 失败关闭（pdf.js 在普通流的 `/Filter` 里也接受缩写）。
6. 已知误拦（作为代价记录，彻底方案见 `FU-M-I6-PDF-NORMALIZE`）：字符串里出现 `/Encrypt` 等过滤器文字；`stream` 关键字超过 1000 个的大文档。

## A⁗. 第四轮复审后的修订（2026-12-03，最后一轮）

1. 失败关闭类检查（长、短非图像过滤器名，`/Crypt`，`/Encrypt`，`/Filter`、`/F`、`/DecodeParms`、`/DP` 的间接引用）在**剥离注释前**的原文上也执行一遍，剥离前后任一处命中即拦（防止流数据末尾的 `%` 把后面一行抹掉）。
2. 缩写过滤器名的 `BI … ID` 内联图像豁免只用于解出的内容，原文里不豁免。
3. 已知误拦：未压缩内容流里的内联图像使用缩写过滤器名（如 `/F /A85`）会被拦（实际内容流几乎都压缩）。
4. 残余（归 `FU-M-I6-PDF-NORMALIZE`）：`stream` 关键字后先跟超过 256 字节的杂字节或注释再换行的流，以及其他需要按 `/Length` 定位或完整解析的写法。
