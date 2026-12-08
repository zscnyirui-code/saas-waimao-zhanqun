# 交叉评审报告：FIX-M-I6-C · PDF 压缩流主动动作检查与固定 IP 出站请求

- 任务编号：`FIX-M-I6-C`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`CHANGES_REQUESTED`

评审范围：PR #39（合并提交 `c893195`）及当前主线对应实现，涵盖 `docs/engineering/fix-m-i6-c-spec.md`、`packages/core/src/net-safety.ts`、`packages/growth-ops/src/i6-security-observability.ts`、`packages/storage-and-media/src/gateway.ts` 及 `.eng/test-locks/locks-fix-m-i6-c*.json`（5 份清单、8 个测试文件）。

## 必查六维清单（J2-04）

- [x] **租户隔离**：`pdfCompressedStreamReason`（`packages/core/src/net-safety.ts:631-706`）使用纯函数局部状态，无跨租户共享缓存；上传网关 `executePresignedUpload`（`packages/storage-and-media/src/gateway.ts:427-462`）在 `putObject` 与配额扣减前拦截恶意 PDF；`fetchPublicUrlPinned`（`packages/growth-ops/src/i6-security-observability.ts:1040-1146`）显式设置 `agent: false` 禁用全局 Keep-Alive 连接池，防止跨租户连接复用绕过 IP 固定校验。
- [x] **权限矩阵**：`@platform/core` 保持零 Node 内建模块依赖（通过可选 `inflate` 参数注入）；用户上传入口 `gateway.ts:427` 与沙箱检查 `i6-security-observability.ts` 均已接线注入带 `maxOutputLength` 与 `Z_SYNC_FLUSH` 的解压器；`fetchPublicUrlPinned` 强制 `https:` 协议、禁止 URL userinfo、强制覆盖任意大小写 `Host` 头，且采用原生 `https.request` 不自动跟随 3xx 重定向（杜绝 302 跳往 `169.254.169.254`）。
- [x] **幂等性**：`inspectUploadContent` 为确定性函数；`fetchPublicUrlPinned` 通过局部 `settled` 守卫保证超时、超限、流错误与正常结束至多结算一次。
- [ ] **错误处理**：存在高/中级缺陷：(1) `net-safety.ts:693-700` 在检查 `64 MiB` 扫描预算之前先将最多 `8×65=520` 个 `pngUnpredict` 变体全量分配进 `variants` 数组，约 10 KiB 的特制 PDF 即可在预算检查前触发 **4,160 MiB（> 4 GiB）内存爆炸与数十秒事件循环阻塞**（F1，高）；(2) `i6-security-observability.ts:1098-1102` 单侧剥离 `remoteAddress` 的 `^::ffff:` 且未做 IPv6 字节规范化，导致合法公网 `::ffff:` 映射字面量、双栈映射地址及非压缩/大写公网 IPv6 在请求已发出后 **100% 误抛 `AppError('forbidden')`**（F6，中）。
- [x] **敏感数据**：SSRF 与 PDF 拦截异常仅返回固定原因码与字节/耗时上限数字，不回显 PDF 载荷、响应体或 URL 查询参数；测试无真实商户数据与明文密钥（J2-08）。
- [ ] **规格逐条对照**：五轮锁定测试提交时序与 SHA-256 指纹核验全部合规（5 份清单 `ok: true`），规格明文划归 `FU-M-I6-PDF-NORMALIZE` 的残余（如 `stream` 后超 256 字节杂字节、`/DCTDecode`）不计入本轮缺陷；**但在本轮规格 `docs/engineering/fix-m-i6-c-spec.md` 明确承诺防住的 PNG 预测器还原（A′.2/A‴.2）、前一流末尾 `%` 跨对象吞噬防护（A⁗.1）、`/DecodeParms` 像素格式提取及 `/Fl` 缩写流失败关闭（A′.1）范围内，实测存在 3 处 `/JS` 漏检绕过（F2 高、F3 高、F4 中）及 1 处 `/Fl` raw deflate 漏检（F5 中）**。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高 | `packages/core/src/net-safety.ts:693-700` | F1：`PDF_SCAN_BUDGET_BYTES`（64 MiB）在 `for (bpp) for (cols) variants.push(pngUnpredict(...))` 双重循环全量预分配**之后**才检查。单流最大 `8 MiB` × `8 种像素格式` × `65 种列宽`（含原流共 521 份）可在触发预算拦截前瞬间分配 **4,160 MiB** 内存并同步阻塞主线程（实测 4,188 字节样例分配 328 MiB、耗时 3.95s）。应改为每次调用 `pngUnpredict` 前先累加 `scanned` 并核对预算，逐个扫描即释放，不再累积 `variants` 数组。 | 实测（纯内存构造最小 PDF 复现） | 待修复 |
| 高 | `packages/core/src/net-safety.ts:468-471` | F2：`pngUnpredict` 使用 `rows = Math.floor(data.byteLength / stride)` 向下取整，直接丢弃末尾不满 `stride`（`cols * bpp + 1`）的残行数据。当声明合法 `/Predictor 12 /Columns 200` 而压缩流解压后为 44 字节（1 字节行类型 + 43 字节差分编码的 `/JS` 对象流，或置于完整行之后的尾随半行）时，`rows = 0` 返回空数组，实测 `inspectUploadContent` 返回 `{ safe: true }`，而主流 PDF 阅读器流式解码仍还原残行触发 `/JS`。 | 实测（纯内存构造 PNG Up 差分半行 `/JS` 流复现） | 待修复 |
| 高 | `packages/core/src/net-safety.ts:577-623` | F3：第 578 行仅将 `pdfFailClosedReason` 在 `stripPdfComments` 之前跑了一遍，而 `PDF_PREDICTOR_RE`、`PDF_COLUMNS_RE`、`PDF_DECODEPARMS_RE` 仍只在去注释后的 `norm` 上提取。当前一流数据末尾紧跟 `%` 且不换行连接 `endstream endobj 5 0 obj << /Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns 11 >> >> stream`（或 `/Predictor 12`）时，`stripPdfComments` 将整行字典抹空，既不触发 `/Predictor 2` 失败关闭也不做 `pngUnpredict` 还原，实测藏有 `/JS` 的流返回 `{ safe: true }`，绕过规格 A⁗.1。 | 实测（纯内存构造 `%endstream` 跨对象 PDF 复现） | 待修复 |
| 中 | `packages/core/src/net-safety.ts:601-622` | F4：提取 `/DecodeParms` 内 `/Colors` 与 `/BitsPerComponent` 时在 512 字节窗口的首个 `>>` 处截断且 `close < 0` 时不失败关闭。当含合法嵌套空子字典 `/DecodeParms << /K <<>> /Predictor 12 /Colors 3 /Columns 15 >>`、字符串 `/K (>>)`、数组 `/DecodeParms [<<>> <<...>>]` 或超过 512 字节空白时，`/Colors 3` 被截断遗漏，`pixelFormats` 仅剩 `bpp=1`，使 `bpp=3` 预测器编码的 `/JS` 流漏检返回 `{ safe: true }`。 | 实测（纯内存构造 `bpp=3` 嵌套子字典 PDF 复现） | 待修复 |
| 中 | `packages/core/src/net-safety.ts:666` | F5：`declared` 仅匹配 `.includes('/flatedecode')`，未覆盖 PDF 标准缩写 `/Filter /Fl`（规格 A′.1 承诺支持 `/Fl`）。若流声明 `/Filter /Fl` 且采用无 2 字节 RFC 1950 头的 raw deflate 载荷（阅读器自动回退 raw deflate），`flateHeader` 与 `declared` 均为 `false`，跳过失败关闭直接放行。 | 读代码推断 | 待修复 |
| 中 | `packages/growth-ops/src/i6-security-observability.ts:1098-1102` | F6：`onResponse` 执行 `remote = (r.socket?.remoteAddress ?? '').replace(/^::ffff:/i, '')` 后用字符串 `verifiedIps.includes(remote)` 比对。当 URL 为合法公网映射字面量 `https://[::ffff:93.184.216.34]/x`（`verifiedIps` 为 `['::ffff:5db8:d822']`）、双栈解析器返回 `'::ffff:93.184.216.34'`、或解析器返回未压缩/大写公网 IPv6 时，静态与解析校验均放行，但在响应到达时 100% 误抛 `AppError('forbidden')`。应对两侧统一做 IPv4/IPv6 16 字节规范化后再比对。 | 实测（注入 `requestImpl` 模拟 socket `remoteAddress` 复现） | 待修复 |
| 低 | `packages/growth-ops/src/i6-security-observability.ts:1041-1046,1075,1098-1116` | F7：(a) `timeoutMs`/`maxResponseBytes` 正整数校验晚于 `assertSafePublicWebhookOrFetchUrl`（非法参数仍会先发起无超时 DNS 解析）；(b) 结尾带点的公网 FQDN（如 `https://api.example.com./`）会把结尾点带入 TLS SNI `options.servername`（违反 RFC 6066 §3）；(c) 第 1100 行因 `remoteAddress` 失败调 `fail()` 返回前尚未在 `r` 上挂载 `error` 监听器。 | 读代码推断 | 建议一并修复 |
| 低 | `packages/storage-and-media/src/gateway.ts:162`、`packages/core/src/net-safety.ts:804-820` | F8：纵深防御建议（超出本轮规格 A.3）：`assets` 目录允许 `application/octet-stream`，上传 `%PDF-` 内容时不会进入 PDF 分支（下载有 `attachment` + `nosniff` 保护，建议后续按 `%PDF-` 魔数同样触发 PDF 扫描）。 | 读代码推断 | 建议后续加固 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-c-tests.json`（及 `-review`、`-review2`、`-review3`、`-review4`，共 5 份清单全部 `ok: true`）
- 现有测试套件运行：`pnpm --filter @platform/core test`、`pnpm --filter @platform/growth-ops test`、`pnpm --filter @platform/storage-and-media test`（既有锁定用例全部通过；上述 F1–F4、F6 经独立内存变异探针复现）
- 统一验收门禁：`pnpm accept`
