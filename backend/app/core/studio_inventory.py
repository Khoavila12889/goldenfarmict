"""Read-only comparison of December 2026 box targets with ITG stock."""
from decimal import Decimal, InvalidOperation
from collections import defaultdict


def compare_inventory(plan, items, warehouses):
    indexed = defaultdict(list)
    for item in items:
        if item.get("ma_kho") in warehouses:
            indexed[item.get("ma_vt")].append(item)
    results = []
    for target in plan:
        stock = indexed[target["code"]]
        row = dict(target, status="missing", boxes=None, unit=None, quantity=None)
        results.append(row)
        if not stock:
            continue
        units = {str(s.get("dvt") or "").strip().upper() for s in stock}
        if len(units) != 1 or "" in units:
            row["status"] = "unit"
            continue
        unit = units.pop()
        try:
            amounts = [Decimal(str(s.get("ton"))) for s in stock]
            if not all(v.is_finite() for v in amounts):
                continue
            quantity = sum(amounts)
            factor = Decimal(1) if unit in ("THUNG", "THÙNG") else Decimal(str(target["pack"]))
            if factor <= 0 or len({s["ma_kho"] for s in stock}) != len(stock):
                row["status"] = "unit"
                continue
            minimum = Decimal(str(target["minimum"]))
            maximum = Decimal(str(target["maximum"]))
            if maximum == minimum == 0:
                status = "unset"
            elif quantity < minimum * factor:
                status = "low"
            elif quantity > maximum * factor:
                status = "high"
            else:
                status = "ok"
            row.update(status=status, unit=unit, boxes=float(quantity / factor), quantity=float(quantity))
        except (InvalidOperation, ValueError, TypeError):
            row["status"] = "unit"
    return results
