# 上线差距复盘：e05e90aa 之后的 27 个 PR

**本期新增了商户规格查询和询盘模板清单。买家页展示、商户回复草稿、询盘分配分别有本地验收，但本期未查到同一已部署版本从商品到回信的完整回执。**

沿用 [#579 的截点](LAUNCH-GAP-2026-12-13-POSTAB382973.md)，[本期区间](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/e05e90aa20fae449d4bee1b41aa7e9f80ae58549...83c481dc3cb4482771db008700945f448f19b528)为 (e05e90aa, 83c481dc]，截至 2026-12-13 10:16:00 UTC。主线第一父链共 **52 笔提交：27 个不同 PR、25 次台账归并**。排除仅登记的 #578、上期报告 #579 和仅附注的 #586 后，剩 24 项，其中 9 项改动业务代码或后台、15 项只补验收。下一期从 83c481dc 之后开始。

## 三条优先路径

1. **先核实测试服和预发的运行版本。** 按完整 SHA 查询 GitHub Actions 的 `push` 运行：截至 ecedbcdf 的 38 笔，加上此后的 14 笔，全部返回空列表。这包括 [#361 的接口合并](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/dfe2b84a7ae20d150924e6aa231276ff4e83c26c)。本期未查到自动部署回执，不代表当前服务器未部署；不含手动触发，也没有连接服务器。窗口外的 [#447 部署作业](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49073518240/job/150952249771)则明确在“部署前提不满足”失败，跳过代码同步、依赖安装、迁移、构建、重启和健康检查。下一步按[部署回执口径](../../infra/deploy/README.md)分别核对测试服、预发实际运行的 SHA、同步及迁移、构建、重启和健康检查。若验收后续版本，须确认其包含目标提交。后台健康不证明买家站点可用。
2. **商户录入到买家可见。** #361 只读分页查询已存规格组合，不能把这些行当作已确认的公开事实。[#584](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/584) 在本地用合成表格条目补证，核对重绑并重发后中英文才同时展示电压和频率；[#598](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/598) 关联 FAQ 正文、微数据和站内搜索，不是搜索引擎收录证明。下一步在已核验的同一版本，用合成商户从登录、导入原始文件、保存和重开商品开始，串起确认、预览、发布及买家读取。记录同一商品、事实版本和发布编号，复核旧稿在重发前保持原样、重发后两种语言与搜索一致，另一租户不变。
3. **买家询盘到回复送达。** [#592](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/592) 的进程内询盘在灯具角度由 60 度改为 90 度后，旧引用返回 422，新草稿使用更正值，首响时间仍为空。[#596](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/596) 在独立 PGlite 库核对地区规则调整后的归属、收件箱与审计；[#593](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/593) 的模拟浏览器只验证模板清单，未发信。这三项不是同一条端到端记录。下一步从受控买家站重复提交同一合成询盘，按同一询盘编号核对 PostgreSQL 幂等入库、正确销售可见、授权回复仅一次、首响时间与收件回执。沙盒收件与外部送达须分别记录。

## 合入内容与测试锁

按相对第一父提交的改动，每个 PR 只计一次。带页面组件的归后台，纯接口归业务；台账分片和锁文件不算业务代码。

| 类别 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务与接口 | 6 | #573 商品文案版本、#575 语言偏好权重、#577 到期跟进、#587 确认时间默认值、#585 区块位置校验、#361 规格分页 |
| 商户后台 | 3 | #574 主题保存顺序、#588 设置页更新日志、#593 询盘模板清单 |
| 仅验收 | 15 | #569 推送设备、#568 回复模板、#581 同一商机快照分别改期和预计金额及重放、#580 草稿恢复与发布、#582 社媒卡片、#590 审批续跑、#583 企业核验与收录指令、#584 家电规格、#589 主域切换、#592 回复事实更正、#591 双语文案交接、#597 断连后指标、#596 地区分配、#598 双语 FAQ、#594 邀请名额恢复 |
| 仅台账 | 2 | #578 登记变体清单格式任务，#586 补记 ENG-18 历史阻塞 |
| 复盘 | 1 | #579 上期报告 |

**27 份新增锁，对应 27 个不同的 TypeScript 测试文件。** #574、#588、#361 各两份，其余 21 项业务或验收各一份。每份锁及其文件从合并到截点的 Git 对象均一致，文件 SHA-256 逐一匹配。这里核验的是文件完整性，没有重跑业务套件。未取得[原盘点](agents/dot-fleet-briefs.md)完整逐项分值及权重，前台、后台、上线工程三项现值均未核定。

## 只读复核

在包含两端历史的仓库根目录运行以下脚本。它只读 Git 对象并输出有序清单，不能从 Git 推断部署结果。复核 Actions 时以每行第一列的完整 SHA 分别查询 `GET /repos/zscnyirui-code/saas-waimao-zhanqun/actions/runs?event=push&head_sha=<SHA>`。查询失败不算空列表；若有部署运行，另核对同一 SHA 的作业步骤和回执。

```bash
python3 - <<'PY'
from collections import Counter
import hashlib, json, re, subprocess

lo = "e05e90aa20fae449d4bee1b41aa7e9f80ae58549"
hi = "83c481dc3cb4482771db008700945f448f19b528"
def git(*args):
    return subprocess.check_output(["git", *args])
def check(ok, detail):
    if not ok:
        raise SystemExit("不符：" + detail)
def paths(a, b):
    return set(git("diff", "--name-only", "-z", a, b).decode().split("\0")) - {""}

rows = git("log", "--first-parent", "--reverse", "--format=%H %s", lo+".."+hi).decode().splitlines()
groups = {
    "业务": {573,575,577,587,585,361},
    "后台": {574,588,593},
    "仅验收": {569,568,581,580,582,590,583,584,589,592,591,597,596,598,594},
    "复盘": {579},
    "仅台账": {578,586},
}
manifest = "".join(row.split()[0] + "\n" for row in rows).encode()
check(hashlib.sha256(manifest).hexdigest() == "8b5ac194e0d544ec32396f7dd0d8e1be987871197ec48846f713102d3b313ae6", "查询 SHA 清单")
derived = {".eng/events.jsonl", ".eng/state.json", "BLOCKERS.md", "DEVELOPMENT.html", "HANDOVER.md", "PROGRESS.md", "TASKS.md"}
parent, seen, rollups = lo, set(), 0
counts, manifests, matched = Counter(), set(), set()
check(rows[37].split()[0] == "ecedbcdf3d1f63e7d1bef69ab06786c25455ad30", "查询分界")
for row in rows:
    sha, title = row.split(" ", 1)
    check(git("rev-parse", sha+"^1").decode().strip() == parent, sha)
    changes = paths(parent, sha)
    parent = sha
    if title == "chore(eng): 自动合并后归并 .eng/inbox/ 分片台账":
        check(all(p in derived or p.startswith(".eng/inbox/") for p in changes), sha)
        rollups += 1
        print(sha, "归并")
        continue
    m = re.match(r"Merge pull request #(\d+) ", title)
    check(m is not None, title)
    n = int(m[1])
    check(n not in seen and len(git("show", "-s", "--format=%P", sha).split()) == 2, title)
    seen.add(n)
    visible = {p for p in changes if not p.startswith(".eng/")}
    tests = {p for p in visible if p.endswith(".test.ts")}
    sources = visible - tests
    if not visible:
        check(len(changes) == 1 and all(p.startswith(".eng/inbox/") for p in changes), title)
        label = "仅台账"
    elif not sources:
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
    check(len(locks) == {578:0,579:0,586:0,574:2,588:2,361:2}.get(n, 1), title)
    check(len(tests) == len(locks), title)
    covered = set()
    for lock in locks:
        entries = json.loads(git("show", hi+":"+lock))["files"]
        check(len(entries) == 1 and lock not in manifests, lock)
        manifests.add(lock)
        for entry in entries:
            path = entry["path"]
            check(path in tests and path not in matched, path)
            for file in (lock, path):
                check(git("rev-parse", sha+":"+file) == git("rev-parse", hi+":"+file), file)
            check(hashlib.sha256(git("show", hi+":"+path)).hexdigest() == entry["sha256"], path)
            matched.add(path)
            covered.add(path)
    check(tests == covered, title)
added = set(git("diff", "--name-only", "-z", "--diff-filter=A", lo, hi).decode().split("\0"))
check({p for p in added if p.startswith(".eng/test-locks/")} == manifests, "新增锁集合")
check({p for p in added if ".test." in p} == matched, "新增测试集合")
result = (len(rows), len(seen), rollups, len(manifests), len(matched))
check(result == (52,27,25,27,27) and counts == {k:len(v) for k,v in groups.items()}, "总计")
print("提交、PR、归并、锁、文件", result, dict(counts))
PY
```
