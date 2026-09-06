# -*- coding: utf-8 -*-
import json
from datetime import datetime, date
from pathlib import Path

import openpyxl

FILES = [
    Path("嘉華菜單1150901-1151002(已修正).xlsx"),
    Path("嘉華菜單1151005-1151031(已修正).xlsx"),
]


def roc_parts(d):
    if isinstance(d, datetime):
        d = d.date()
    if not isinstance(d, date):
        return None
    wd = ["一", "二", "三", "四", "五", "六", "日"][d.weekday()]
    return {
        "date": f"{d.year - 1911}/{d.month}/{d.day}",
        "date_iso": d.isoformat(),
        "weekday": wd,
    }


def cell(ws, r, c):
    v = ws.cell(r, c).value
    if v is None:
        return None
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def collect_meal(ws, start_r, day_col, max_r):
    """讀取中餐／晚餐欄；允許菜色之間空列（Excel 常見排版），勿提早截斷。"""
    methods, dishes = [], []
    blank_streak = 0
    stop_labels = ("營", "養", "分", "析", "星期", "晚餐", "中餐", "日期")
    for r in range(start_r, min(start_r + 18, max_r + 1)):
        a = cell(ws, r, 1)
        if r > start_r and a in stop_labels:
            break
        method = cell(ws, r, day_col)
        dish = cell(ws, r, day_col + 1)
        if dish is None and method is None:
            blank_streak += 1
            # 連續空列過多才結束（中間偶有空列仍繼續掃）
            if blank_streak >= 4 and dishes:
                break
            continue
        blank_streak = 0
        if dish is None:
            continue
        dish_s = str(dish).strip()
        if not dish_s:
            continue
        # 跳過營養標籤誤讀
        if any(x in dish_s for x in ("熱量", "蛋白質", "脂肪", "醣類", "大卡")):
            break
        m = str(method).strip() if method else ""
        if m and len(m) > 3:
            m = ""
        methods.append(m)
        dishes.append(dish_s)
    return methods, dishes


def read_nutrition(ws, after_r, day_col, max_r):
    nut = {}
    for r in range(after_r, min(after_r + 15, max_r + 1)):
        a = cell(ws, r, 1)
        if a == "星期" and r > after_r + 2:
            break
        if a == "晚餐" and r > after_r:
            break
        for dc in (day_col, 2):
            lab = cell(ws, r, dc)
            if not isinstance(lab, str):
                continue
            val = cell(ws, r, dc + 2)
            if not isinstance(val, (int, float)):
                val = cell(ws, r, day_col + 2)
            if not isinstance(val, (int, float)):
                continue
            if "熱量" in lab:
                nut["calories"] = float(val)
            elif "蛋白質" in lab:
                nut["protein"] = float(val)
            elif "脂肪" in lab:
                nut["fat"] = float(val)
            elif "醣" in lab or "糖" in lab:
                nut["carbs"] = float(val)
    return nut or None


def parse_sheet(ws, force_gy=None):
    rows_out = []
    max_r, max_c = ws.max_row, ws.max_column
    date_rows = [r for r in range(1, max_r + 1) if cell(ws, r, 1) == "日期"]

    for date_row in date_rows:
        day_cols = []
        c = 2
        while c <= max_c:
            d = cell(ws, date_row, c)
            if isinstance(d, (datetime, date)):
                day_cols.append(c)
                c += 3
            else:
                c += 1

        lunch_row = dinner_row = None
        for r in range(date_row, min(date_row + 20, max_r + 1)):
            a = cell(ws, r, 1)
            if a == "中餐":
                lunch_row = r
            if a == "晚餐":
                dinner_row = r

        for day_col in day_cols:
            raw = cell(ws, date_row, day_col)
            if isinstance(raw, datetime):
                raw_d = raw.date()
            elif isinstance(raw, date):
                raw_d = raw
            else:
                continue
            if force_gy and raw_d.year != force_gy:
                raw_d = raw_d.replace(year=force_gy)
            parts = roc_parts(raw_d)
            if not parts:
                continue
            month = "/".join(parts["date"].split("/")[:2])
            if lunch_row:
                methods, dishes = collect_meal(ws, lunch_row, day_col, max_r)
                if dishes:
                    rows_out.append(
                        {
                            **parts,
                            "type": "Lunch",
                            "dishes": dishes,
                            "methods": methods,
                            "nutrition": read_nutrition(
                                ws, lunch_row + len(dishes), day_col, max_r
                            ),
                            "simulated": False,
                            "note": "嘉華核定菜單",
                            "month": month,
                        }
                    )
            if dinner_row:
                methods, dishes = collect_meal(ws, dinner_row, day_col, max_r)
                if dishes:
                    rows_out.append(
                        {
                            **parts,
                            "type": "Dinner",
                            "dishes": dishes,
                            "methods": methods,
                            "nutrition": read_nutrition(
                                ws, dinner_row + len(dishes), day_col, max_r
                            ),
                            "simulated": False,
                            "note": "嘉華核定菜單",
                            "month": month,
                        }
                    )
    return rows_out


def title_gregorian_year(ws):
    t = cell(ws, 1, 1)
    if isinstance(t, str):
        import re

        m = re.search(r"(\d{2,3})年", t)
        if m:
            return int(m.group(1)) + 1911
    return None


def main():
    all_rows = []
    for f in FILES:
        if not f.exists():
            print("missing", f)
            continue
        wb = openpyxl.load_workbook(f, data_only=True)
        for name in wb.sheetnames:
            ws = wb[name]
            gy = title_gregorian_year(ws)
            rows = parse_sheet(ws, force_gy=gy)
            print(f.name, name, "gy=", gy, "->", len(rows))
            all_rows.extend(rows)

    keyed = {}
    for r in all_rows:
        keyed[(r["date"], r["type"])] = r
    out = sorted(
        keyed.values(),
        key=lambda x: (x["date_iso"], 0 if x["type"] == "Lunch" else 1),
    )

    for r in out:
        if r["date"] == "115/9/11" and r["type"] == "Lunch":
            print("SAMPLE 115/9/11 Lunch", list(zip(r["methods"], r["dishes"])))

    path = Path("src/data/menus_115_09_10.json")
    path.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print("wrote", path, "n=", len(out))
    print("range", out[0]["date"], "→", out[-1]["date"])
    print(
        "first",
        out[0]["date"],
        out[0]["type"],
        list(zip(out[0].get("methods", []), out[0]["dishes"])),
    )


if __name__ == "__main__":
    main()
