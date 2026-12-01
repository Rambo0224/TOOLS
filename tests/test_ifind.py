"""Offline API contract tests. Tokens/prices are synthetic fixtures."""
import io
import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

import app
import ifind_data as provider


def quotes(days=("2025-01-06",), code="600519.SH", **overrides):
    table = {key: [value] * len(days) for key, value in {
        "open": 10, "high": 12, "low": 9, "close": 11, "volume": 100,
    }.items()}
    table.update(overrides)
    return {"errorcode": 0, "tables": [{"thscode": code, "time": list(days), "table": table}]}


class IfindTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        patcher = patch.object(provider, "CONFIG_PATH", Path(self.temporary.name) / "ifind.json")
        patcher.start()
        self.addCleanup(patcher.stop)
        env = patch.dict(provider.os.environ, {}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        provider._access_token, provider._access_until = "", 0
        provider._search_cache.clear()

    def test_search_direct_api_candidate_normalization_and_cache(self):
        with patch.object(provider, "_api", return_value={"thscodes": ["600519.SH"], "datas": [
            {"thscode": "600519", "name": "贵州茅台"},
            {"thscode": "600519.SH", "name": "贵州茅台"},
            {"thscode": "00700.HK", "name": "腾讯控股"},
        ]}) as api:
            self.assertEqual(provider.search_stocks("茅台"), [{"code": "600519.SH", "name": "贵州茅台"}])
            provider.search_stocks("茅台")
            self.assertEqual(api.call_count, 1)
            self.assertEqual(api.call_args.args[0], provider.ENTITY_URL)
            self.assertEqual(json.loads(api.call_args.kwargs["params"]["entities"]), ["茅台"])
            self.assertEqual(api.call_args.kwargs["params"]["market"], "A股")

    def test_empty_search_is_not_fabricated(self):
        with patch.object(provider, "_api", return_value={"thscodes": [], "datas": []}):
            self.assertEqual(provider.search_stocks("不存在的股票"), [])

    def test_historical_request_and_existing_chart_contract(self):
        with patch.object(provider, "_api", return_value=quotes()) as api:
            payload = app.ifind_history(app.IfindHistory(code="600519.SH", start="2025-01-06", end="2025-01-06"))
        self.assertTrue(payload["meta"]["hasCandlestick"])
        self.assertEqual(payload["items"][0]["metrics"][payload["meta"]["ohlc"]["close"]], 11)
        self.assertEqual(payload["meta"]["provider"], "iFinD HTTP API")
        self.assertEqual(api.call_args.args[0], provider.API_BASE + "/cmd_history_quotation")
        self.assertEqual(api.call_args.kwargs["body"], {
            "codes": "600519.SH", "indicators": "open,high,low,close,volume",
            "startdate": "2025-01-06", "enddate": "2025-01-06",
            "functionpara": {"Interval": "D", "CPS": "1", "Fill": "Omit"},
        })

    def test_multi_year_requests_have_no_overlap_and_allow_empty_chunk(self):
        with patch.object(provider, "_api", side_effect=[{"tables": []}, quotes(("2025-01-06",))]) as api:
            frame = provider.fetch_daily("600519.SH", date(2024, 1, 1), date(2025, 1, 6))
        self.assertEqual(frame["日期"].tolist(), ["2025-01-06"])
        self.assertEqual(api.call_args_list[0].kwargs["body"]["enddate"], "2024-12-31")
        self.assertEqual(api.call_args_list[1].kwargs["body"]["startdate"], "2025-01-01")

    def test_sorts_dates_and_rejects_conflicts(self):
        with patch.object(provider, "_api", return_value=quotes(("2025-01-07", "2025-01-06"))):
            frame = provider.fetch_daily("600519.SH", date(2025, 1, 6), date(2025, 1, 7))
        self.assertEqual(frame["日期"].tolist(), ["2025-01-06", "2025-01-07"])
        with patch.object(provider, "_api", return_value=quotes(("2025-01-06", "2025-01-06"), close=[11, 10])):
            with self.assertRaises(provider.IfindError):
                provider.fetch_daily("600519.SH", date(2025, 1, 6), date(2025, 1, 6))

    def test_bad_prices_lengths_symbols_and_dates_rejected(self):
        cases = [quotes(close=[None]), quotes(high=[8]), quotes(close=["NaN"]), quotes(open=[]),
                 quotes(code="000001.SZ"), quotes(("2024-01-01",)), quotes(close=[True])]
        for payload in cases:
            with self.subTest(payload=payload), patch.object(provider, "_api", return_value=payload):
                with self.assertRaises(provider.IfindError):
                    provider.fetch_daily("600519.SH", date(2025, 1, 6), date(2025, 1, 6))

    def test_no_data_and_invalid_input_fail(self):
        with patch.object(provider, "_api", return_value={"tables": []}):
            with self.assertRaises(provider.IfindError):
                provider.fetch_daily("600519.SH", date(2025, 1, 6), date(2025, 1, 6))
        with patch.object(provider, "_api") as api:
            for code, start, end in [
                ("600519.SZ", date(2025, 1, 1), date(2025, 1, 2)),
                ("600519.SH", date(2025, 1, 2), date(2025, 1, 1)),
            ]:
                with self.assertRaises(provider.IfindError):
                    provider.fetch_daily(code, start, end)
            api.assert_not_called()

    def test_save_config_and_reset_cached_credential(self):
        self.assertFalse(provider.configured())
        provider.save_token("synthetic-access", "access_token")
        self.assertTrue(provider.configured())
        self.assertEqual(provider._get_access_token(), "synthetic-access")
        provider.save_token("synthetic-refresh", "refresh_token")
        self.assertEqual(provider._credentials(), {"refresh_token": "synthetic-refresh", "access_token": ""})
        self.assertEqual(provider._access_token, "")

    def test_refresh_reused_and_headers_do_not_mix(self):
        provider.save_token("synthetic-refresh")
        with patch.object(provider, "_http_json", side_effect=[
            {"errorcode": 0, "data": {"access_token": "synthetic-access"}}, {"datas": []}, {"datas": []},
        ]) as http:
            provider._api(provider.ENTITY_URL, params={"entities": '["茅台"]', "market": "A股"})
            provider._api(provider.ENTITY_URL, params={"entities": '["茅台"]', "market": "A股"})
        self.assertEqual(http.call_count, 3)
        self.assertEqual(http.call_args_list[0].kwargs["headers"], {"refresh_token": "synthetic-refresh"})
        self.assertEqual(http.call_args_list[1].kwargs["headers"], {"access_token": "synthetic-access"})
        self.assertEqual(http.call_args_list[1].kwargs["method"], "GET")
        query = parse_qs(urlsplit(http.call_args_list[1].args[0]).query)
        self.assertEqual(query["market"], ["A股"])

    def test_401_refresh_retries_once(self):
        provider.save_token("synthetic-refresh")
        with patch.object(provider, "_http_json", side_effect=[
            {"data": {"access_token": "expired"}}, provider._AuthError("expired"),
            {"data": {"access_token": "renewed"}}, {"tables": []},
        ]) as http:
            self.assertEqual(provider._api(provider.API_BASE + "/cmd_history_quotation", body={}), {"tables": []})
        self.assertEqual(http.call_count, 4)
        self.assertEqual(http.call_args.kwargs["headers"], {"access_token": "renewed"})

    def test_access_only_does_not_refresh_and_missing_config_no_network(self):
        with patch.object(provider, "_http_json") as http:
            with self.assertRaises(provider.IfindError):
                provider._api(provider.ENTITY_URL, params={})
            http.assert_not_called()
        provider.save_token("synthetic-access", "access_token")
        with patch.object(provider, "_http_json", side_effect=provider._AuthError("expired")) as http:
            with self.assertRaises(provider._AuthError):
                provider._api(provider.ENTITY_URL, params={})
            self.assertEqual(http.call_count, 1)

    def test_transport_post_contract_and_redacted_business_error(self):
        response = io.BytesIO(b'{"errorcode":-123,"errmsg":"secret-token"}')
        with patch.object(provider, "build_opener") as opener:
            opener.return_value.open.return_value = response
            with self.assertRaises(provider.IfindError) as caught:
                provider._http_json(provider.API_BASE + "/cmd_history_quotation", headers={"access_token": "synthetic"}, body={"codes": "600519.SH"})
            request = opener.return_value.open.call_args.args[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(json.loads(request.data), {"codes": "600519.SH"})
        self.assertNotIn("secret-token", str(caught.exception))
        self.assertIn("-123", str(caught.exception))

    def test_transport_401_and_invalid_json(self):
        with patch.object(provider, "build_opener") as opener:
            opener.return_value.open.side_effect = HTTPError(provider.ENTITY_URL, 401, "secret", {}, None)
            with self.assertRaises(provider._AuthError):
                provider._http_json(provider.ENTITY_URL, headers={})

    def test_business_error_4309_reports_date_permission(self):
        with patch.object(provider, "build_opener") as opener:
            opener.return_value.open.return_value = io.BytesIO(b'{"errorcode":-4309,"errmsg":"secret"}')
            with self.assertRaises(provider.IfindError) as caught:
                provider._http_json(provider.API_BASE + "/cmd_history_quotation", headers={})
        self.assertIn("试用数据权限", str(caught.exception))
        self.assertIn("最近一年", str(caught.exception))
        self.assertNotIn("secret", str(caught.exception))
        with patch.object(provider, "_api", side_effect=provider.IfindError("iFinD API -4309")):
            with self.assertRaisesRegex(provider.IfindError, "2024-01-01 至 2024-02-01"):
                provider.fetch_daily("600519.SH", date(2024, 1, 1), date(2024, 2, 1))

    def test_business_token_expiry_is_refreshable(self):
        with patch.object(provider, "build_opener") as opener:
            opener.return_value.open.return_value = io.BytesIO(b'{"errorcode":-1302}')
            with self.assertRaises(provider._AuthError):
                provider._http_json(provider.ENTITY_URL, headers={})
        with patch.object(provider, "build_opener") as opener:
            opener.return_value.open.return_value = io.BytesIO(b'<html>not JSON</html>')
            with self.assertRaises(provider.IfindError):
                provider._http_json(provider.ENTITY_URL, headers={})

    def test_excel_import_regression(self):
        import pandas as pd
        frame = pd.read_excel(Path(app.BASE_DIR) / "sample_data.xlsx")
        rows, meta = app._parse_excel_dataframe(frame)
        self.assertTrue(rows)
        self.assertTrue(meta["hasCandlestick"])


if __name__ == "__main__":
    unittest.main()
