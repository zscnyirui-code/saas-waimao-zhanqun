# 上线差距复盘：8d3c8b61 之后的 27 个 PR

**本期最接近买家实际使用场景的证据，是本地发布后从买家页读回三个不同型号。** 测试从结构化数据开始，没覆盖真实文件上传；主线也未查到这一批提交的自动部署回执。下一步先核实运行版本，再用同一版本验收商户发布和买家询盘。

[固定窗口](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/8d3c8b61efec91851f57794326faf83c78c74c0b...ab38297316d816f74fe4a4f59ebcec5ced1ad934)为 (8d3c8b61, ab382973]，截至 2026-12-13 08:16:46 UTC。主线第一父链共 51 笔提交：27 个不同 PR 和 24 次台账归并。#530 是[上期复盘](LAUNCH-GAP-2026-12-13-POST3F8BD320.md)，只计入本期的报告类，另有 26 个 PR。下一期从 ab382973 之后开始。

## 三条优先路径

1. **测试服与预发版本。** 逐一核对 GitHub Actions 的 `push` 运行：截至 b7a89ca5 的 21 个完整 SHA 和之后的 30 个 SHA 查询均返回空列表，未查到 `deploy`。这不涵盖手动触发，也不证明服务器部署失败或仍在旧版本。按[部署回执判据](LAUNCH-GAP-AUTOMERGE-DEPLOY-RECEIPT.md)分别取得测试服和预发的同步、迁移、构建、重启、健康检查和运行 SHA；如果运行版本更晚，还需确认它包含目标提交。
2. **商户导入到买家目录。** [#536](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/536) 在本地通过向导、事实确认和发布接口，核对买家页 `/` 和 `/en` 中的 `00123`、`123`、`00012345678901234567` 各自对应正确的商品。#546 用后台 RPC 对照两款商品分别选中的功率来源与导出结果。两者都不是上传文件的验收。下一步在已核验版本上传一份同时含这三种型号和冲突功率的表格，核对商户确认、数据库、预览、买家目录与搜索结果逐一对应，另一租户不可见。
3. **买家询盘到商户回复。** [#533](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/533) 在 PGlite 中核对表单和邮件的同编号记录不误合并、同渠道重放不新增；#544 的本地 CRM 用例检查误标后恢复不重置两小时首响计时、不重复发回执。#523 的界面测试使用模拟响应，不能证明通知实际送达。下一步从已部署的买家页面提交并重试，核对只入库一次、销售可见范围与首响计时，再关联授权回复、沙盒收件和买家回执。沙盒收件不证明外部送达。

## 各 PR 相对第一父提交的主要改动

| 类别 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务实现与接口 | 9 | #520 敏感声明风险下限、#521 实拍位拒绝图库图片、#522 形式发票过期边界、#526 企业验证国家码、#527 商品素材关联分页、#528 变体规格去重、#537 自动保存保留撤销历史、#538 确认日期校验、#547 图片替代文本读取 |
| 商户后台 | 5 | #518 贸易术语、#424 新语言首存校验和移动端反馈、#523 提醒与升级时限、#535 自定义属性创建、#539 草稿保存反馈 |
| 买家站渲染 | 1 | #428 新增六类区块、扩展既有变体；渲染用例不代替浏览器视觉验收 |
| 仅验收 | 11 | #519 所有权交割、#529 企业补件申诉、#534 主图保留、#536 型号发布、#531 经营助手询盘统计、#533 跨渠道历史、#540 贸易条款交替保存、#541 预算冻结与返还、#542 工单诊断快照、#544 误标恢复、#546 导入冲突处理 |
| 复盘 | 1 | #530 上期报告 |

**26 份新增测试锁对应 27 个不同的 TypeScript 测试文件，路径和 SHA-256 全部匹配。** #424 一份锁包含两个文件，#530 无测试锁。此处核对截点内容，未重跑业务测试。未取得[原盘点](agents/dot-fleet-briefs.md)逐项评分表和权重，前台、后台、上线工程三项现值均未核定，不用合并数或测试数折算。

## 只读复核

在含两端历史的仓库根目录运行。脚本只读本地 Git 对象，按每个 PR 的源码路径、测试及锁核对分组。部署查询另用每行的完整 SHA 作为 `head_sha`，按 `event=push` 查询 GitHub Actions；如有部署运行，再核对实际执行的作业步骤。

```sh
python3 - <<'PY'
from collections import Counter
import hashlib, json, re, subprocess

lo = "8d3c8b61efec91851f57794326faf83c78c74c0b"
hi = "ab38297316d816f74fe4a4f59ebcec5ced1ad934"
def git(*args):
    return subprocess.check_output(["git", *args])
def check(ok, detail):
    if not ok:
        raise SystemExit("不符：" + detail)
def paths(a, b):
    return set(git("diff", "--name-only", "-z", a, b).decode().split("\0")) - {""}

rows = git("log", "--first-parent", "--reverse", "--format=%H %s", lo+".."+hi).decode().splitlines()
groups = {
    "业务": {520,521,522,526,527,528,537,538,547},
    "后台": {518,424,523,535,539},
    "渲染": {428},
    "仅验收": {519,529,534,536,531,533,540,541,542,544,546},
    "复盘": {530},
}
parent, seen, rollups = lo, set(), 0
counts, manifests, matched = Counter(), set(), set()
for row in rows:
    sha, title = row.split(" ", 1)
    check(git("rev-parse", sha+"^1").decode().strip() == parent, sha)
    changes = paths(parent, sha)
    parent = sha
    if title == "chore(eng): 自动合并后归并 .eng/inbox/ 分片台账":
        rollups += 1
        print(sha, "归并")
        continue
    m = re.match(r"Merge pull request #(\d+) ", title)
    check(m is not None, title)
    n = int(m[1])
    check(n not in seen, title)
    seen.add(n)
    visible = {p for p in changes if not p.startswith(".eng/")}
    tests = {p for p in visible if p.endswith(".test.ts")}
    sources = visible - tests
    if not sources:
        label = "仅验收"
    elif all(p.startswith("docs/") for p in sources):
        label = "复盘"
    elif any(p.startswith("apps/renderer/") for p in sources):
        label = "渲染"
    elif any(p.endswith(".tsx") for p in sources):
        label = "后台"
    else:
        label = "业务"
    check(n in groups[label], title)
    counts[label] += 1
    print(sha, n, label, *sorted(sources))
    locks = {p for p in changes if p.startswith(".eng/test-locks/")}
    check(len(locks) == (0 if n == 530 else 1), title)
    check(len(tests) == (2 if n == 424 else len(locks)), title)
    for lock in locks:
        entries = json.loads(git("show", hi+":"+lock))["files"]
        check(len(entries) == len(tests) and {e["path"] for e in entries} == tests, lock)
        manifests.add(lock)
        for entry in entries:
            path = entry["path"]
            check(path not in matched and hashlib.sha256(git("show", hi+":"+path)).hexdigest() == entry["sha256"], path)
            matched.add(path)
added = set(git("diff", "--name-only", "-z", "--diff-filter=A", lo, hi).decode().split("\0"))
check({p for p in added if p.startswith(".eng/test-locks/")} == manifests, "新增锁集合")
check({p for p in added if ".test." in p} == matched, "新增测试集合")
result = (len(rows), len(seen), rollups, len(manifests), len(matched))
check(result == (51,27,24,26,27) and counts == {k:len(v) for k,v in groups.items()}, "总计")
print("提交、PR、归并、锁、文件", result, dict(counts))
PY
```
