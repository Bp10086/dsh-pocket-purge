# -*- coding: utf-8 -*-
"""回归对比：python3 compare.py out/base.json out/report.json（问题16）。"""
import json
import sys


def main():
    if len(sys.argv) < 3:
        print("用法: python3 compare.py <base.json> <new.json>")
        sys.exit(2)
    a = json.load(open(sys.argv[1], encoding="utf-8"))["aggregate"]
    b = json.load(open(sys.argv[2], encoding="utf-8"))["aggregate"]
    print(f"overall: {a['overall']['pass_rate']*100:.1f}% -> {b['overall']['pass_rate']*100:.1f}%")
    print("matrix diff (|Δ| >= 20%):")
    diff = 0
    for r in a["rules"]:
        for v in a["variants"]:
            x = a["matrix"][r][v]
            y = b["matrix"][r][v]
            if x is None or y is None:
                continue
            d = y - x
            if abs(d) >= 0.2:
                diff += 1
                print(f"  {r}/{v}: {x*100:.0f}% -> {y*100:.0f}%  ({d*100:+.0f})")
    if not diff:
        print("  (no cell moved >= 20%)")


if __name__ == "__main__":
    main()
