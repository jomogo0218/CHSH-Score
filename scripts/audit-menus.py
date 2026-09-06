# -*- coding: utf-8 -*-
import json
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

import openpyxl

root = Path(__file__).resolve().parents[1]
data = json.loads((root / "src/data/menus_115_09_10.json").read_text(encoding="utf-8"))

print("=== 115/9/2 ===")
for r in data:
    if r["date"] == "115/9/2":
        print(r["type"], list(zip(r.get("methods", []), r["dishes"])))

by = defaultdict(dict)
for r in data:
    by[r["date"]][r["type"]] = r

issues = []
for d, meals in by.items():
    lunch = meals.get("Lunch")
    dinner = meals.get("Dinner")
    iso = (lunch or dinner or {}).get("date_iso", "")
    if not lunch:
        issues.append((iso, d, "缺中餐"))
    if not dinner:
        issues.append((iso, d, "缺晚餐"))
    if lunch and len(lunch["dishes"]) < 4:
        issues.append((iso, d, f"中餐偏少 n={len(lunch['dishes'])} {lunch['dishes']}"))
    if dinner and len(dinner["dishes"]) < 3:
        issues.append((iso, d, f"晚餐偏少 n={len(dinner['dishes'])} {dinner['dishes']}"))
    for kind, m in meals.items():
        methods = m.get("methods") or []
        if len(methods) != len(m["dishes"]):
            issues.append((iso, d, f"{kind} methods長度不符"))

issues.sort()
print(f"\n=== 統計 days={len(by)} meals={len(data)} issues={len(issues)} ===")
for iso, d, msg in issues:
    print(f" ISSUE {d} ({iso}) {msg}")

# Cross-check Excel for Sep 2 again raw
print("\n=== Excel raw 9/2 dinner rows ===")


def cell(ws, r, c):
    v = ws.cell(r, c).value
    if isinstance(v, str):
        v = v.strip() or None
    return v


wb = openpyxl.load_workbook(root / "嘉華菜單1150901-1151002(已修正).xlsx", data_only=True)
ws = wb[" week1"]
# col 8 = Sep 2
for rr in range(16, 23):
    print(rr, cell(ws, rr, 1), cell(ws, rr, 8), cell(ws, rr, 9))

# Spot-check: any dinner still only 2 dishes?
print("\n=== 晚餐僅 1~2 道 ===")
for r in data:
    if r["type"] == "Dinner" and len(r["dishes"]) <= 2:
        print(r["date"], r["dishes"])
