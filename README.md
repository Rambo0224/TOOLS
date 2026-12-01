# 股价走势复盘

运行 `股价走势复盘.bat` 后，会安装依赖、启动本地网页并自动打开浏览器。

## 功能

- Quant 证券缓存 A 股简称 / 代码联想搜索，选择标的后加载历史日线
- 可切换收盘价走势线和蜡烛图
- 输入行情起止日期；默认显示完整行情区间，仅用底部一条区间滑动条调整显示范围
- 直接导入本地 Excel 历史数据
- 自动识别日期、开盘、最高、最低、收盘、成交量等常见列名
- 支持多指标视图和 K 线视图切换
- 支持拖拽下方时间滑块实时调整显示区间
- 支持图上气泡批注、文本框和自由画线
- 支持基于 `A`、`B` 的简单公式生成派生指标

## Excel 建议列名

- `日期`
- `开盘`
- `最高`
- `最低`
- `收盘`
- `成交量`
- `成交额`

最少需要：

- `日期`
- `收盘`

如果没有 `开盘 / 最高 / 最低`，程序会自动关闭 K 线视图，只保留多指标视图。

## 手动启动

```powershell
python -m pip install -r requirements.txt
python app.py
```

## Quant 行情数据源

页面接口为 `/api/market/search`、`/api/market/history`、`/api/market/status`，不调用 iFinD。
原 iFinD API 程序 `ifind_data.py` 和用户凭证保留，旧 `/api/ifind/*` 路由已退出注册。

使用本机 `C:/Users/heshu/Documents/工作台/quant` 工程，可用环境变量
`PRICE_REVIEW_QUANT_ROOT` 指定其他位置。由该工程 `.venv-win/Scripts/python.exe`
运行原有 `docs/data_handoff/fetch_history_example.py`，复用 `fetch_worker` 和注册适配器。
按 `config/data_sync.yaml` 的股票候选顺序取数，目前为 Comein → AKShare 东方财富 → BaoStock。
股票为前复权日线，成交量统一为股，成交额元；页面标明实际来源、实际日期和缺失交易日数量。
只支持股票日线，不将指数收盘序列冒充完整 K 线。

证券联想匹配原工程 `data/baostock_universe.csv`，保留前导零，最多显示8个。
名单可能滞后；当前名单日期见候选接口 `catalogDate`，新上市证券需在原工程刷新名单。
输入或修改行情日期后自动加载，默认展示所设完整区间，底部只保留一条区间滑动条。
非交易日起止点留空白，不伪造价格。

每次请求材料和执行报告保存在 `logs/market_requests/<request_id>/`（Git忽略）。
校验复用交接示例：交易日历须覆盖请求区间，逐日检查缺失、重复、越界、OHLC、量额和复权。
任一候选不完整会继续下一兼容来源；全部失败时保留报告、提示错误，旧图不被不完整数据覆盖。
校验严格，停牌缺日不会被自行豁免；上市前区间需主动调整至上市日。
取数不写 Quant 的 raw/core、同步状态或主库，不发布面板快照。
切换数据会清空画线和批注。

## 验证

`python -m unittest discover -s tests -v`

接入依据：用户交付的《数据获取方式交接手册_20261201.md》、源码附录及现场 Quant 工程。
