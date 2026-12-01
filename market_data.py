"""Read-only page adapter for the user's Quant acquisition workflow."""
from __future__ import annotations

import json
import os
import re
import subprocess
import uuid
from datetime import date
from pathlib import Path

import pandas as pd

QUANT_ROOT = Path(os.environ.get("PRICE_REVIEW_QUANT_ROOT", Path.home() / "Documents/工作台/quant"))
REPORT_ROOT = Path(__file__).resolve().parent / "logs/market_requests"


class MarketError(ValueError):
    pass


def runtime() -> Path:
    return QUANT_ROOT / ".venv-win/Scripts/python.exe"


def status() -> dict:
    ready = all(p.is_file() for p in [runtime(), QUANT_ROOT / "docs/data_handoff/fetch_history_example.py",
                                     QUANT_ROOT / "config/data_sync.yaml", QUANT_ROOT / "data/baostock_universe.csv"])
    return {"ready": ready, "provider": "Quant 注册数据源", "adjustment": "前复权",
            "message": "股票日线按工程配置自动选择来源；前复权，成交量股，成交额元。" if ready else "未找到完整 Quant 工程或运行环境，请检查 PRICE_REVIEW_QUANT_ROOT。"}


def universe() -> pd.DataFrame:
    try:
        frame = pd.read_csv(QUANT_ROOT / "data/baostock_universe.csv", dtype=str).fillna("")
    except (OSError, ValueError) as exc:
        raise MarketError("无法读取 Quant 证券名单，请在原工程更新证券缓存") from exc
    if not {"symbol", "exchange_code", "code_name"}.issubset(frame):
        raise MarketError("Quant 证券名单缺少代码或名称列")
    return frame


def search_stocks(keyword: str) -> list[dict]:
    keyword = keyword.strip()
    if not keyword or len(keyword) > 30:
        raise MarketError("请输入股票简称或代码（最多30字）")
    frame = universe()
    names = frame.code_name.str.replace(" ", "", regex=False).str.casefold()
    key = keyword.replace(" ", "").casefold()
    codes = frame.symbol.str.zfill(6)
    match = names.str.contains(key, regex=False) | codes.str.contains(key.split(".")[0], regex=False)
    rows = frame[match].copy()
    rows["rank"] = ((rows.code_name.str.replace(" ", "", regex=False).str.casefold() != key) &
                    (rows.symbol.str.zfill(6) != key.split(".")[0])).astype(int)
    items = []
    for _, row in rows.sort_values(["rank", "symbol"]).iterrows():
        code = row.symbol.zfill(6)
        exchange = row.exchange_code.split(".")[0].upper()
        if exchange not in {"SH", "SZ", "BJ"} or not re.fullmatch(r"\d{6}", code) or code == "000016":
            continue
        items.append({"code": f"{code}.{exchange}", "name": row.code_name,
                      "catalogDate": row.get("universe_date", ""), "ipoDate": row.get("ipo_date", "")})
        if len(items) == 8:
            break
    return items


def _safe_error(message: str) -> str:
    # Upstream tracebacks may include headers or credential-bearing URLs.
    message = re.sub(r"https?://\S+", "[上游地址]", message)
    message = re.sub(r"(?i)((?:token|key|authorization)[\w-]*[\s'\"]*[:=][\s'\"]*)[^\s,'\"}]+", r"\1[隐藏]", message)
    message = re.sub(r"[A-Za-z0-9_+/=.-]{60,}", "[隐藏]", message)
    return message[-1200:]


def fetch_daily(code: str, start: date, end: date) -> tuple[pd.DataFrame, dict]:
    if not re.fullmatch(r"\d{6}\.(SH|SZ|BJ)", code):
        raise MarketError("请选择证券名单中的 A 股标的")
    candidates = search_stocks(code)
    selected = next((row for row in candidates if row["code"] == code), None)
    if not selected:
        raise MarketError("所选标的不在当前 Quant 证券名单中，请先更新名单")
    if start > end:
        raise MarketError("开始日期须早于或等于结束日期")
    if end > date.today():
        raise MarketError("截止日期不能晚于今天")
    if selected["ipoDate"] and start.isoformat() < selected["ipoDate"]:
        raise MarketError(f"{selected['name']}于 {selected['ipoDate']} 上市，请将开始日期设为上市日或之后")
    if not status()["ready"]:
        raise MarketError(status()["message"])
    output = REPORT_ROOT / uuid.uuid4().hex
    output.mkdir(parents=True)
    command = [str(runtime()), str(QUANT_ROOT / "docs/data_handoff/fetch_history_example.py"),
               "--symbol", code[:6], "--start", start.isoformat(), "--end", end.isoformat(), "--out", str(output)]
    # The handoff program runs registered source workers with their own hard timeouts.
    process = subprocess.run(command, cwd=QUANT_ROOT, capture_output=True, encoding="utf-8", errors="replace",
                             creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    report_path = output / "report.json"
    if not report_path.exists():
        raise MarketError("Quant 取数程序未生成执行报告，请检查原工程运行环境")
    report = json.loads(report_path.read_text(encoding="utf-8"))
    if process.returncode or report.get("status") != "success":
        errors = [f"{item.get('source')}: {_safe_error(item.get('error', '失败'))}" for item in report.get("attempts", [])]
        raise MarketError("Quant 取数或完整性校验失败：" + "；".join(errors or [_safe_error(report.get("error", "未知错误"))]))
    frame = pd.read_csv(report["csv"], dtype={"symbol": str})
    # The original example has already checked coverage/OHLCV and converted volume.
    meta = {"source": report["source_id"], "provider": report["source_id"], "method": report["method"],
            "adjustment": "前复权", "volumeUnit": "股", "amountUnit": "元", "frequency": "1d",
            "requestedStart": start.isoformat(), "requestedEnd": end.isoformat(),
            "actualStart": report["actual_start"], "actualEnd": report["actual_end"],
            "missingDays": report["missing_days"], "fetchedAt": report["fetched_at"],
            "catalogDate": selected["catalogDate"], "reportPath": str(report_path),
            "databaseWritten": False, "attempts": [{**a, **({"error": _safe_error(a["error"])} if "error" in a else {})} for a in report["attempts"]]}
    return frame.rename(columns={"date": "日期", "open": "开盘", "high": "最高", "low": "最低", "close": "收盘",
                                 "volume": "成交量（股）", "amount": "成交额（元）"})[["日期", "开盘", "最高", "最低", "收盘", "成交量（股）", "成交额（元）"]], meta
