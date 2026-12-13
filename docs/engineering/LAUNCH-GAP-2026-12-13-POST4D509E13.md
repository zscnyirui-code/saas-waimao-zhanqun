# 上线差距复盘：4d509e13 之后的 26 个 PR

**主线新增了 11 项业务实现和 9 项界面改动，但没有证据表明这批版本已在测试服跑通。** [上次复盘](LAUNCH-GAP-2026-12-13-POST381.md)以 [4d509e13](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/4d509e131d3b80958a70665041c5b3c00f0217c2) 为终点。本次从其下一笔起算，到 [79524eda](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/79524eda006af2ed884f2ba61c276e6f4bfbf5e4) 为止（含，2026-12-13 05:21:44 UTC）。主线第一父链共 33 笔：26 个 PR，另有 7 次台账自动归并。#443 在本窗口内合入，但它复盘的是上一批，不以其合并时间切分。

## 三条优先路径

| 路径 | 已有证据及限制 | 下一项验收 |
| --- | --- | --- |
| 测试服与预发 | 窗口内最后一个合并提交 #422（ea36c4e）的 [测试服部署作业](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49071228950/job/150945018772) 在“部署前提不满足”失败。代码同步和依赖、迁移、构建、重启、健康检查均跳过。只说明这次未部署，不能判断服务器现有版本或具体缺少哪项前提。 | 分别核对测试服、预发的目标提交、迁移、构建、重启、健康检查和服务器版本回执。若实跑的是后续版本，核对其包含所验提交。 |
| 商户开通到买家目录 | [#426](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/426) 修正向导跳过空值后候选与原商品错位；#419 把商品表格文字纳入搜索索引。#427 和 #444 的进程内验收分别走到买家端条款正文、文章重发后正文切换。#439 区分子域已分配与路由已挂载。均不能证明真实域名、翻译或整条目录路径已上线。 | 在同一已核验版本，用合成商户串联注册、空值导入、商品事实回读、预览、发布、目录搜索，核对买家看到的型号与源行一致。 |
| 买家询盘到商户回复 | #408 只读取通知渠道绑定状态；#431 只按当前成员读取到期商机；#414 校验形式发票金额。没有一项可替代询盘提交、分派、回复和送达回执。 | 用同一合成询盘核对表单提交与重放去重、数据库回读、授权销售接手、回复进入沙盒收件箱。沙盒回执不作真实送达或结算证据。 |

## 按第一父提交净改动归类

每个 PR 只按主变化记一次。实现随带的测试不另算独立验收。

| 类别 | 数量 | PR |
| --- | ---: | --- |
| 业务实现 | 11 | #414 形式发票合计、#418 商品文案读取、#406 域名待验证绑定、#419 搜索表格文字、#426 向导候选归属、#408 通知绑定状态、#430 企业故事编辑基线、#431 到期商机、#439 平台子域诊断、#441 图片替代文本读取、#442 价格有效期校验 |
| 界面主改 | 9 | #417 已保存版本、#429 后台基础组件、#425 编辑器沙盒提示、#420 短信错误提示、#434 编辑器拖放、#437 语言覆盖、#438 官网注册入口、#432 手机后台、#436 运营台三态 |
| 独立验收 | 2 | #427 买家条款链接、#444 文章发布切换 |
| 纯登记 | 2 | #433 周报收件人、#435 页脚举报；此处只计登记，不计实现 |
| 复盘 | 1 | #443 上一窗口证据 |
| 工程自动化 | 1 | #422 收窄检查范围并改善错误诊断；未测线上请求降幅，不据此认定限流已消失 |

23 份新增锁定清单对应 23 个新增测试文件（22 个 `.test.ts`、1 个 `.test.mjs`），在截点逐一计算 SHA-256，路径集合和摘要全部相符。这是内容核对，不是本轮全量测试执行记录。界面文件合入也不是浏览器或视觉验收。未取得[原盘点](LAUNCH-GAP-2026-12-13.md)的逐项权重，**不重算上线百分比**。

## 截点后的更正（不计入上述 26 个 PR）

#434 的代码已合入，但原分片尝试从 ready 直接转到 passed，在截点被隔离。[#456](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/456) 随后清理隔离记录、补登说明并增加提前校验。[9b296ed](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/9b296ed081e43505b78014d9adb3b980649c35e6) 的 C3-PUCK-DND-CANVAS 状态仍为 ready；这不是验收通过或任务完成的标记。下一次复盘仍从 79524eda 之后开始。

## 只读复核

在包含两端提交的完整仓库根目录执行。命令只读 Git 对象，不切换工作区；第一条列出全部第一父提交，第二条逐个列出合并的净路径，最后核对新增测试与锁。

```sh
lo=4d509e131d3b80958a70665041c5b3c00f0217c2
hi=79524eda006af2ed884f2ba61c276e6f4bfbf5e4
git log --first-parent --reverse --format='%H %s' "$lo..$hi"
git rev-list --first-parent --merges "$lo..$hi" | while read -r m; do
  echo "$m"
  git diff --name-status "$m^1" "$m"
done
python3 - "$lo" "$hi" <<'PY'
import hashlib, json, subprocess, sys
lo, hi = sys.argv[1:]
def git(*args):
    return subprocess.check_output(["git", *args])
added = git("diff", "--name-only", "--diff-filter=A", "-z", lo, hi).decode().split("\0")
tests = {p for p in added if p.endswith((".test.ts", ".test.mjs"))}
locks = [p for p in added if p.startswith(".eng/test-locks/") and p.endswith(".json")]
matched = set()
for path in locks:
    for file in json.loads(git("show", hi + ":" + path))["files"]:
        name = file["path"]
        digest = hashlib.sha256(git("show", hi + ":" + name)).hexdigest()
        if digest != file["sha256"] or name in matched:
            raise SystemExit("摘要不符或目标重复: " + name)
        matched.add(name)
if matched != tests or len(locks) != 23 or len(tests) != 23:
    raise SystemExit("新增锁与测试集合不符")
print(len(locks), len(matched))
PY
```
