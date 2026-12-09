# FIX-M-I6-F 规格：结构化日志与通用脱敏的低级余项、security.txt 字段校验

来源：FIX-M-I6-E 安全预审低级余项与 `docs/engineering/reviews/FIX-M-I6-E-cross-review.md` 的低-A 至低-F。只改 `packages/growth-ops/src/i6-security-observability.ts` 与 `packages/growth-ops/src/ops-panorama-impl.ts`。不改已有锁定测试；与已有锁定契约冲突时以已有锁定测试为准并在实现备注里写明。

## A. `emitStructuredLog`
1. `level` 只接受接口声明的枚举值；其他值抛 `AppError('invalid_input')`。
2. `requestId`、`traceId`：类型不是字符串或不合 `LOG_ID_RE` 时写 `[INVALID_ID]`；合格式但整体是 7 位以上纯数字（手机号、卡号形）时也写 `[INVALID_ID]`。存入的是校验过的字符串本身，不再存原值对象。
3. `tenantId`：合 UUID 格式时统一转小写后存（`listTenantLogs` 同样按小写匹配）；非法仍抛 `invalid_input`。
4. 上下文清洗不得抛错：读取属性（getter）抛错时该值写 `[UNREADABLE]`，不让原始 Error 冒出。
5. `Date` 不论在不在白名单键下都写 `[REDACTED]`（白名单不含时间字段）。`Error` 只留 `name`，且 `name` 只在属于标准错误名（Error、TypeError、RangeError、SyntaxError、ReferenceError、AppError 等内置或本项目已知错误类名）时保留，否则写 `[REDACTED]`。
6. 白名单键下的数值：`statusCode` 只收 100–599 的整数，`durationMs`、`count`、`attempt` 只收 0–10^9 的有限数，超出写 `[REDACTED]`；白名单键下的数组整体写 `[REDACTED]`。
7. 非白名单键的键名一律换成 `[key_n]`（不再保留标识符形状的键名）；白名单键名原样。
8. 白名单字符串值总预算：单条日志所有字符串值合计不超过 2048 字符，超出部分写 `[TRUNCATED]` 标记。
9. `Buffer`、TypedArray、`ArrayBuffer`、`DataView` 不展开，写 `[BINARY]`。

## B. `redactSensitivePayload`
1. 对象键名清洗：键名本身含邮箱、7 位以上数字串、IBAN、身份证号形，或经 `redactTextValue` 会被改写时，换成 `[key_n]`。
2. 自由文本补漏：IBAN 识别大小写不敏感，允许单个空格、连字符或无分隔分组，含全角字母数字时先做 NFKC 再判；身份证识别 15 位旧号、18 位（末位 X 大小写）、以空格或连字符分组、全角数字。
3. 键名黑名单补 displayName、realName、holderName、accountHolder、cardholder、legalName、consignee、buyer、street、city、zip、postcode、dob、birthday、idNo、documentNumber（大小写与下划线、连字符变体按现有规则归一）。emailAddress、ipAddress 照现有规则处理即可，不要求改变。
4. `Error` 的 `message` 视为自由文本经同一套文本脱敏。

## C. `renderWellKnownSecurityTxt`
复用 `renderSecurityTxt` 的校验规则：字段须是字符串，trim 后非空且无换行与控制字符；`securityEmail` 须合邮箱格式；`canonicalUrl` 须是 `https:` 网址；`expiresIso` 须是 ISO 8601 时间且晚于服务的当前时间。违反抛 `AppError('invalid_input')`。输出格式保持现状（Contact、Expires、Preferred-Languages、Canonical 四行）。

## 测试
非实现方编写并锁定 `.eng/test-locks/locks-fix-m-i6-f-tests.json`：新文件 `packages/growth-ops/tests/fix-m-i6-f.test.ts`，覆盖 A1–A9、B1–B4、C 的拒绝与放行两面，以及跨租户日志隔离回归。测试数据用合成占位值，密钥形字面量用拼接避免密钥扫描。不涉及数据库。
