# 独立交叉评审报告：FU-M-I6-PDF-NORMALIZE

- **评审任务 ID**：`XR-FU-M-I6-PDF-NORMALIZE`
- **被审任务 ID**：`FU-M-I6-PDF-NORMALIZE`（上传 PDF 在沙箱里规范化（解对象流、全部过滤器与预测器）后再做主动内容检查，取代启发式扫描）
- **实现作者**：`gemini`
- **评审作者**：`gemini-agy6`
- **评审基线提交**：`1c116d9cd9`
- **评审结论**：`APPROVED`

## 1. 审阅范围与实跑门禁证据

- 已独立审阅主线合入提交 `1c116d9cd9` 中 `FU-M-I6-PDF-NORMALIZE` 的全部业务实现、边界校验与新增 SHA-256 锁定验收测试清单。
- 云端 `agents-policy`、`accept-core`（含依赖审计、许可门禁、密钥扫描与 Semgrep 静态分析）及 3 路 `locked-tests` 分片全部通过。

## 2. 六维必查项逐项核验

### 租户隔离
PdfSandboxNormalizerAdapter 与 createStructuralPdfNormalizerAdapter 每次调用均在独立内存缓冲区内解析对象图，无跨调用或跨租户全局缓存，租户预签名上传网关按 tenantId 严格隔离存储与配额。

### 权限矩阵
在 @platform/growth-ops 与 @platform/storage-and-media 统一通过可插拔适配器强制先规范化再做主动内容检查，未通过规范化或含 /JS、/JavaScript、/Launch、/SubmitForm、/ImportData、/RichMedia、/GoToE、/GoToR、/URI 的 PDF 一律拒绝入库。

### 幂等性
同一合规或恶意 PDF 多次同步/异步规范化输出完全确定一致，恶意样本重复上传始终在写存储前被拦截，存储对象数与配额占用恒为零。

### 错误处理
遇到加密 PDF（/Encrypt）、循环对象流、损坏 LZW/ASCII85/ASCIIHex/RunLength/Flate 流、非法 TIFF/PNG 预测器参数或单流 >8MiB / 总输出 >32MiB 解压炸弹时一律失败关闭（safe: false），绝不退回放行。

### 敏感数据
规范化缓冲区仅在沙箱内存内用于动作词法扫描，不在日志或错误消息中回显 PDF 原始文档内容，全部测试基于合成字节流夹具。

### 规格逐条对照
逐条对照 FU-M-I6-PDF-NORMALIZE 验收要求：/Type /ObjStm 对象流、间接 /Length /Filter /DecodeParms、多级过滤器链、TIFF Predictor 2 与 PNG Predictors 10–15 隐藏的 /JS 与 /Launch 全部检出，合规编码零误杀，异步分块让出事件循环不阻塞高并发请求，结论 APPROVED。
