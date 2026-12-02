const elements = {
  excelInput: document.getElementById("excelInput"),
  uploadButton: document.getElementById("uploadButton"),
  downloadButton: document.getElementById("downloadButton"),
  statusChip: document.getElementById("statusChip"),
  symbolTitle: document.getElementById("symbolTitle"),
  startDate: document.getElementById("startDate"),
  endDate: document.getElementById("endDate"),
  pointCount: document.getElementById("pointCount"),
  metricCount: document.getElementById("metricCount"),
  selectedMetricCount: document.getElementById("selectedMetricCount"),
  selectAllMetricsButton: document.getElementById("selectAllMetricsButton"),
  clearMetricSelectionButton: document.getElementById("clearMetricSelectionButton"),
  refreshChartButton: document.getElementById("refreshChartButton"),
  primaryMetricSelect: document.getElementById("primaryMetricSelect"),
  chartModeSelect: document.getElementById("chartModeSelect"),
  formulaMetricA: document.getElementById("formulaMetricA"),
  formulaMetricB: document.getElementById("formulaMetricB"),
  formulaExpression: document.getElementById("formulaExpression"),
  formulaName: document.getElementById("formulaName"),
  createDerivedMetricButton: document.getElementById("createDerivedMetricButton"),
  metricConfigPanel: document.getElementById("metricConfigPanel"),
  chartStage: document.getElementById("chartStage"),
  chartDom: document.getElementById("chart"),
  cursorReadout: document.getElementById("cursorReadout"),
  cursorDate: document.getElementById("cursorDate"),
  cursorPrice: document.getElementById("cursorPrice"),
  drawingCanvas: document.getElementById("drawingCanvas"),
  annotationSvg: document.getElementById("annotationSvg"),
  annotationLayer: document.getElementById("annotationLayer"),
  annotationModal: document.getElementById("annotationModal"),
  modalTitle: document.getElementById("modalTitle"),
  annotationMeta: document.getElementById("annotationMeta"),
  annotationText: document.getElementById("annotationText"),
  cancelAnnotation: document.getElementById("cancelAnnotation"),
  saveAnnotation: document.getElementById("saveAnnotation"),
  drawingColor: document.getElementById("drawingColor"),
  clearDrawingsButton: document.getElementById("clearDrawingsButton"),
  toolButtons: Array.from(document.querySelectorAll(".tool-button[data-tool]")),
};

const state = {
  rows: [],
  dates: [],
  uploadMeta: null,
  metricsMeta: [],
  metricSettings: {},
  primaryMetricKey: "",
  chartMode: "multi",
  renderedSeries: [],
  drawingMode: "none",
  drawings: [],
  annotations: [],
  textboxes: [],
  overlayHeight: 0,
  draftDrawing: null,
  activeDrag: null,
  pendingEditor: null,
};

const chart = echarts.init(elements.chartDom, null, { renderer: "canvas" });
const drawingCtx = elements.drawingCanvas.getContext("2d");

function setStatus(text) {
  elements.statusChip.textContent = text;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getMetricMeta(key) {
  return state.metricsMeta.find((item) => item.key === key) || null;
}

function getVisibleMetricKeys() {
  return Object.entries(state.metricSettings)
    .filter(([, config]) => config.visible)
    .map(([key]) => key);
}

function syncPrimaryMetricKey() {
  const options = Array.from(elements.primaryMetricSelect.options).map((item) => item.value);
  if (options.includes(elements.primaryMetricSelect.value)) {
    state.primaryMetricKey = elements.primaryMetricSelect.value;
    return state.primaryMetricKey;
  }
  state.primaryMetricKey = options[0] || "";
  elements.primaryMetricSelect.value = state.primaryMetricKey;
  return state.primaryMetricKey;
}

function hasCandlestickData() {
  return Boolean(state.uploadMeta?.hasCandlestick && state.uploadMeta?.ohlc);
}

function getOhlcKeys() {
  return state.uploadMeta?.ohlc || {};
}

function syncChartMode() {
  if (state.chartMode === "candlestick" && !hasCandlestickData()) {
    state.chartMode = "multi";
  }
  if (state.chartMode === "close" && !getOhlcKeys().close) state.chartMode = "multi";
  if (elements.chartModeSelect.value !== state.chartMode) {
    elements.chartModeSelect.value = state.chartMode;
  }
  return state.chartMode;
}

function updateChartModeControl() {
  const candlestickAvailable = hasCandlestickData();
  const candlestickOption = elements.chartModeSelect.querySelector('option[value="candlestick"]');
  if (candlestickOption) {
    candlestickOption.disabled = !candlestickAvailable;
    candlestickOption.textContent = candlestickAvailable ? "蜡烛图" : "蜡烛图（需开高低收）";
  }
  elements.chartModeSelect.querySelector('option[value="close"]').disabled = !getOhlcKeys().close;
  elements.chartModeSelect.disabled = !state.rows.length;
  syncChartMode();
}

function rebuildMetricSelectors() {
  const visible = new Set(getVisibleMetricKeys());
  const source = state.metricsMeta.length ? state.metricsMeta : [];
  const buildOptions = (select, includeAllLabel) => {
    const current = select.value;
    const markup = source
      .map((meta) => {
        const suffix = includeAllLabel && !visible.has(meta.key) ? "（未显示）" : "";
        return `<option value="${meta.key}">${escapeHtml(meta.label)}${suffix}</option>`;
      })
      .join("");
    select.innerHTML = markup;
    if (source.some((meta) => meta.key === current)) {
      select.value = current;
    }
  };
  buildOptions(elements.primaryMetricSelect, true);
  buildOptions(elements.formulaMetricA, false);
  buildOptions(elements.formulaMetricB, false);
  syncPrimaryMetricKey();
}

function updateSummary(meta) {
  elements.symbolTitle.textContent = meta?.filename || "尚未导入";
  elements.startDate.textContent = meta?.startDate || "-";
  elements.endDate.textContent = meta?.endDate || "-";
  elements.pointCount.textContent = meta?.points ?? "-";
  elements.metricCount.textContent = meta?.metricCount ?? "-";
  elements.selectedMetricCount.textContent = getVisibleMetricKeys().length || "-";
}

function buildMetricPanel() {
  if (!state.metricsMeta.length) {
    elements.metricConfigPanel.className = "metric-config-panel empty-state";
    elements.metricConfigPanel.textContent = "导入 Excel 后，这里会列出所有可绘图指标。";
    return;
  }
  elements.metricConfigPanel.className = "metric-config-panel";
  elements.metricConfigPanel.innerHTML = state.metricsMeta.map((meta) => {
    const config = state.metricSettings[meta.key];
    const badge = meta.derived ? '<span class="metric-badge">Derived</span>' : "";
    return `
      <div class="metric-config-row" data-key="${meta.key}">
        <label class="metric-toggle">
          <input type="checkbox" data-role="visible" ${config.visible ? "checked" : ""}>
          <span class="metric-label-stack">
            <strong>${escapeHtml(meta.label)}</strong>
            ${badge}
          </span>
        </label>
        <label class="metric-inline-field">
          <span>轴</span>
          <select data-role="axis">
            <option value="left" ${config.axis === "left" ? "selected" : ""}>左轴</option>
            <option value="right" ${config.axis === "right" ? "selected" : ""}>右轴</option>
          </select>
        </label>
        <label class="metric-inline-field">
          <span>图形</span>
          <select data-role="type">
            <option value="line" ${config.type === "line" ? "selected" : ""}>折线</option>
            <option value="bar" ${config.type === "bar" ? "selected" : ""}>柱状</option>
          </select>
        </label>
      </div>
    `;
  }).join("");
}

function syncMetricSettingsFromPanel() {
  const rows = Array.from(elements.metricConfigPanel.querySelectorAll(".metric-config-row"));
  rows.forEach((row) => {
    const key = row.dataset.key;
    const config = state.metricSettings[key];
    if (!config) return;
    const visibleInput = row.querySelector('[data-role="visible"]');
    const axisSelect = row.querySelector('[data-role="axis"]');
    const typeSelect = row.querySelector('[data-role="type"]');
    if (visibleInput) config.visible = visibleInput.checked;
    if (axisSelect) config.axis = axisSelect.value;
    if (typeSelect) config.type = typeSelect.value;
  });
}

function applyMetricSelectionChanges(options = {}) {
  syncMetricSettingsFromPanel();
  rebuildMetricSelectors();
  buildMetricPanel();
  renderChart();
  if (options.statusText) {
    setStatus(options.statusText);
  }
}

function getSeriesColor(index, type) {
  const palette = ["#173a63", "#9f5b3d", "#2f6a5c", "#7f4b6c", "#8b7a3b", "#476a91", "#6d5b48"];
  if (type === "bar") {
    return palette[index % palette.length] + "cc";
  }
  return palette[index % palette.length];
}

function renderChart(resetRange = false) {
  const oldZoom = resetRange ? null : chart.getOption().dataZoom?.[0];
  const activeMode = syncChartMode();
  const ohlcKeys = getOhlcKeys();
  const hiddenInCandlestick = new Set(Object.values(ohlcKeys));
  const visibleMeta = state.metricsMeta.filter((meta) => {
    if (activeMode === "close") return meta.key === ohlcKeys.close;
    if (!state.metricSettings[meta.key]?.visible) return false;
    if (activeMode === "candlestick" && hiddenInCandlestick.has(meta.key)) return false;
    return true;
  });
  const metricSeries = visibleMeta.map((meta, index) => {
    const config = state.metricSettings[meta.key];
    const isPrimary = meta.key === syncPrimaryMetricKey();
    return {
      name: meta.label,
      key: meta.key,
      label: meta.label,
      yAxisIndex: activeMode === "close" ? 0 : config.axis === "right" ? 1 : 0,
      type: activeMode === "close" ? "line" : config.type,
      itemStyle: { color: getSeriesColor(index, config.type) },
      lineStyle: { width: isPrimary ? 3.2 : 2 },
      emphasis: { focus: "series" },
      symbol: config.type === "line" ? "circle" : "none",
      symbolSize: isPrimary ? 6 : 4,
      smooth: false,
      data: state.rows.map((row) => row.metrics[meta.key]),
    };
  });

  const series = [];
  if (activeMode === "candlestick" && hasCandlestickData()) {
    const { open, close, low, high } = ohlcKeys;
    series.push({
      name: "K 线",
      type: "candlestick",
      yAxisIndex: 0,
      itemStyle: {
        color: "#c75b39",
        color0: "#1f7a63",
        borderColor: "#c75b39",
        borderColor0: "#1f7a63",
      },
      emphasis: { focus: "series" },
      data: state.rows.map((row) => ([
        row.metrics[open],
        row.metrics[close],
        row.metrics[low],
        row.metrics[high],
      ])),
    });
  }

  state.renderedSeries = [...series, ...metricSeries];

  chart.setOption({
    animation: false,
    grid: { left: 72, right: 72, top: 36, bottom: 92 },
    legend: { top: 4, textStyle: { color: "#5f6b7a", fontSize: 11 } },
    tooltip: { show: false },
    xAxis: {
      type: "category",
      data: state.dates,
      boundaryGap: true,
      axisLabel: { color: "#5f6b7a", showMinLabel: true, showMaxLabel: true },
      axisLine: { lineStyle: { color: "#bfc6d0" } },
    },
    yAxis: [
      {
        type: "value",
        position: "left",
        axisLabel: { color: "#5f6b7a" },
        splitLine: { lineStyle: { color: "#ece7dd" } },
      },
      {
        type: "value",
        position: "right",
        axisLabel: { color: "#5f6b7a" },
        splitLine: { show: false },
      },
    ],
    dataZoom: [
      { type: "inside", xAxisIndex: 0, start: oldZoom?.start ?? 0, end: oldZoom?.end ?? 100, zoomOnMouseWheel: true, moveOnMouseMove: true },
      { type: "slider", xAxisIndex: 0, start: oldZoom?.start ?? 0, end: oldZoom?.end ?? 100, height: 32, bottom: 20, borderColor: "#d9dde3", brushSelect: false },
    ],
    series: state.renderedSeries,
  }, true);

  updateSummary({
    filename: elements.symbolTitle.textContent,
    startDate: state.uploadMeta?.requestedStart || state.dates[0] || "-",
    endDate: state.uploadMeta?.requestedEnd || state.dates[state.dates.length - 1] || "-",
    points: state.uploadMeta?.points ?? state.rows.length,
    metricCount: state.metricsMeta.length || "-",
  });
  resizeOverlay();
  renderDrawings();
  renderAnnotations();
}

function nearestIndex(rawValue) {
  if (!state.dates.length) return -1;
  const numeric = Number(rawValue);
  if (!Number.isFinite(numeric)) return -1;
  return Math.max(0, Math.min(state.dates.length - 1, Math.round(numeric)));
}

function getIndexFromChartPixel(x, y) {
  if (!chart.containPixel({ gridIndex: 0 }, [x, y])) {
    return -1;
  }

  let raw = null;
  try {
    raw = chart.convertFromPixel({ gridIndex: 0 }, [x, y]);
  } catch {
    raw = null;
  }

  let index = nearestIndex(Array.isArray(raw) ? raw[0] : raw);
  if (index >= 0) {
    return index;
  }

  try {
    raw = chart.convertFromPixel({ xAxisIndex: 0 }, x);
  } catch {
    raw = null;
  }

  index = nearestIndex(Array.isArray(raw) ? raw[0] : raw);
  if (index >= 0) {
    return index;
  }

  const fallbackPixels = state.dates.map((_, itemIndex) => {
    try {
      return chart.convertToPixel({ xAxisIndex: 0 }, itemIndex);
    } catch {
      return NaN;
    }
  });

  let bestIndex = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  fallbackPixels.forEach((pixel, itemIndex) => {
    const distance = Math.abs(Number(pixel) - x);
    if (Number.isFinite(distance) && distance < bestDistance) {
      bestDistance = distance;
      bestIndex = itemIndex;
    }
  });

  return bestIndex;
}

function getPrimaryPointFromPixel(clientX, clientY) {
  const primaryKey = syncPrimaryMetricKey();
  if (!primaryKey || !state.rows.length) return null;
  const rect = elements.chartDom.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const index = getIndexFromChartPixel(x, y);
  if (index < 0) return null;
  const row = state.rows[index];
  const value = row?.metrics?.[primaryKey];
  if (value == null || Number.isNaN(value)) return null;
  const anchor = chart.convertToPixel({ xAxisIndex: 0, yAxisIndex: state.metricSettings[primaryKey]?.axis === "right" ? 1 : 0 }, [index, value]);
  return {
    index,
    key: primaryKey,
    label: getMetricMeta(primaryKey)?.label || primaryKey,
    date: row.date,
    value,
    anchorX: anchor[0],
    anchorY: anchor[1],
  };
}

function updateCursorReadout(event) {
  const point = getPrimaryPointFromPixel(event.clientX, event.clientY);
  if (!point) {
    elements.cursorReadout.classList.remove("visible");
    return;
  }
  const stageRect = elements.chartStage.getBoundingClientRect();
  elements.cursorReadout.classList.add("visible");
  elements.cursorDate.textContent = point.date;
  elements.cursorPrice.textContent = `${point.label} ${point.value}`;
  const left = Math.min(stageRect.width - 150, Math.max(12, event.clientX - stageRect.left + 14));
  const top = Math.min(state.overlayHeight - 64, Math.max(12, event.clientY - stageRect.top + 14));
  elements.cursorReadout.style.left = `${left}px`;
  elements.cursorReadout.style.top = `${top}px`;
}

function resizeOverlay() {
  const stageRect = elements.chartStage.getBoundingClientRect();
  state.overlayHeight = Math.max(100, stageRect.height - 78);
  const width = Math.round(stageRect.width);
  const height = Math.round(state.overlayHeight);
  elements.drawingCanvas.width = width * window.devicePixelRatio;
  elements.drawingCanvas.height = height * window.devicePixelRatio;
  elements.drawingCanvas.style.width = `${width}px`;
  elements.drawingCanvas.style.height = `${height}px`;
  drawingCtx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
  elements.annotationSvg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  elements.annotationSvg.setAttribute("width", width);
  elements.annotationSvg.setAttribute("height", height);
}

function openEditor(mode, payload) {
  state.pendingEditor = { mode, payload };
  elements.modalTitle.textContent = mode === "textbox" ? "添加文本框" : "添加气泡说明";
  elements.annotationMeta.textContent = mode === "textbox"
    ? "输入文本框内容"
    : `${payload.label} | ${payload.date} | ${payload.value}`;
  elements.annotationText.value = payload.text || "";
  elements.annotationModal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  setTimeout(() => elements.annotationText.focus(), 0);
}

function closeEditor() {
  state.pendingEditor = null;
  elements.annotationModal.classList.add("hidden");
  document.body.classList.remove("modal-open");
}

function renderAnnotations() {
  elements.annotationSvg.innerHTML = "";
  elements.annotationLayer.innerHTML = "";
  const connectorMarkup = [];
  const cards = [];

  state.annotations.forEach((item) => {
    const index = state.dates.indexOf(item.date);
    if (index >= 0) {
      const axisIndex = state.metricSettings[item.key]?.axis === "right" ? 1 : 0;
      const anchor = chart.convertToPixel({ xAxisIndex: 0, yAxisIndex: axisIndex }, [index, item.value]);
      if (Array.isArray(anchor)) {
        item.anchorX = anchor[0];
        item.anchorY = anchor[1];
      }
    }
    connectorMarkup.push(
      `<line x1="${item.anchorX}" y1="${item.anchorY}" x2="${item.x}" y2="${item.y}" stroke="#535a63" stroke-width="1.2" />`
    );
    cards.push(`
      <div class="annotation-card" data-kind="annotation" data-id="${item.id}" style="left:${item.x}px;top:${item.y}px;">
        <p class="annotation-date">${escapeHtml(item.date)}</p>
        <p class="annotation-body">${escapeHtml(item.text).replace(/\n/g, "<br>")}</p>
      </div>
    `);
  });

  state.textboxes.forEach((item) => {
    cards.push(`
      <div class="textbox-card" data-kind="textbox" data-id="${item.id}" style="left:${item.x}px;top:${item.y}px;">
        <p class="textbox-body">${escapeHtml(item.text).replace(/\n/g, "<br>")}</p>
      </div>
    `);
  });

  elements.annotationSvg.innerHTML = connectorMarkup.join("");
  elements.annotationLayer.innerHTML = cards.join("");
}

function renderDrawings() {
  drawingCtx.clearRect(0, 0, elements.drawingCanvas.width, elements.drawingCanvas.height);
  state.drawings.forEach((shape) => {
    drawingCtx.save();
    drawingCtx.strokeStyle = shape.color;
    drawingCtx.lineWidth = shape.selected ? 3 : 2;
    if (shape.mode === "dashed") {
      drawingCtx.setLineDash([8, 6]);
    }
    drawingCtx.beginPath();
    const [first, ...rest] = shape.points;
    if (!first) {
      drawingCtx.restore();
      return;
    }
    drawingCtx.moveTo(first.x, first.y);
    rest.forEach((point) => drawingCtx.lineTo(point.x, point.y));
    drawingCtx.stroke();
    drawingCtx.restore();
  });
}

function createId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function saveEditor() {
  if (!state.pendingEditor) return;
  const text = elements.annotationText.value.trim();
  if (!text) {
    closeEditor();
    return;
  }
  const { mode, payload } = state.pendingEditor;
  if (mode === "textbox") {
    state.textboxes.push({ id: createId("text"), x: payload.x, y: payload.y, text });
  } else if (payload.id) {
    const target = state.annotations.find((item) => item.id === payload.id);
    if (target) target.text = text;
  } else {
    state.annotations.push({
      id: createId("anno"),
      x: payload.anchorX + 18,
      y: Math.max(16, payload.anchorY - 24),
      anchorX: payload.anchorX,
      anchorY: payload.anchorY,
      date: payload.date,
      index: payload.index,
      value: payload.value,
      key: payload.key,
      label: payload.label,
      text,
    });
  }
  closeEditor();
  renderAnnotations();
}

function setDrawingMode(mode) {
  state.drawingMode = mode;
  elements.toolButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.tool === mode);
  });
  const primary = syncPrimaryMetricKey();
  if (mode === "bubble") {
    setStatus(primary ? `气泡模式 | 主指标：${getMetricMeta(primary)?.label || primary}` : "气泡模式 | 请先选择主指标");
  } else {
    const labelMap = {
      none: "选择模式",
      textbox: "文本框模式",
      line: "实线模式",
      dashed: "虚线模式",
      pen: "画笔模式",
      eraser: "橡皮模式",
    };
    setStatus(labelMap[mode] || "就绪");
  }
}

function parseFormulaLabel(metaA, metaB, expression) {
  return expression.replace(/\bA\b/g, metaA.label).replace(/\bB\b/g, metaB.label);
}

function tokenizeFormula(expression) {
  const tokens = [];
  let index = 0;

  while (index < expression.length) {
    const char = expression[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (/[AaBb]/.test(char)) {
      tokens.push(char.toUpperCase());
      index += 1;
      continue;
    }
    if (/[+\-*/^()]/.test(char)) {
      tokens.push(char);
      index += 1;
      continue;
    }
    if (/\d|\./.test(char)) {
      let end = index + 1;
      while (end < expression.length && /[\d.]/.test(expression[end])) {
        end += 1;
      }
      const raw = expression.slice(index, end);
      if (!/^\d*\.?\d+$/.test(raw)) {
        throw new Error(`无法识别的数字: ${raw}`);
      }
      tokens.push(raw);
      index = end;
      continue;
    }
    throw new Error(`公式中包含不支持的字符: ${char}`);
  }

  return tokens;
}

function toFormulaRpn(tokens) {
  const output = [];
  const operators = [];
  const precedence = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3, "u-": 4 };
  const rightAssociative = new Set(["^", "u-"]);
  let previousType = "start";

  tokens.forEach((token) => {
    if (token === "A" || token === "B" || /^\d*\.?\d+$/.test(token)) {
      output.push(token);
      previousType = "value";
      return;
    }

    if (token === "(") {
      operators.push(token);
      previousType = "open";
      return;
    }

    if (token === ")") {
      while (operators.length && operators[operators.length - 1] !== "(") {
        output.push(operators.pop());
      }
      if (operators.pop() !== "(") {
        throw new Error("括号不匹配");
      }
      previousType = "value";
      return;
    }

    let operator = token;
    if (operator === "-" && (previousType === "start" || previousType === "open" || previousType === "operator")) {
      operator = "u-";
    }

    while (operators.length) {
      const top = operators[operators.length - 1];
      if (top === "(") break;
      const shouldPop = rightAssociative.has(operator)
        ? precedence[top] > precedence[operator]
        : precedence[top] >= precedence[operator];
      if (!shouldPop) break;
      output.push(operators.pop());
    }
    operators.push(operator);
    previousType = "operator";
  });

  while (operators.length) {
    const operator = operators.pop();
    if (operator === "(") {
      throw new Error("括号不匹配");
    }
    output.push(operator);
  }

  return output;
}

function evaluateFormulaRpn(rpnTokens, aValue, bValue) {
  const stack = [];

  rpnTokens.forEach((token) => {
    if (token === "A") {
      stack.push(aValue);
      return;
    }
    if (token === "B") {
      stack.push(bValue);
      return;
    }
    if (/^\d*\.?\d+$/.test(token)) {
      stack.push(Number(token));
      return;
    }
    if (token === "u-") {
      const value = stack.pop();
      if (value == null) {
        throw new Error("公式格式不正确");
      }
      stack.push(-value);
      return;
    }

    const right = stack.pop();
    const left = stack.pop();
    if (left == null || right == null) {
      throw new Error("公式格式不正确");
    }
    switch (token) {
      case "+":
        stack.push(left + right);
        break;
      case "-":
        stack.push(left - right);
        break;
      case "*":
        stack.push(left * right);
        break;
      case "/":
        stack.push(right === 0 ? NaN : left / right);
        break;
      case "^":
        stack.push(left ** right);
        break;
      default:
        throw new Error(`不支持的运算符: ${token}`);
    }
  });

  if (stack.length !== 1) {
    throw new Error("公式格式不正确");
  }
  return stack[0];
}

function createDerivedMetric() {
  const keyA = elements.formulaMetricA.value;
  const keyB = elements.formulaMetricB.value;
  const expression = elements.formulaExpression.value.trim();
  if (!keyA || !keyB || !expression) {
    setStatus("请先选择指标 A、指标 B，并填写公式");
    return;
  }
  const metaA = getMetricMeta(keyA);
  const metaB = getMetricMeta(keyB);
  if (!metaA || !metaB) return;
  const label = elements.formulaName.value.trim() || parseFormulaLabel(metaA, metaB, expression);
  const newKey = createId("metric");
  let rpnTokens;
  try {
    rpnTokens = toFormulaRpn(tokenizeFormula(expression));
  } catch (error) {
    setStatus(error.message || "公式解析失败");
    return;
  }

  state.rows.forEach((row) => {
    const a = row.metrics[keyA];
    const b = row.metrics[keyB];
    let value = null;
    if (a != null && b != null) {
      try {
        const result = evaluateFormulaRpn(rpnTokens, a, b);
        value = Number.isFinite(result) ? Number(result.toFixed(6)) : null;
      } catch {
        value = null;
      }
    }
    row.metrics[newKey] = value;
  });

  state.metricsMeta.push({
    key: newKey,
    label,
    derived: true,
    defaultAxis: "left",
    defaultType: "line",
  });
  state.metricSettings[newKey] = { visible: true, axis: "left", type: "line" };
  rebuildMetricSelectors();
  buildMetricPanel();
  renderChart();
  setStatus(`已生成派生指标：${label}`);
}

function hitTestDrawing(point) {
  const threshold = 8;
  for (let i = state.drawings.length - 1; i >= 0; i -= 1) {
    const shape = state.drawings[i];
    for (let j = 1; j < shape.points.length; j += 1) {
      const a = shape.points[j - 1];
      const b = shape.points[j];
      const lengthSquared = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      if (!lengthSquared) continue;
      const t = Math.max(0, Math.min(1, ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / lengthSquared));
      const px = a.x + t * (b.x - a.x);
      const py = a.y + t * (b.y - a.y);
      const distance = Math.hypot(point.x - px, point.y - py);
      if (distance <= threshold) return shape;
    }
  }
  return null;
}

function getStagePointFromClient(clientX, clientY) {
  const rect = elements.chartStage.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function getStagePoint(event) {
  if (event && Number.isFinite(event.x) && Number.isFinite(event.y) && !("clientX" in event)) {
    return { x: event.x, y: event.y };
  }
  return getStagePointFromClient(event.clientX, event.clientY);
}

function beginDrawing(event) {
  if (!["line", "dashed", "pen", "none", "eraser"].includes(state.drawingMode)) return;
  const point = getStagePoint(event);
  if (point.y > state.overlayHeight) return;
  if (state.drawingMode === "eraser") {
    const target = hitTestDrawing(point);
    if (target) {
      state.drawings = state.drawings.filter((item) => item !== target);
      renderDrawings();
    }
    return;
  }
  if (state.drawingMode === "none") {
    const target = hitTestDrawing(point);
    state.drawings.forEach((item) => { item.selected = item === target; });
    if (target) {
      state.activeDrag = { kind: "drawing", id: target.id, point };
    }
    renderDrawings();
    return;
  }
  state.draftDrawing = {
    id: createId("draw"),
    mode: state.drawingMode,
    color: elements.drawingColor.value,
    points: [point],
  };
}

function moveDrawing(event) {
  const point = getStagePoint(event);
  if (state.draftDrawing) {
    if (state.draftDrawing.mode === "pen") {
      state.draftDrawing.points.push(point);
    } else {
      state.draftDrawing.points = [state.draftDrawing.points[0], point];
    }
    renderDrawings();
    drawingCtx.save();
    drawingCtx.strokeStyle = state.draftDrawing.color;
    drawingCtx.lineWidth = 2;
    if (state.draftDrawing.mode === "dashed") drawingCtx.setLineDash([8, 6]);
    drawingCtx.beginPath();
    const [first, ...rest] = state.draftDrawing.points;
    drawingCtx.moveTo(first.x, first.y);
    rest.forEach((item) => drawingCtx.lineTo(item.x, item.y));
    drawingCtx.stroke();
    drawingCtx.restore();
    return;
  }
  if (state.activeDrag?.kind === "drawing") {
    const target = state.drawings.find((item) => item.id === state.activeDrag.id);
    if (!target) return;
    const dx = point.x - state.activeDrag.point.x;
    const dy = point.y - state.activeDrag.point.y;
    target.points = target.points.map((item) => ({ x: item.x + dx, y: item.y + dy }));
    state.activeDrag.point = point;
    renderDrawings();
  }
}

function endDrawing() {
  if (state.draftDrawing) {
    if (state.draftDrawing.points.length > 1) {
      state.drawings.push(state.draftDrawing);
    }
    state.draftDrawing = null;
    renderDrawings();
  }
  state.activeDrag = null;
}

async function uploadExcel() {
  if (dataLoadBusy) return;
  const file = elements.excelInput.files?.[0];
  if (!file) {
    setStatus("请先选择 Excel 文件");
    return;
  }
  setStatus("正在导入数据");
  setDataLoadBusy(true);
  const formData = new FormData();
  formData.append("file", file);
  try {
    const response = await fetch("/api/upload", { method: "POST", body: formData });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.detail || "导入失败");
    }
    applyDataset(payload, "multi");
    selectedStock = null;
    stockInput.value = "";
    loadButton.disabled = true;
    localDataset = payload;
    setStatus(state.uploadMeta?.hasCandlestick ? "数据已导入，可切换走势线 / 蜡烛图" : "数据已导入");
  } catch (error) {
    setStatus(error.message || "导入失败");
  } finally {
    setDataLoadBusy(false);
  }
}

function applyDataset(payload, mode) {
    state.rows = [...(payload.items || [])];
    // Empty endpoint slots preserve the selected calendar bounds without inventing prices.
    const bounds = [payload.meta.requestedStart, payload.meta.requestedEnd];
    for (const day of bounds) {
      if (day && !state.rows.some((row) => row.date === day)) state.rows.push({ date: day, metrics: {} });
    }
    state.rows.sort((a, b) => a.date.localeCompare(b.date));
    state.dates = state.rows.map((item) => item.date);
    state.uploadMeta = payload.meta || null;
    state.chartMode = mode;
    state.metricsMeta = (payload.meta.metrics || []).map((item) => ({
      key: item.key,
      label: item.label,
      derived: false,
      defaultAxis: item.defaultAxis || "left",
      defaultType: item.defaultType || "line",
    }));
    state.metricSettings = {};
    state.metricsMeta.forEach((meta, index) => {
      state.metricSettings[meta.key] = {
        visible: index < Math.min(4, state.metricsMeta.length),
        axis: meta.defaultAxis,
        type: meta.defaultType,
      };
    });
    state.annotations = [];
    state.textboxes = [];
    state.drawings = [];
    rebuildMetricSelectors();
    if (mode === "close" && payload.meta.ohlc?.close) {
      elements.primaryMetricSelect.value = payload.meta.ohlc.close;
      syncPrimaryMetricKey();
    }
    updateChartModeControl();
    buildMetricPanel();
    elements.symbolTitle.textContent = payload.meta.filename;
    updateSummary(payload.meta);
    document.getElementById("marketSourceInfo").textContent = payload.meta.source
      ? `来源：${payload.meta.source} · ${payload.meta.adjustment} · 实际数据 ${payload.meta.actualStart} 至 ${payload.meta.actualEnd} · 缺失交易日 ${payload.meta.missingDays}` : "本地 Excel";
    marketStart.value = payload.meta.requestedStart || payload.meta.startDate;
    marketEnd.value = payload.meta.requestedEnd || payload.meta.endDate;
    renderChart(true);
    setDrawingMode("none");
}

function bindMetricPanelEvents() {
  elements.metricConfigPanel.addEventListener("change", (event) => {
    const target = event.target;
    const row = target.closest(".metric-config-row");
    if (!row) return;
    applyMetricSelectionChanges({
      statusText: "图表已根据 Step 2 配置刷新",
    });
  });
}

function getChartPoint(event) {
  return getPrimaryPointFromPixel(event.clientX, event.clientY);
}

function handleChartInteraction(payload) {
  if (elements.annotationModal && !elements.annotationModal.classList.contains("hidden")) return;

  const target = payload?.target;
  if (target?.closest?.(".annotation-card, .textbox-card")) return;

  if (state.drawingMode === "bubble") {
    const point = getPrimaryPointFromPixel(payload.clientX, payload.clientY);
    if (!point) {
      setStatus("请在主绘图区内点击，并确保主指标当前位置有数据");
      return;
    }
    openEditor("bubble", point);
    return;
  }
  if (state.drawingMode === "textbox") {
    const stageRect = elements.chartStage.getBoundingClientRect();
    const stagePoint = {
      x: payload.clientX - stageRect.left,
      y: payload.clientY - stageRect.top,
    };
    if (stagePoint.y > state.overlayHeight) return;
    openEditor("textbox", { x: stagePoint.x, y: stagePoint.y, text: "" });
  }
}

function bindAnnotationLayerEvents() {
  elements.annotationLayer.addEventListener("pointerdown", (event) => {
    const card = event.target.closest(".annotation-card, .textbox-card");
    if (!card) return;
    event.preventDefault();
    const stagePoint = getStagePoint(event);
    state.activeDrag = {
      kind: card.dataset.kind,
      id: card.dataset.id,
      point: stagePoint,
    };
  });

  elements.annotationLayer.addEventListener("dblclick", (event) => {
    const card = event.target.closest(".annotation-card");
    if (!card) return;
    const target = state.annotations.find((item) => item.id === card.dataset.id);
    if (!target) return;
    openEditor("bubble", { ...target, id: target.id, text: target.text });
  });

  elements.annotationLayer.addEventListener("contextmenu", (event) => {
    const card = event.target.closest(".annotation-card, .textbox-card");
    if (!card) return;
    event.preventDefault();
    if (card.dataset.kind === "annotation") {
      state.annotations = state.annotations.filter((item) => item.id !== card.dataset.id);
    } else {
      state.textboxes = state.textboxes.filter((item) => item.id !== card.dataset.id);
    }
    renderAnnotations();
  });
}

function moveActiveCard(event) {
  if (!state.activeDrag || !["annotation", "textbox"].includes(state.activeDrag.kind)) return;
  const point = getStagePoint(event);
  const dx = point.x - state.activeDrag.point.x;
  const dy = point.y - state.activeDrag.point.y;
  const collection = state.activeDrag.kind === "annotation" ? state.annotations : state.textboxes;
  const target = collection.find((item) => item.id === state.activeDrag.id);
  if (!target) return;
  target.x += dx;
  target.y += dy;
  state.activeDrag.point = point;
  renderAnnotations();
}

function selectAllMetrics(visible) {
  Object.values(state.metricSettings).forEach((config) => {
    config.visible = visible;
  });
  buildMetricPanel();
  applyMetricSelectionChanges({
    statusText: visible ? "已全选指标并刷新图表" : "已清空指标并刷新图表",
  });
}

function serializeSvg() {
  const serializer = new XMLSerializer();
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serializer.serializeToString(elements.annotationSvg))}`;
}

async function downloadImage() {
  const stageRect = elements.chartStage.getBoundingClientRect();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(stageRect.width * window.devicePixelRatio);
  canvas.height = Math.round(stageRect.height * window.devicePixelRatio);
  const ctx = canvas.getContext("2d");
  ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
  ctx.fillStyle = "#fffdfa";
  ctx.fillRect(0, 0, stageRect.width, stageRect.height);

  const chartUrl = chart.getDataURL({ pixelRatio: window.devicePixelRatio, excludeComponents: ["dataZoom"] });
  const chartImage = new Image();
  chartImage.src = chartUrl;
  await chartImage.decode();
  ctx.drawImage(chartImage, 0, 0, stageRect.width, stageRect.height);
  ctx.drawImage(elements.drawingCanvas, 0, 0, stageRect.width, state.overlayHeight);

  const svgImage = new Image();
  svgImage.src = serializeSvg();
  await svgImage.decode();
  ctx.drawImage(svgImage, 0, 0, stageRect.width, state.overlayHeight);

  Array.from(elements.annotationLayer.children).forEach((node) => {
    const x = parseFloat(node.style.left || "0");
    const y = parseFloat(node.style.top || "0");
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#535a63";
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, width, height);
    ctx.strokeRect(x, y, width, height);
    if (node.classList.contains("annotation-card")) {
      const date = node.querySelector(".annotation-date")?.textContent || "";
      const body = node.querySelector(".annotation-body")?.textContent || "";
      ctx.fillStyle = "#9a3d3d";
      ctx.font = '12px "Source Serif 4", "Noto Sans SC", serif';
      ctx.fillText(date, x + 10, y + 18);
      ctx.fillStyle = "#20466f";
      ctx.font = '13px "IBM Plex Sans", "Noto Sans SC", sans-serif';
      body.split("\n").forEach((line, index) => ctx.fillText(line, x + 10, y + 38 + index * 18));
    } else {
      const body = node.querySelector(".textbox-body")?.textContent || "";
      ctx.fillStyle = "#20466f";
      ctx.font = '13px "IBM Plex Sans", "Noto Sans SC", sans-serif';
      body.split("\n").forEach((line, index) => ctx.fillText(line, x + 10, y + 20 + index * 18));
    }
  });

  const link = document.createElement("a");
  link.href = canvas.toDataURL("image/png");
  link.download = "review-chart.png";
  link.click();
}

elements.uploadButton.addEventListener("click", uploadExcel);
elements.downloadButton.addEventListener("click", downloadImage);
elements.createDerivedMetricButton.addEventListener("click", createDerivedMetric);
elements.primaryMetricSelect.addEventListener("change", () => {
  syncPrimaryMetricKey();
  renderChart();
  setDrawingMode(state.drawingMode);
});
elements.chartModeSelect.addEventListener("change", () => {
  state.chartMode = elements.chartModeSelect.value;
  if (["close", "candlestick"].includes(state.chartMode) && getOhlcKeys().close) {
    elements.primaryMetricSelect.value = getOhlcKeys().close;
    syncPrimaryMetricKey();
  }
  renderChart();
  setDrawingMode(state.drawingMode);
});
elements.selectAllMetricsButton.addEventListener("click", () => selectAllMetrics(true));
elements.clearMetricSelectionButton.addEventListener("click", () => selectAllMetrics(false));
elements.refreshChartButton.addEventListener("click", () => {
  applyMetricSelectionChanges({
    statusText: "图表已手动刷新",
  });
});
elements.cancelAnnotation.addEventListener("click", closeEditor);
elements.saveAnnotation.addEventListener("click", saveEditor);
elements.clearDrawingsButton.addEventListener("click", () => {
  state.drawings = [];
  renderDrawings();
});
elements.toolButtons.forEach((button) => {
  button.addEventListener("click", () => setDrawingMode(button.dataset.tool));
});

bindMetricPanelEvents();
bindAnnotationLayerEvents();

elements.chartStage.addEventListener("click", (event) => {
  handleChartInteraction({
    clientX: event.clientX,
    clientY: event.clientY,
    target: event.target,
  });
}, true);
elements.chartStage.addEventListener("mousemove", updateCursorReadout, true);
elements.chartStage.addEventListener("mouseleave", () => elements.cursorReadout.classList.remove("visible"), true);
window.addEventListener("pointermove", moveActiveCard);
window.addEventListener("pointerup", endDrawing);
window.addEventListener("resize", () => {
  chart.resize();
  resizeOverlay();
  renderDrawings();
  renderAnnotations();
});

chart.on("datazoom", () => {
  renderAnnotations();
});

chart.getZr().on("click", (event) => {
  const stageRect = elements.chartStage.getBoundingClientRect();
  handleChartInteraction({
    clientX: stageRect.left + event.offsetX,
    clientY: stageRect.top + event.offsetY,
    target: event.target?.dom || elements.chartDom,
  });
});

chart.getZr().on("mousedown", (event) => {
  beginDrawing({ x: event.offsetX, y: event.offsetY });
});

chart.getZr().on("mousemove", (event) => {
  if (state.draftDrawing || state.activeDrag?.kind === "drawing") {
    moveDrawing({ x: event.offsetX, y: event.offsetY });
  }
});

chart.getZr().on("mouseup", endDrawing);

setDrawingMode("none");
resizeOverlay();
updateChartModeControl();
chart.setOption({
  animation: false,
  grid: { left: 72, right: 72, top: 36, bottom: 92 },
  xAxis: { type: "category", data: [] },
  yAxis: [{ type: "value" }, { type: "value" }],
  dataZoom: [{ type: "inside" }, { type: "slider", bottom: 20, height: 32 }],
  series: [],
});

let dataLoadBusy = false;
let selectedStock = null;
let localDataset = null;
let searchTimer;
let searchGeneration = 0;
let searchController;
const stockInput = document.getElementById("stockSearch");
const suggestions = document.getElementById("stockSuggestions");
const searchHint = document.getElementById("stockSearchHint");
const loadButton = document.getElementById("loadMarketButton");
const marketStart = document.getElementById("marketStart");
const marketEnd = document.getElementById("marketEnd");

function localDate(value) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
const today = new Date();
const defaultEnd = new Date(today);
defaultEnd.setDate(defaultEnd.getDate() - 1);
marketEnd.value = localDate(defaultEnd);
marketEnd.max = localDate(today);
const initialStart = new Date(today);
initialStart.setDate(initialStart.getDate() - 90);
marketStart.value = localDate(initialStart);
marketStart.max = localDate(today);

function setDataLoadBusy(busy) {
  dataLoadBusy = busy;
  loadButton.disabled = busy || !selectedStock;
  elements.uploadButton.disabled = busy;
  stockInput.disabled = busy;
  marketStart.disabled = marketEnd.disabled = busy;
}

async function apiJson(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "请求参数无效，请检查日期和标的");
  return payload;
}

function closeSuggestions() {
  suggestions.hidden = true;
  stockInput.setAttribute("aria-expanded", "false");
}

stockInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchController?.abort();
  const generation = ++searchGeneration;
  selectedStock = null;
  loadButton.disabled = true;
  closeSuggestions();
  const keyword = stockInput.value.trim();
  if (!keyword) { searchHint.textContent = "输入简称或代码，从候选列表选择标的"; return; }
  searchHint.textContent = "正在查找候选标的…";
  searchTimer = setTimeout(async () => {
    searchController = new AbortController();
    try {
      const payload = await apiJson(`/api/market/search?q=${encodeURIComponent(keyword)}`, { signal: searchController.signal });
      if (generation !== searchGeneration) return;
      suggestions.replaceChildren();
      for (const item of payload.items) {
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("role", "option");
        button.textContent = `${item.name}　${item.code}`;
        button.addEventListener("click", () => {
          selectedStock = item;
          stockInput.value = `${item.name} ${item.code}`;
          closeSuggestions();
          searchHint.textContent = `已选择 ${item.name} · ${item.code}`;
          loadButton.disabled = dataLoadBusy;
          loadMarket();
        });
        suggestions.append(button);
      }
      suggestions.hidden = !payload.items.length;
      stockInput.setAttribute("aria-expanded", String(Boolean(payload.items.length)));
      searchHint.textContent = payload.items.length ? "请选择候选标的，支持方向键和回车" : "未找到匹配标的";
    } catch (error) {
      if (generation === searchGeneration && error.name !== "AbortError") searchHint.textContent = error.message;
    }
  }, 700);
});

stockInput.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" && !suggestions.hidden) {
    event.preventDefault(); suggestions.querySelector("button")?.focus();
  }
  if (event.key === "Escape") closeSuggestions();
});
suggestions.addEventListener("keydown", (event) => {
  const buttons = Array.from(suggestions.querySelectorAll("button"));
  const index = buttons.indexOf(document.activeElement);
  if (["ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  }
  if (event.key === "Escape") { closeSuggestions(); stockInput.focus(); }
});
document.addEventListener("click", (event) => { if (!event.target.closest(".symbol-search")) closeSuggestions(); });

async function loadMarket() {
  if (!selectedStock || dataLoadBusy) return;
  if (!validRequestedDates()) {
    setStatus("请输入有效的行情起止日期"); return;
  }
  const stock = { ...selectedStock };
  const start = marketStart.value;
  const end = marketEnd.value;
  setDataLoadBusy(true);
  setStatus("正在获取并校验前复权日线…");
  try {
    const payload = await apiJson("/api/market/history", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: stock.code, start, end }),
    });
    payload.meta.filename = `${stock.name} ${stock.code} · 前复权日线`;
    payload.meta.requestedStart = start;
    payload.meta.requestedEnd = end;
    localDataset = null;
    applyDataset(payload, "close");
    setStatus(`已加载 ${payload.items.length} 个交易日 · 可切换走势线 / 蜡烛图`);
  } catch (error) { setStatus(error.message); }
  finally { setDataLoadBusy(false); }
}
loadButton.addEventListener("click", loadMarket);

function updateRequestedDates() {
  if (!validRequestedDates()) {
    setStatus("请输入完整起止日期，开始日期须早于或等于结束日期"); return;
  }
  if (marketStart.value === state.uploadMeta?.requestedStart && marketEnd.value === state.uploadMeta?.requestedEnd) return;
  if (selectedStock) { loadMarket(); return; }
  if (!localDataset || dataLoadBusy) return;
  const start = marketStart.value;
  const end = marketEnd.value;
  const items = localDataset.items.filter((row) => row.date >= start && row.date <= end);
  if (!items.length) { setStatus("所设区间内没有本地行情数据"); return; }
  applyDataset({ items, meta: { ...localDataset.meta, points: items.length, requestedStart: start, requestedEnd: end } }, state.chartMode);
  setStatus(`已显示 ${start} 至 ${end}`);
}
function validRequestedDates() {
  return [marketStart, marketEnd].every((input) =>
    /^\d{4}-\d{2}-\d{2}$/.test(input.value) && Number(input.value.slice(0, 4)) >= 1900 && input.validity.valid
  ) && marketStart.value <= marketEnd.value;
}

// Native date inputs emit change for partial years (e.g. 0020).
// Commit only after leaving the pair of date fields, never during editing.
for (const input of [marketStart, marketEnd]) {
  input.addEventListener("blur", (event) => {
    if ([marketStart, marketEnd, loadButton].includes(event.relatedTarget)) return;
    updateRequestedDates();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); input.blur(); }
  });
}

apiJson("/api/market/status").then((result) => {
  document.getElementById("marketConnectionStatus").textContent = result.message;
}).catch(() => { document.getElementById("marketConnectionStatus").textContent = "无法读取 Quant 数据源状态"; });
