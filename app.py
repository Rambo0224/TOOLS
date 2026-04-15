from __future__ import annotations

import io
import socket
import threading
import time
import webbrowser
from pathlib import Path

import pandas as pd
import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.requests import Request

BASE_DIR = Path(__file__).resolve().parent

app = FastAPI(title="股价走势复盘")
app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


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
        return round(float(text), 4)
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


def _parse_excel_dataframe(df: pd.DataFrame) -> tuple[list[dict[str, float | str | None]], dict[str, object]]:
    if df.empty:
        raise HTTPException(status_code=400, detail="Excel 里没有可用数据")

    columns = [str(col) for col in df.columns]

    date_col = _find_column(columns, ["日期", "date", "time", "交易日期"])
    open_col = _find_column(columns, ["开盘", "开盘价", "open"])
    high_col = _find_column(columns, ["最高", "最高价", "high"])
    low_col = _find_column(columns, ["最低", "最低价", "low"])
    close_col = _find_column(columns, ["收盘", "收盘价", "close", "最新价"])
    volume_col = _find_column(columns, ["成交量", "volume", "vol"])
    amount_col = _find_column(columns, ["成交额", "amount", "turnover"])

    if date_col is None:
        raise HTTPException(status_code=400, detail="没有识别到日期列，请确保 Excel 含有“日期”或 date 列")
    if close_col is None:
        raise HTTPException(status_code=400, detail="没有识别到收盘列，请确保 Excel 含有“收盘”或 close 列")

    parsed_rows: list[dict[str, float | str | None]] = []
    for _, row in df.iterrows():
        date_value = _normalize_date(row.get(date_col))
        if not date_value:
            continue
        parsed_rows.append(
            {
                "date": date_value,
                "open": _safe_float(row.get(open_col)) if open_col else None,
                "close": _safe_float(row.get(close_col)),
                "low": _safe_float(row.get(low_col)) if low_col else None,
                "high": _safe_float(row.get(high_col)) if high_col else None,
                "volume": _safe_float(row.get(volume_col)) if volume_col else None,
                "amount": _safe_float(row.get(amount_col)) if amount_col else None,
                "amplitude": None,
                "change_pct": None,
                "change_amount": None,
                "turnover": None,
            }
        )

    if not parsed_rows:
        raise HTTPException(status_code=400, detail="Excel 数据无法解析出有效日期行")

    parsed_rows.sort(key=lambda item: item["date"])
    has_ohlc = all(
        item["open"] is not None and item["high"] is not None and item["low"] is not None and item["close"] is not None
        for item in parsed_rows
    )

    return parsed_rows, {
        "points": len(parsed_rows),
        "startDate": parsed_rows[0]["date"],
        "endDate": parsed_rows[-1]["date"],
        "hasCandlestick": has_ohlc,
        "columns": {
            "date": date_col,
            "open": open_col,
            "high": high_col,
            "low": low_col,
            "close": close_col,
            "volume": volume_col,
            "amount": amount_col,
        },
    }


@app.get("/", response_class=HTMLResponse)
async def index(request: Request) -> HTMLResponse:
    return templates.TemplateResponse("index.html", {"request": request})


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
