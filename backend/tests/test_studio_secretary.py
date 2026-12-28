from datetime import date
from unittest import TestCase
from app.core.studio_secretary import classify


class SecretaryTest(TestCase):
    def test_dates_and_blockers(self):
        rows = [dict(id=i,title="A",status="todo",department="X",due_date=day)
                for i,day in enumerate(["2026-12-24","2026-12-25","2026-12-27","2026-12-28","","invalid"])]
        rows.append(dict(id=6,title="B",status="blocked"))
        data = {t["id"]: t for t in classify(rows, date(2026,12,25))}
        self.assertEqual([data[i]["days"] for i in range(6)],[-1,0,2,3,None,None])
        self.assertEqual({i for i,t in data.items() if t["attention"]},{0,1,2,6})

    def test_no_test_data_or_finished_work(self):
        rows = [dict(id=1,title="X",status=status) for status in ["completed","cancelled","done"]]
        rows.extend([dict(id=2,title=" [TEST RD] Demo",status="todo"),
                     dict(id=3,title="Demo",source="uat:20261225",status="todo")])
        self.assertEqual(classify(rows,date.today()),[])
