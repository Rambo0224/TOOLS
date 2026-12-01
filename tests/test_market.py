import json
import tempfile
import unittest
from pathlib import Path
from datetime import date
from unittest.mock import patch
from types import SimpleNamespace

import pandas as pd
import app
import market_data as market


class MarketTests(unittest.TestCase):
    def test_search_preserves_code_and_name(self):
        items = market.search_stocks("思源")
        self.assertEqual(items[0]["code"], "002028.SZ")
        self.assertEqual(items[0]["name"], "思源电气")
        self.assertEqual(market.search_stocks("002028.SZ")[0]["code"], "002028.SZ")

    def test_registered_history_report_to_chart(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(market, "REPORT_ROOT", Path(folder)):
            def run(command, **kwargs):
                self.assertEqual(Path(command[1]).name, "fetch_history_example.py")
                self.assertEqual(command[command.index("--start") + 1], "2026-11-30")
                out = Path(command[-1])
                csv = out / "test.csv"
                pd.DataFrame([dict(date="2026-11-30",open=10,high=12,low=9,close=11,volume=100,amount=1100)]).to_csv(csv,index=False)
                (out / "report.json").write_text(json.dumps(dict(status="success",csv=str(csv),source_id="baostock_stock_qfq",
                    method="registered",actual_start="2026-11-30",actual_end="2026-11-30",missing_days=0,
                    fetched_at="2026-12-01",attempts=[dict(source="comein_stock_kline",status="failed",error="timeout"),
                    dict(source="baostock_stock_qfq",status="success")])),encoding="utf-8")
                return SimpleNamespace(returncode=0)
            with patch.object(market.subprocess,"run",side_effect=run):
                payload = app.market_history(app.IfindHistory(code="002028.SZ",start="2026-11-30",end="2026-11-30"))
            self.assertTrue(payload["meta"]["hasCandlestick"])
            self.assertEqual(payload["meta"]["source"],"baostock_stock_qfq")
            self.assertEqual(payload["meta"]["adjustment"],"前复权")
            self.assertFalse(payload["meta"]["databaseWritten"])
            self.assertEqual(len(payload["meta"]["attempts"]),2)

    def test_failed_validation_rejects_frame(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(market,"REPORT_ROOT",Path(folder)):
            def run(command,**kwargs):
                (Path(command[-1])/"report.json").write_text(json.dumps(dict(status="failed",attempts=[],error="Calendar does not cover interval")),encoding="utf-8")
                return SimpleNamespace(returncode=1)
            with patch.object(market.subprocess,"run",side_effect=run):
                with self.assertRaisesRegex(market.MarketError,"Calendar"):
                    market.fetch_daily("002028.SZ",date(2026,11,30),date(2026,12,1))

    def test_pre_listing_invalid_code_do_not_fetch(self):
        with patch.object(market.subprocess,"run") as run:
            for code,start,end in [("002028.SZ",date(2000,1,1),date(2026,1,1)),("002028.SH",date(2026,1,1),date(2026,2,1))]:
                with self.assertRaises(market.MarketError):market.fetch_daily(code,start,end)
            run.assert_not_called()

    def test_page_has_no_ifind_routes_or_inputs(self):
        paths=[route.path for route in app.app.routes]
        self.assertFalse(any(path.startswith('/api/ifind') for path in paths))
        self.assertIn('/api/market/history',paths)
        template=(app.BASE_DIR/'templates/index.html').read_text(encoding='utf-8')
        self.assertNotIn('ifindToken',template)
        self.assertNotIn('chartRangeStart',template)

    def test_redact_upstream_errors(self):
        text=market._safe_error('https://example.com?key=secret Authorization: secret-token')
        self.assertNotIn('secret',text)
