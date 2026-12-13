# 上线差距复盘：ab382973 之后的 26 个 PR

**本地买家站已能演练关键内页缺失后的自动回滚；本期未查到测试服自动部署回执。** 即使后台健康检查通过，也要另验买家站点。当前[测试服部署脚本](../../infra/deploy/deploy.sh)检查的是后台和数据库，不是买家 Worker 的页面和询盘入口。

沿用 [#554 的截点](LAUNCH-GAP-2026-12-13-POST8D3C8B61.md)，[本期区间](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/ab38297316d816f74fe4a4f59ebcec5ced1ad934...e05e90aa20fae449d4bee1b41aa7e9f80ae58549)为 (ab382973, e05e90aa]，截至 2026-12-13 09:18:25 UTC。主线第一父链共 50 笔提交：26 个不同 PR、24 次台账归并。扣除上期报告 #554，另有 25 个 PR，其中 12 个改动业务或后台，13 个只增加验收。下一期从 e05e90aa 之后开始。

## 三条优先路径

1. **测试服与预发。** 截至 a815db7f 的 26 个完整 SHA 与之后的 24 个 SHA，逐笔查询 GitHub Actions 的 `push` 运行，50 笔都返回空列表。本窗没有可核对的 `deploy` 作业。窗口外的 [#447 作业](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49073518240/job/150952249771)则有明确结果：“部署前提不满足”失败，代码同步及依赖安装、迁移、构建、重启、健康检查均跳过。那次未部署，不代表当前服务器状态。本期查询不涵盖手动触发。按[所有者流程及回执口径](../../infra/deploy/README.md)，分别取得测试服、预发的运行 SHA、实际部署步骤与健康检查结果。若运行的是后续版本，还要确认其包含目标提交。
2. **商户编辑到买家目录。** [#570](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/570) 在本地 Worker 验证两页英文文案整批确认后，只有显式发布才改变买家页；撤销草稿也不改变已发布内容。#571 用预制提案测试过期 AI 建议不能覆盖新稿，没有调用真实模型。[#567](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/567) 在本地以首页 200、中文联系页 404 触发站点版本切回，核对另一站点不变和修正版再发布。它不证明服务器回滚或缓存刷新。下一步在已核验版本用合成商户完成开通、文件导入、预览和发布，核对目录、搜索、双语联系页、另一租户隔离及更新前已缓存的页面。
3. **买家询盘到商户回复。** #570 检查询盘提示和链接，没有提交询盘。[#556](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/556) 只在本地比对已审报价、双语形式发票与锁定收款户；#560 只读展示争议举证清单。两者都不证明回信、收款或举证已送达。下一步从已部署的买家页面重复提交同一合成询盘，核对仅一条入库记录、授权销售可见、首响时间正确，并用同一关联编号核对商户回复、沙盒收件和买家回执。沙盒结果不得标作外部送达。

## 每个 PR 按相对第一父提交的主要改动计一次

| 类别 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务逻辑与接口 | 8 | #549 商品详情、#548 变体属性格式、#552 联系电话前导零、#550 同值编辑保留撤销历史、#551 企业故事编辑基线、#562 改站操作列表校验、#561 小家电声明风险下限、#572 字段顺序与版本差异 |
| 商户后台 | 4 | #446 自动保存与版本管理、#440 整站样式和 AI 编辑、#560 争议举证清单、#571 过期及跨语言提案拦截 |
| 仅验收 | 13 | #543 实拍图位、#545 步骤重试回读、#555 改址后双语入口、#557 证书墙选取、#556 形式发票、#558 周报配置回执、#553 向导接力、#559 协议历史、#567 冒烟回滚、#566 双语术语、#564 分享摘要、#565 流量对账、#570 整批文案发布 |
| 复盘 | 1 | #554 上期报告 |

新增 **27 份测试锁，覆盖 30 个不同的 TypeScript 测试文件**。#560、#571 各两份锁；#446、#440 各一份锁，分别覆盖两个和三个文件；#554 无锁。每个 PR 的测试路径集合、截点文件 SHA-256 均匹配。只核对了文件，没有重跑业务套件。未取得[原盘点](agents/dot-fleet-briefs.md)的逐项评分表与权重，前台、后台、上线工程三项现值均未核定。

## 只读复核

在含两端历史的仓库根目录运行。脚本只读 Git 对象，逐笔输出 SHA 和分类。部署查询另按每行完整 SHA 作为 `head_sha`，以 `event=push` 查询 GitHub Actions 运行；有部署作业时核对步骤，不把跳过算作成功。

```sh
python3 - <<'PY'
from collections import Counter
import hashlib, json, re, subprocess

lo = "ab38297316d816f74fe4a4f59ebcec5ced1ad934"
hi = "e05e90aa20fae449d4bee1b41aa7e9f80ae58549"
def git(*args):
    return subprocess.check_output(["git", *args])
def check(ok, detail):
    if not ok:
        raise SystemExit("不符：" + detail)
def paths(a, b):
    return set(git("diff", "--name-only", "-z", a, b).decode().split("\0")) - {""}

rows = git("log", "--first-parent", "--reverse", "--format=%H %s", lo+".."+hi).decode().splitlines()
groups = {
    "业务": {549,548,552,550,551,562,561,572},
    "后台": {446,440,560,571},
    "仅验收": {543,545,555,557,556,558,553,559,567,566,564,565,570},
    "复盘": {554},
}
parent, seen, rollups = lo, set(), 0
counts, manifests, matched = Counter(), set(), set()
check(rows[25].split()[0] == "a815db7ff98ab5161c2970cdeb74f8cf27f9eeb7", "查询分界")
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
    elif any(p.endswith(".tsx") for p in sources):
        label = "后台"
    else:
        label = "业务"
    check(n in groups[label], title)
    counts[label] += 1
    print(sha, n, label, *sorted(sources))
    locks = {p for p in changes if p.startswith(".eng/test-locks/")}
    check(len(locks) == {554:0, 560:2, 571:2}.get(n, 1), title)
    check(len(tests) == {446:2, 440:3}.get(n, len(locks)), title)
    covered = set()
    for lock in locks:
        entries = json.loads(git("show", hi+":"+lock))["files"]
        check(bool(entries) and lock not in manifests, lock)
        manifests.add(lock)
        for entry in entries:
            path = entry["path"]
            check(path in tests and path not in matched, path)
            check(hashlib.sha256(git("show", hi+":"+path)).hexdigest() == entry["sha256"], path)
            matched.add(path)
            covered.add(path)
    check(tests == covered, title)
added = set(git("diff", "--name-only", "-z", "--diff-filter=A", lo, hi).decode().split("\0"))
check({p for p in added if p.startswith(".eng/test-locks/")} == manifests, "新增锁集合")
check({p for p in added if ".test." in p} == matched, "新增测试集合")
result = (len(rows), len(seen), rollups, len(manifests), len(matched))
check(result == (50,26,24,27,30) and counts == {k:len(v) for k,v in groups.items()}, "总计")
print("提交、PR、归并、锁、文件", result, dict(counts))
PY
```
