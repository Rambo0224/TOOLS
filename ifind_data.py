"""Direct iFinD HTTPS API adapter (Python standard library, no MCP/SDK)."""
from __future__ import annotations

import json
import math
import os
import re
import socket
import threading
import time
from datetime import date, timedelta
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

import pandas as pd

API_BASE = "https://quantapi.51ifind.com/api/v1"
ENTITY_URL = "https://quantapi.51ifind.com/ds_service_basic/api/v1/get_entities"
CONFIG_PATH = Path.home() / ".config/price-review/ifind-api.json"
_lock = threading.RLock()
_access_token = ""
_access_until = 0.0
_search_cache: dict[str, tuple[float, list[dict]]] = {}


class IfindError(ValueError):
    pass


class _AuthError(IfindError):
    pass


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Do not forward credential headers to redirects.
        return None


def _valid_token(value: object) -> str:
    if not isinstance(value, str):
        return ""
    value = value.strip()
    if not value or value.startswith("your ") or any(c.isspace() for c in value):
        return ""
    return value


def _credentials() -> dict[str, str]:
    try:
        local = json.loads(CONFIG_PATH.read_text(encoding="utf-8-sig"))
        if not isinstance(local, dict):
            raise ValueError
    except FileNotFoundError:
        local = {}
    except (OSError, ValueError):
        raise IfindError("无法读取本机 API 凭证，请在连接设置中重新保存") from None
    # An explicit local UI setting overrides environment defaults.
    if any(_valid_token(local.get(k)) for k in ("refresh_token", "access_token")):
        return {key: _valid_token(local.get(key)) for key in ("refresh_token", "access_token")}
    return {key: _valid_token(os.environ.get(f"IFIND_API_{key.upper()}") or os.environ.get(f"ifind_api_{key}"))
            for key in ("refresh_token", "access_token")}


def configured() -> bool:
    try:
        return any(_credentials().values())
    except IfindError:
        return False


def save_token(token: str, token_type: str = "refresh_token") -> None:
    global _access_token, _access_until
    if token_type not in ("refresh_token", "access_token") or not _valid_token(token) or len(token) > 8192:
        raise IfindError("请输入有效的 iFinD API token")
    with _lock:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        temporary = CONFIG_PATH.with_suffix(".tmp")
        with temporary.open("w", encoding="utf-8") as output:
            os.chmod(temporary, 0o600)
            json.dump({token_type: token.strip()}, output)
        temporary.replace(CONFIG_PATH)
        _access_token, _access_until = "", 0.0
        _search_cache.clear()


def _http_json(url: str, *, headers: dict, body: dict | None = None, method: str = "POST") -> dict:
    request = Request(url, data=json.dumps(body or {}).encode("utf-8") if method == "POST" else None,
                      headers={"Content-Type": "application/json", "ifindlang": "cn", **headers}, method=method)
    try:
        with build_opener(_NoRedirect()).open(request, timeout=45) as response:
            payload = json.load(response)
    except HTTPError as exc:
        if exc.code == 401:
            raise _AuthError("iFinD API token 无效或已过期，请更新连接设置") from None
        if exc.code == 403:
            raise IfindError("iFinD API 权限不足，请检查账号接口权限") from None
        raise IfindError(f"iFinD API 请求失败（HTTP {exc.code}）") from None
    except (URLError, TimeoutError, socket.timeout, OSError):
        raise IfindError("iFinD API 网络连接失败或超时，请稍后重试") from None
    except (ValueError, UnicodeError):
        raise IfindError("iFinD API 未返回有效 JSON 数据") from None
    if not isinstance(payload, dict):
        raise IfindError("iFinD API 响应结构无效")
    error = payload.get("errorcode")
    if error not in (None, 0, "0"):
        safe_code = str(error) if re.fullmatch(r"-?\d+", str(error)) else "未知"
        if safe_code == "-4309":
            raise IfindError(
                "iFinD API -4309：查询日期超出当前账号试用数据权限。"
                "官方说明为试用账号仅可获取一年有效期内数据；请将起止日期调整至最近一年后重试，"
                "更早历史数据需向 iFinD 确认或开通权限。"
            )
        if safe_code == "-1302":
            raise _AuthError("iFinD API -1302：access_token 无效或已过期，请更新 API 凭证")
        if safe_code == "-1301":
            raise IfindError("iFinD API -1301：refresh_token 无效，请在连接设置更新 refresh_token")
        raise IfindError(f"iFinD API 错误码 {safe_code}，请检查 token、数据权限或查询参数")
    return payload


def _get_access_token(force: bool = False) -> str:
    global _access_token, _access_until
    credentials = _credentials()
    if _access_token and time.monotonic() < _access_until and not force:
        return _access_token
    refresh = credentials["refresh_token"]
    if credentials["access_token"] and not force:
        return credentials["access_token"]
    if not refresh:
        raise IfindError("请在连接设置填写有效的 API access_token 或 refresh_token")
    payload = _http_json(f"{API_BASE}/get_access_token", headers={"refresh_token": refresh})
    data = payload.get("data")
    token = _valid_token(data.get("access_token")) if isinstance(data, dict) else ""
    if not token:
        raise IfindError("API 未返回 access_token，请检查 refresh_token")
    _access_token, _access_until = token, time.monotonic() + 12 * 3600
    return token


def _api(url: str, *, body: dict | None = None, params: dict | None = None) -> dict:
    if not configured():
        raise IfindError("请先展开连接设置，填写 iFinD API token")
    if params is not None:
        url += "?" + urlencode(params)
    with _lock:
        token = _get_access_token()
        try:
            return _http_json(url, headers={"access_token": token}, body=body,
                              method="GET" if params is not None else "POST")
        except _AuthError:
            if not _credentials()["refresh_token"]:
                raise
            token = _get_access_token(force=True)
            return _http_json(url, headers={"access_token": token}, body=body,
                              method="GET" if params is not None else "POST")


def symbol_code(value: object) -> str | None:
    match = re.fullmatch(r"(\d{6})(?:\.(SH|SZ|BJ))?", str(value).strip().upper())
    if not match:
        return None
    number, exchange = match.groups()
    inferred = "SH" if number.startswith("6") else "SZ" if number.startswith(("0", "3")) else "BJ" if number.startswith(("4", "8", "9")) else None
    if not inferred or (exchange and exchange != inferred):
        return None
    return f"{number}.{inferred}"


def search_stocks(keyword: str) -> list[dict]:
    keyword = keyword.strip()
    if not re.fullmatch(r"[\w\u4e00-\u9fff.* -]{1,30}", keyword):
        raise IfindError("请输入股票简称或代码（最多30字）")
    with _lock:
        cached = _search_cache.get(keyword)
        if cached and time.monotonic() - cached[0] < 300:
            return cached[1]
        payload = _api(ENTITY_URL, params={"entities": json.dumps([keyword], ensure_ascii=False), "market": "A股"})
        candidates = payload.get("datas")
        if not isinstance(candidates, list):
            raise IfindError("证券检索 API 返回结构异常，请检查账号接口权限")
        matched = {}
        for item in candidates:
            if not isinstance(item, dict):
                raise IfindError("证券检索 API 返回结构异常")
            code, name = symbol_code(item.get("thscode")), item.get("name")
            if code and isinstance(name, str) and name.strip():
                matched[code] = {"code": code, "name": name.strip()}
        items = list(matched.values())[:8]
        if len(_search_cache) > 100:
            _search_cache.clear()
        _search_cache[keyword] = (time.monotonic(), items)
        return items


def _parse_history(payload: dict, code: str, start: date, end: date) -> list[dict]:
    tables = payload.get("tables")
    if not isinstance(tables, list):
        raise IfindError("历史行情 API 未返回 tables 数据")
    rows = {}
    fields = {"open": "开盘", "high": "最高", "low": "最低", "close": "收盘", "volume": "成交量（iFinD原始单位）"}
    for block in tables:
        if not isinstance(block, dict) or symbol_code(block.get("thscode")) != code:
            raise IfindError("行情 API 返回标的与所选股票不一致")
        times, table = block.get("time"), block.get("table")
        if not isinstance(times, list) or not isinstance(table, dict):
            raise IfindError("历史行情 API 数据结构异常")
        if any(not isinstance(table.get(key), list) or len(table[key]) != len(times) for key in fields):
            raise IfindError("历史行情 API 字段缺失或日期与行情长度不一致")
        for index, raw_date in enumerate(times):
            try:
                day = date.fromisoformat(str(raw_date).strip()[:10])
            except ValueError:
                raise IfindError("行情 API 返回无效交易日期") from None
            if not start <= day <= end:
                raise IfindError("行情 API 返回日期超出请求范围")
            if all(table[key][index] is None for key in fields):
                continue
            values = {}
            for key, label in fields.items():
                raw = table[key][index]
                try:
                    if isinstance(raw, bool):
                        raise ValueError
                    number = float(str(raw).replace(",", "").strip())
                except (ValueError, TypeError):
                    raise IfindError(f"{day} 的{label}缺失或非数值，未加载不完整行情") from None
                if not math.isfinite(number) or number < 0:
                    raise IfindError(f"{day} 的{label}数值无效")
                values[key] = number
            if not (values["low"] <= min(values["open"], values["close"]) <= max(values["open"], values["close"]) <= values["high"]):
                raise IfindError(f"{day} 的开高低收关系异常")
            item = {"日期": day.isoformat(), **{label: values[key] for key, label in fields.items()}}
            if day in rows and rows[day] != item:
                raise IfindError("行情 API 返回同一日期的冲突行情")
            rows[day] = item
    return [rows[day] for day in sorted(rows)]


def fetch_daily(code: str, start: date, end: date) -> pd.DataFrame:
    code = symbol_code(code)
    if not code:
        raise IfindError("请选择有效的 A 股标的")
    if start > end:
        raise IfindError("开始日期须早于或等于结束日期")
    if (end - start).days > 366 * 35:
        raise IfindError("单次最多查询35年，请缩小日期范围")
    rows = []
    cursor = start
    while cursor <= end:
        stop = min(cursor + timedelta(days=365), end)
        try:
            payload = _api(f"{API_BASE}/cmd_history_quotation", body={
                "codes": code, "indicators": "open,high,low,close,volume",
                "startdate": cursor.isoformat(), "enddate": stop.isoformat(),
                "functionpara": {"Interval": "D", "CPS": "1", "Fill": "Omit"},
            })
        except IfindError as exc:
            raise IfindError(f"行情 {code}（{cursor} 至 {stop}）：{exc}") from None
        rows.extend(_parse_history(payload, code, cursor, stop))
        cursor = stop + timedelta(days=1)
    if not rows:
        raise IfindError("所选区间没有可用行情，可能为非交易日、停牌或尚未上市")
    return pd.DataFrame(rows)
