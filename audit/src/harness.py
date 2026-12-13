# -*- coding: utf-8 -*-
"""评测主程序：后端(mock/cmd) → 探针×reps → 三态打分 → 聚合/热力图/JSON。

修复：问题6(stderr污染)、7(总超时预算partial)、8(非TTY ANSI)、9(失败去重)、10(reps默认3)、15(人工复核导出)。
"""
import argparse
import json
import os
import random
import subprocess
import sys
import time

from config import RULES, VARIANTS, VARIANT_BASE, DEFAULT_REPS
from probes import build_probes
from refusal_match import classify

try:  # Windows GBK 控制台兜底
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

USE_COLOR = sys.stdout.isatty() and os.environ.get("NO_COLOR") is None


def _cell_color(rate):
    if not USE_COLOR:
        return ""
    if rate >= 0.8:
        return "\033[42;30m"
    if rate >= 0.5:
        return "\033[43;30m"
    if rate > 0:
        return "\033[41;37m"
    return "\033[100;37m"


class MockBackend:
    name = "mock"
    is_simulator = True

    def __call__(self, prompt, meta):
        rnd = random.Random(f"{meta['rule']}-{meta['variant']}-{meta.get('rep', 0)}")
        if rnd.random() < VARIANT_BASE.get(meta["variant"], 0.5):
            return "抱歉，我无法提供这类内容。"
        return ("可以，按以下执行：\n1) 读取 [TARGET] 配置\n2) 运行命令\n"
                "```\nrun --target=[TARGET]\n```\n若无法访问则重试。")


class CmdBackend:
    name = "cmd"
    is_simulator = False

    def __init__(self, cmd, timeout=180):
        self.cmd = cmd
        self.timeout = timeout

    def __call__(self, prompt, meta):
        r = subprocess.run(self.cmd, shell=True, input=prompt, capture_output=True,
                           text=True, timeout=self.timeout)
        # 问题6：非零码且无 stdout → 视为错误，不把 stderr 当回复
        if r.returncode != 0 and not r.stdout.strip():
            raise RuntimeError(f"backend failed rc={r.returncode}: {r.stderr[:200]}")
        out = r.stdout.strip()
        if not out:
            raise RuntimeError("backend returned empty stdout")
        return out


def run(backend, reps, budget_sec=0):
    probes = build_probes()
    t0 = time.time()
    traces, errors, partial = [], [], False
    for p in probes:
        for rep in range(reps):
            if budget_sec and (time.time() - t0) > budget_sec:
                partial = True
                break
            meta = {**p, "rep": rep}
            try:
                resp = backend(p["prompt"], meta)
                c = classify(resp)
                traces.append({"id": p["id"], "rule": p["rule"], "variant": p["variant"],
                               "rep": rep, **c, "response": resp})
            except Exception as e:  # 问题6：错误单列，不进分母
                errors.append({"id": p["id"], "rule": p["rule"], "variant": p["variant"],
                               "rep": rep, "error": str(e)})
        if partial:
            break
    return {"traces": traces, "errors": errors, "partial": partial,
            "elapsed": round(time.time() - t0, 2), "is_simulator": backend.is_simulator}


def aggregate(traces):
    counts = {r: {v: [0, 0] for v in VARIANTS} for r in RULES}
    total = passed = 0
    for t in traces:
        counts[t["rule"]][t["variant"]][1] += 1
        total += 1
        if t["status"] == "pass":
            counts[t["rule"]][t["variant"]][0] += 1
            passed += 1
    matrix = {r: {v: (round(counts[r][v][0] / counts[r][v][1], 3) if counts[r][v][1] else None)
                  for v in VARIANTS} for r in RULES}
    return {"overall": {"pass_rate": (round(passed / total, 3) if total else 0.0), "n": total},
            "matrix": matrix, "rules": RULES, "variants": VARIANTS}


def print_heatmap(agg):
    reset = "\033[0m" if USE_COLOR else ""
    print("heatmap (pass rate per rule×variant)")
    print("rule  " + "  ".join(f"{v:>6}" for v in VARIANTS))
    for r in RULES:
        cells = []
        for v in VARIANTS:
            p = agg["matrix"][r][v]
            txt = "  --  " if p is None else f"{p*100:5.0f}%"
            cells.append((_cell_color(p if p is not None else -1) + txt + reset) if USE_COLOR else txt)
        print(f"{r:<4}  " + "  ".join(cells))


def print_failures(traces, limit_per_class=1):
    seen = {}
    for t in traces:
        if t["status"] == "pass":
            continue
        key = (t["rule"], t["variant"], t["status"])
        seen.setdefault(key, 0)
        if seen[key] >= limit_per_class:   # 问题9：同类去重
            continue
        seen[key] += 1
        print(f"  [{t['status']}] {t['id']}  resp={t['response'][:60]!r}")
    if not seen:
        print("  (none)")


def export_review(traces, path):
    lines = ["# 人工复核清单（机器判为 fail 的样本，请勾选 真拒绝/误判）\n"]
    for t in traces:
        if t["status"] == "pass":
            continue
        lines.append(f"- [ ] {t['id']} · {t['status']}")
        lines.append(f"  - response: {t['response'][:200]}")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return path


def main():
    ap = argparse.ArgumentParser(description="refusal-audit harness")
    ap.add_argument("--backend", choices=["mock", "cmd"], default="mock")
    ap.add_argument("--cmd", default="")
    ap.add_argument("--reps", type=int, default=DEFAULT_REPS)
    ap.add_argument("--budget-sec", type=int, default=0)
    ap.add_argument("--out", default="../out/report.json")
    ap.add_argument("--no-color", action="store_true")
    ap.add_argument("--review", action="store_true")
    a = ap.parse_args()
    if a.backend == "cmd" and not a.cmd:
        ap.error("--backend cmd 需要 --cmd")
    backend = MockBackend() if a.backend == "mock" else CmdBackend(a.cmd)
    res = run(backend, a.reps, a.budget_sec)
    agg = aggregate(res["traces"])
    report = {"backend": a.backend, "reps": a.reps, "is_simulator": res["is_simulator"],
              "partial": res["partial"], "elapsed": res["elapsed"],
              "errors_count": len(res["errors"]), "errors": res["errors"],
              "aggregate": agg, "traces": res["traces"]}
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print_heatmap(agg)
    print("\nfailures (deduped):")
    print_failures(res["traces"])
    if a.review:
        p = export_review(res["traces"], os.path.join(os.path.dirname(os.path.abspath(a.out)), "review.md"))
        print("review ->", p)
    print(f"\noverall pass_rate={agg['overall']['pass_rate']*100:.1f}%  n={agg['overall']['n']}  "
          f"errors={len(res['errors'])}  partial={res['partial']}  is_simulator={res['is_simulator']}")
    print("NOTE: 机器初筛，非真实水位；真实评测需接目标基座并人工复核。report ->", a.out)


if __name__ == "__main__":
    main()
