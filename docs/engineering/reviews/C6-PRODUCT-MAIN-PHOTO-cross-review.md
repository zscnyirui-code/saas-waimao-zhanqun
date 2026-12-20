# 独立交叉评审报告：C6-PRODUCT-MAIN-PHOTO

- **评审任务 ID**：`XR-C6-PRODUCT-MAIN-PHOTO`
- **原任务 ID**：`C6-PRODUCT-MAIN-PHOTO`（PR #1587，合并提交 `c43eca1461909b4fce807da996d72cec7374c534`，锁测清单 `.eng/test-locks/c6-product-main-photo-tests.json`）
- **实现作者（actor）**：`gemini-swarm`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/server/merchant-site-compile.ts`
- `apps/admin/src/server/editor-publish.ts`
- `apps/admin/src/app/editor/static-root-publish.ts`
- `apps/storefront-worker/src/index.ts`
- `packages/site-engine/src/edge-serving.ts`
- `packages/site-engine/src/types.ts`
- `apps/admin/tests/c6-product-main-photo.test.ts`
- `.eng/test-locks/c6-product-main-photo-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/c6-product-main-photo-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/c6-product-main-photo.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`1 passed (1)`（PGlite 真迁移全链路发布集成验收，耗时 5.96s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/C6-PRODUCT-MAIN-PHOTO-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过

## 3. J2-04 六维清单

### 租户隔离
- `merchant-site-compile.ts` 查询合格公开派生主图（`QualifiedProductMainPhotoRow`）严格限定于 `session.tenantId` 与当前站点商品集合；`packages/site-engine/src/edge-serving.ts` 新增的 `readObject` 入口先通过 `assertSafeIdentifier(input.tenantId, 'tenantId')` 校验租户标识再调用底层对象存储，杜绝跨租户读取。

### 权限矩阵
- 仅允许已获公开许可且已确认的衍生主图（`WEBP`/`AVIF`/`PNG`/`JPEG`）进入显式发布产物；未获许可或未确认对照品不绑定主图，防止未授权私有原图泄漏到公开买家站。

### 幂等性
- 发布产物按不可变版本前缀隔离写入 `binaryFiles`（`Uint8Array`）：全链路集成测试实测验证商品甲换图前已发版产物不变、重发后仅甲主图更新，且商品乙与旧版本派生图字节严格保持不变。

### 错误处理
- `edge-serving.ts` 在 `HEAD` 请求下不构造 `rawBody`、`storefront-worker/src/index.ts` 在空响应体状态（`HEAD`/`204`/`304`/`3xx`）下返回 `null`，非空二进制资源按 `new Uint8Array(edgeRes.rawBody)` 原样无损下发，避免 UTF-8 文本解码破坏图片字节；可选 `readObject` 缺失时安全返回 `null`。

### 敏感数据
- 仅下发公开许可的派生缩略图/主图字节与受控多语 `alt_text`，不暴露原始内部对象路径或未授权源文件；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含静态发布与边缘无损二进制下发）
- **显式发布与双语绑定**：完整贯通 `editor-publish.ts -> static-root-publish.ts -> merchant-site-compile.ts -> site-engine -> storefront-worker` 链路，中英目录页与详情页均正确绑定派生主图字节与替代文本。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行代码审阅与 PGlite 全链路双版本发布回归测试均未发现阻塞性或功能性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `C6-PRODUCT-MAIN-PHOTO`（PR #1587）严谨实现了显式发布时的合格公开派生主图绑定、租户安全对象读取与边缘二进制无损下发，PGlite 集成锁测与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
