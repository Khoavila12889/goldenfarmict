from unittest import TestCase
from app.core.studio_inventory import compare_inventory


class InventoryTest(TestCase):
    def compare(self, qty, unit="CHAI", low=2, high=5):
        plan = [dict(code="A", pack=12, minimum=low, maximum=high)]
        items = [dict(ma_vt="A", ma_kho="SAMPLE", ton=100, dvt=unit)]
        if qty is not None:
            items.append(dict(ma_vt="A", ma_kho="KHOTP", ton=qty, dvt=unit))
        return compare_inventory(plan, items, ["KHOTP"])[0]

    def test_bounds(self):
        for qty, state in [(0, "low"), (23, "low"), (24, "ok"), (60, "ok"), (61, "high")]:
            self.assertEqual(self.compare(qty)["status"], state)
        self.assertEqual(self.compare(3, "THUNG")["boxes"], 3)
        self.assertEqual(self.compare(18)["boxes"], 1.5)

    def test_no_false_zero(self):
        self.assertEqual(self.compare(None)["status"], "missing")
        self.assertEqual(self.compare(0, low=0, high=0)["status"], "unset")
        self.assertEqual(self.compare(10, "")["status"], "unit")
