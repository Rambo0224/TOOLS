from __future__ import annotations

import io
import socket
import threading
import time
import webbrowser
from pathlib import Path
from datetime import date
from urllib.parse import urlsplit
from typing import Literal

import pandas as pd
import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.requests import Request
from pydantic import BaseModel, Field, SecretStr
import ifind_data
import market_data

BASE_DIR = Path(__file__).resolve().parent

app = FastAPI(title="股价走势复盘")
app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


class IfindConfig(BaseModel):
    token: SecretStr
    token_type: Literal["refresh_token", "access_token"] = "refresh_token"


class IfindHistory(BaseModel):
    code: str = Field(max_length=12)
    start: date
    end: date


def ifind_status():
    return {"configured": ifind_data.configured()}


def ifind_config(body: IfindConfig, request: Request):
    origin = request.headers.get("origin")
    if origin and urlsplit(origin).netloc != request.headers.get("host"):
        raise HTTPException(403, "请从本工具页面设置密钥")
    try:
        ifind_data.save_token(body.token.get_secret_value(), body.token_type)
    except (ValueError, OSError):
        raise HTTPException(400, "API token 保存失败，请检查凭证格式和本地配置目录权限")
    return {"configured": True}


def ifind_search(q: str):
    try:
        return {"items": ifind_data.search_stocks(q)}
    except ifind_data.IfindError as exc:
        raise HTTPException(400, str(exc)) from exc


def ifind_history(body: IfindHistory):
    try:
        frame = ifind_data.fetch_daily(body.code, body.start, body.end)
    except ifind_data.IfindError as exc:
        raise HTTPException(400, str(exc)) from exc
    items, meta = _parse_excel_dataframe(frame)
    return {"items": items, "meta": {
        **meta, "filename": f"{body.code} · iFinD 日线", "source": "ifind",
        "requestedStart": body.start.isoformat(), "requestedEnd": body.end.isoformat(),
        "adjustment": "不复权", "volumeUnit": "iFinD 原始单位", "provider": "iFinD HTTP API",
    }}


def _normalize_text(value: object) -> str:
    return str(value).strip() if value is not None else ""


def _safe_float(value: object) -> float | None:
    if value is None or value == "":
        return None
    try:
        if pd.isna(value):
            return None
    except TypeError:
        pass

    text = str(value).replace(",", "").strip()
    if not text or text in {"-", "--"}:
        return None
    try:
        return round(float(text), 6)
    except ValueError:
        return None


def _normalize_date(value: object) -> str | None:
    if value is None or value == "":
        return None
    try:
        if pd.isna(value):
            return None
    except TypeError:
        pass

    dt = pd.to_datetime(value, errors="coerce")
    if pd.isna(dt):
        return None
    return dt.strftime("%Y-%m-%d")


def _find_column(columns: list[str], candidates: list[str]) -> str | None:
    normalized = {col: col.strip().lower().replace(" ", "") for col in columns}
    for candidate in candidates:
        target = candidate.lower().replace(" ", "")
        for original, norm in normalized.items():
            if norm == target or target in norm:
                return original
    return None


def _slugify_column(label: str, fallback_index: int) -> str:
    cleaned = "".join(ch.lower() if ch.isalnum() else "_" for ch in label.strip())
    cleaned = "_".join(part for part in cleaned.split("_") if part)
    return cleaned or f"metric_{fallback_index}"


def _parse_excel_dataframe(df: pd.DataFrame) -> tuple[list[dict[str, object]], dict[str, object]]:
    if df.empty:
        raise HTTPException(status_code=400, detail="Excel 里没有可用数据")

    columns = [str(col) for col in df.columns]
    date_col = _find_column(columns, ["日期", "date", "time", "交易日期"])
    if date_col is None:
        best_ratio = 0.0
        best_column: str | None = None
        sample_size = max(1, min(len(df), 30))
        for column in columns:
            parsed = pd.to_datetime(df[column].head(sample_size), errors="coerce")
            ratio = float(parsed.notna().sum()) / sample_size
            if ratio > best_ratio:
                best_ratio = ratio
                best_column = column
        if best_ratio >= 0.6:
            date_col = best_column
    if date_col is None:
        raise HTTPException(status_code=400, detail="没有识别到日期列，请确保 Excel 含有“日期”或 date 列")

    numeric_columns: list[tuple[str, str]] = []
    used_keys: set[str] = set()
    for index, column in enumerate(columns, start=1):
        if column == date_col:
            continue
        key = _slugify_column(column, index)
        suffix = 2
        while key in used_keys:
            key = f"{key}_{suffix}"
            suffix += 1
        used_keys.add(key)
        numeric_columns.append((column, key))

    parsed_rows: list[dict[str, object]] = []
    metric_presence = {key: False for _, key in numeric_columns}

    for _, row in df.iterrows():
        date_value = _normalize_date(row.get(date_col))
        if not date_value:
            continue

        metrics: dict[str, float | None] = {}
        for original, key in numeric_columns:
            value = _safe_float(row.get(original))
            metrics[key] = value
            if value is not None:
                metric_presence[key] = True

        parsed_rows.append(
            {
                "date": date_value,
                "metrics": metrics,
            }
        )

    if not parsed_rows:
        raise HTTPException(status_code=400, detail="Excel 数据无法解析出有效日期行")

    active_columns = [(original, key) for original, key in numeric_columns if metric_presence[key]]
    if not active_columns:
        raise HTTPException(status_code=400, detail="没有识别到可绘图的数值列，请检查 Excel 内容")

    parsed_rows.sort(key=lambda item: item["date"])

    ohlc_map = {
        "open": _find_column([original for original, _ in active_columns], ["开盘", "开盘价", "open"]),
        "high": _find_column([original for original, _ in active_columns], ["最高", "最高价", "high"]),
        "low": _find_column([original for original, _ in active_columns], ["最低", "最低价", "low"]),
        "close": _find_column([original for original, _ in active_columns], ["收盘", "收盘价", "close", "最新价"]),
    }
    key_by_original = {original: key for original, key in active_columns}

    metrics_meta = [
        {
            "key": key,
            "label": original,
            "hasData": True,
            "defaultAxis": "right" if any(token in original.lower() for token in ["量", "额", "volume", "amount", "turnover"]) else "left",
            "defaultType": "bar" if any(token in original.lower() for token in ["量", "额", "volume", "amount", "turnover"]) else "line",
        }
        for original, key in active_columns
    ]

    has_ohlc = all(ohlc_map.values())

    return parsed_rows, {
        "points": len(parsed_rows),
        "startDate": parsed_rows[0]["date"],
        "endDate": parsed_rows[-1]["date"],
        "dateColumn": date_col,
        "metricCount": len(metrics_meta),
        "metrics": metrics_meta,
        "ohlc": {name: key_by_original.get(column) for name, column in ohlc_map.items() if column},
        "hasCandlestick": has_ohlc,
    }


@app.get("/", response_class=HTMLResponse)
async def index(request: Request) -> HTMLResponse:
    return templates.TemplateResponse("index.html", {"request": request})


@app.get("/api/market/status")
def market_status():
    return market_data.status()


@app.get("/api/market/search")
def market_search(q: str):
    try:
        return {"items": market_data.search_stocks(q)}
    except market_data.MarketError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/market/history")
def market_history(body: IfindHistory):
    try:
        frame, source_meta = market_data.fetch_daily(body.code, body.start, body.end)
        items, meta = _parse_excel_dataframe(frame)
        return {"items": items, "meta": {**meta, **source_meta, "filename": f"{body.code} · 前复权日线"}}
    except market_data.MarketError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/upload")
async def upload_excel(file: UploadFile = File(...)) -> dict[str, object]:
    filename = _normalize_text(file.filename)
    if not filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="只支持上传 .xlsx 或 .xls 文件")

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="上传文件为空")

    try:
        df = pd.read_excel(io.BytesIO(content))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Excel 读取失败: {exc}") from exc

    items, meta = _parse_excel_dataframe(df)
    return {
        "meta": {
            "filename": filename,
            **meta,
        },
        "items": items,
    }


def _open_browser(port: int) -> None:
    time.sleep(1.2)
    webbrowser.open(f"http://127.0.0.1:{port}")


def _pick_port(start: int = 8000, end: int = 8010) -> int:
    for port in range(start, end + 1):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            if sock.connect_ex(("127.0.0.1", port)) != 0:
                return port
    raise RuntimeError("8000-8010 端口均被占用，请先释放端口后重试")


if __name__ == "__main__":
    port = _pick_port()
    threading.Thread(target=_open_browser, args=(port,), daemon=True).start()
    uvicorn.run("app:app", host="127.0.0.1", port=port, reload=False)
