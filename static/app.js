const excelInput = document.getElementById("excelInput");
const chartType = document.getElementById("chartType");
const uploadButton = document.getElementById("uploadButton");
const downloadButton = document.getElementById("downloadButton");
const clearDrawingsButton = document.getElementById("clearDrawingsButton");
const drawingColor = document.getElementById("drawingColor");
const statusChip = document.getElementById("statusChip");
const symbolTitle = document.getElementById("symbolTitle");
const resolverName = document.getElementById("resolverName");
const startDate = document.getElementById("startDate");
const endDate = document.getElementById("endDate");
const pointCount = document.getElementById("pointCount");
const providerName = document.getElementById("providerName");
const annotationModal = document.getElementById("annotationModal");
const annotationMeta = document.getElementById("annotationMeta");
const annotationText = document.getElementById("annotationText");
const modalTitle = document.getElementById("modalTitle");
const saveAnnotation = document.getElementById("saveAnnotation");
const cancelAnnotation = document.getElementById("cancelAnnotation");
const chartStage = document.getElementById("chartStage");
const drawingCanvas = document.getElementById("drawingCanvas");
const annotationSvg = document.getElementById("annotationSvg");
const annotationLayer = document.getElementById("annotationLayer");
const toolButtons = Array.from(document.querySelectorAll(".tool-button[data-tool]"));

const chart = echarts.init(document.getElementById("chart"));
const drawingCtx = drawingCanvas.getContext("2d");

let historyData = [];
let annotations = [];
let textboxes = [];
let pendingAnnotation = null;
let hasCandlestick = false;
let drawingMode = "none";
let drawings = [];
let activeDrawing = null;
let draggingOverlay = null;
let overlayIdCounter = 1;

function nextOverlayId() {
  overlayIdCounter += 1;
  return `overlay-${overlayIdCounter}`;
}

function setStatus(text, danger = false) {
  statusChip.textContent = text;
  statusChip.style.color = danger ? "#b94c3b" : "#173a63";
}

function resizeDrawingCanvas() {
  const rect = chartStage.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  drawingCanvas.width = rect.width * ratio;
  drawingCanvas.height = rect.height * ratio;
  drawingCanvas.style.width = `${rect.width}px`;
  drawingCanvas.style.height = `${rect.height}px`;
  drawingCtx.setTransform(ratio, 0, 0, ratio, 0, 0);

  annotationSvg.setAttribute("width", `${rect.width}`);
  annotationSvg.setAttribute("height", `${rect.height}`);
  annotationSvg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);

  redrawDrawings();
  renderOverlayLayer();
}

function buildSeries(type) {
  if (type === "candlestick" && hasCandlestick) {
    return [{
      name: "日K",
      type: "candlestick",
      data: historyData.map((item) => [item.open, item.close, item.low, item.high]),
      itemStyle: {
        color: "#c75b39",
        color0: "#1f7a63",
        borderColor: "#c75b39",
        borderColor0: "#1f7a63",
      },
    }];
  }

  return [{
    name: "收盘价",
    type: "line",
    smooth: false,
    symbol: "none",
    lineStyle: {
      color: "#173a63",
      width: 2,
    },
    areaStyle: {
      color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
        { offset: 0, color: "rgba(23, 58, 99, 0.14)" },
        { offset: 1, color: "rgba(23, 58, 99, 0.01)" },
      ]),
    },
    data: historyData.map((item) => item.close),
  }];
}

function renderChart() {
  if (!historyData.length) {
    chart.clear();
    redrawDrawings();
    renderOverlayLayer();
    return;
  }

  const type = chartType.value === "candlestick" && hasCandlestick ? "candlestick" : "line";
  const dates = historyData.map((item) => item.date);

  chart.setOption({
    backgroundColor: "transparent",
    animationDuration: 250,
    textStyle: {
      fontFamily: "IBM Plex Sans, Noto Sans SC, sans-serif",
    },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "cross" },
      borderColor: "#d7dce2",
      borderWidth: 1,
      backgroundColor: "rgba(255,255,255,0.96)",
      textStyle: { color: "#17212f" },
      formatter(params) {
        if (!params.length) {
          return "";
        }
        const point = historyData[params[0].dataIndex];
        return [
          point.date,
          `开盘: ${point.open ?? "-"}`,
          `收盘: ${point.close ?? "-"}`,
          `最低: ${point.low ?? "-"}`,
          `最高: ${point.high ?? "-"}`,
          `成交量: ${point.volume ?? "-"}`,
        ].join("<br/>");
      },
    },
    grid: {
      left: 58,
      right: 28,
      top: 26,
      bottom: 104,
    },
    xAxis: {
      type: "category",
      data: dates,
      boundaryGap: type === "candlestick",
      axisLine: { lineStyle: { color: "#cfd5dc" } },
      axisLabel: { color: "#6b7683" },
    },
    yAxis: {
      scale: true,
      axisLine: { show: false },
      axisLabel: { color: "#6b7683" },
      splitLine: { lineStyle: { color: "#eceff3" } },
    },
    dataZoom: [
      { type: "inside", start: 70, end: 100 },
      {
        type: "slider",
        bottom: 26,
        height: 42,
        start: 70,
        end: 100,
        borderColor: "#dfe4ea",
        fillerColor: "rgba(23, 58, 99, 0.12)",
        backgroundColor: "#f5f7f9",
        handleStyle: { color: "#173a63" },
      },
    ],
    series: buildSeries(type),
  }, true);

  resizeDrawingCanvas();
}

function getAnchorPixel(annotation) {
  const rawIndex = historyData.findIndex((item) => item.date === annotation.date);
  if (rawIndex === -1) {
    return null;
  }
  const pixel = chart.convertToPixel({ seriesIndex: 0 }, [rawIndex, annotation.price]);
  if (!pixel || Number.isNaN(pixel[0]) || Number.isNaN(pixel[1])) {
    return null;
  }
  return { x: pixel[0], y: pixel[1] };
}

function clampOverlayPosition(box) {
  const rect = chartStage.getBoundingClientRect();
  box.x = Math.max(8, Math.min(box.x, rect.width - box.width));
  box.y = Math.max(8, Math.min(box.y, rect.height - box.height));
}

function renderOverlayLayer() {
  annotationLayer.innerHTML = "";
  annotationSvg.innerHTML = "";

  annotations.forEach((annotation) => {
    const anchor = getAnchorPixel(annotation);
    if (!anchor) {
      return;
    }

    const card = document.createElement("div");
    card.className = "annotation-card";
    card.dataset.id = annotation.id;
    card.style.left = `${annotation.x}px`;
    card.style.top = `${annotation.y}px`;
    card.innerHTML = `
      <p class="annotation-date">${annotation.date}</p>
      <p class="annotation-body">${annotation.text}</p>
    `;

    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", `${anchor.x}`);
    line.setAttribute("y1", `${anchor.y}`);
    line.setAttribute("x2", `${annotation.x + 14}`);
    line.setAttribute("y2", `${annotation.y + 14}`);
    line.setAttribute("stroke", "#535a63");
    line.setAttribute("stroke-width", "1.5");
    annotationSvg.appendChild(line);

    attachOverlayDrag(card, annotation, "annotation");
    annotationLayer.appendChild(card);
  });

  textboxes.forEach((textbox) => {
    const card = document.createElement("div");
    card.className = "textbox-card";
    card.dataset.id = textbox.id;
    card.style.left = `${textbox.x}px`;
    card.style.top = `${textbox.y}px`;
    card.innerHTML = `
      <p class="textbox-date">${textbox.date || "文本框"}</p>
      <p class="textbox-body">${textbox.text}</p>
    `;
    attachOverlayDrag(card, textbox, "textbox");
    annotationLayer.appendChild(card);
  });
}

function attachOverlayDrag(node, model, kind) {
  node.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const rect = node.getBoundingClientRect();
    const stageRect = chartStage.getBoundingClientRect();
    draggingOverlay = {
      kind,
      model,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      stageRect,
    };
  });

  node.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (kind === "annotation") {
      annotations = annotations.filter((item) => item.id !== model.id);
    } else {
      textboxes = textboxes.filter((item) => item.id !== model.id);
    }
    renderOverlayLayer();
  });
}

function pointerMoveOverlay(event) {
  if (!draggingOverlay) {
    return;
  }
  const x = event.clientX - draggingOverlay.stageRect.left - draggingOverlay.offsetX;
  const y = event.clientY - draggingOverlay.stageRect.top - draggingOverlay.offsetY;
  draggingOverlay.model.x = x;
  draggingOverlay.model.y = y;
  clampOverlayPosition({
    x: draggingOverlay.model.x,
    y: draggingOverlay.model.y,
    width: draggingOverlay.width,
    height: draggingOverlay.height,
  });
  draggingOverlay.model.x = Math.max(8, Math.min(x, draggingOverlay.stageRect.width - draggingOverlay.width - 8));
  draggingOverlay.model.y = Math.max(8, Math.min(y, draggingOverlay.stageRect.height - draggingOverlay.height - 8));
  renderOverlayLayer();
}

function buildAnnotation(date, price, text) {
  return {
    id: nextOverlayId(),
    date,
    price,
    text,
    x: 120,
    y: 120,
  };
}

function buildTextbox(text, x, y) {
  return {
    id: nextOverlayId(),
    date: "",
    text,
    x,
    y,
  };
}

function openAnnotationModal(point, kind = "annotation") {
  pendingAnnotation = { ...point, kind };
  modalTitle.textContent = kind === "textbox" ? "插入文本框" : "添加气泡说明";
  annotationMeta.textContent = kind === "textbox" ? "将在当前图层插入一个自由文本框" : `${point.date} · 价格 ${point.price}`;
  annotationText.value = "";
  annotationModal.classList.remove("hidden");
  annotationText.focus();
}

function closeAnnotationModal() {
  annotationModal.classList.add("hidden");
  pendingAnnotation = null;
  annotationText.value = "";
}

function drawSingleDrawing(drawing) {
  drawingCtx.save();
  drawingCtx.lineWidth = drawing.type === "pen" ? 2.2 : 2;
  drawingCtx.lineCap = "round";
  drawingCtx.lineJoin = "round";
  drawingCtx.strokeStyle = drawing.color;
  drawingCtx.setLineDash(drawing.type === "dashed" ? [8, 6] : []);

  if (drawing.type === "pen") {
    if (!drawing.points.length) {
      drawingCtx.restore();
      return;
    }
    drawingCtx.beginPath();
    drawingCtx.moveTo(drawing.points[0].x, drawing.points[0].y);
    for (let i = 1; i < drawing.points.length; i += 1) {
      drawingCtx.lineTo(drawing.points[i].x, drawing.points[i].y);
    }
    drawingCtx.stroke();
  } else {
    drawingCtx.beginPath();
    drawingCtx.moveTo(drawing.start.x, drawing.start.y);
    drawingCtx.lineTo(drawing.end.x, drawing.end.y);
    drawingCtx.stroke();
  }

  drawingCtx.restore();
}

function redrawDrawings() {
  drawingCtx.clearRect(0, 0, drawingCanvas.width, drawingCanvas.height);
  drawings.forEach(drawSingleDrawing);
  if (activeDrawing) {
    drawSingleDrawing(activeDrawing);
  }
}

function distanceToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy)));
  const projX = start.x + t * dx;
  const projY = start.y + t * dy;
  return Math.hypot(point.x - projX, point.y - projY);
}

function hitTestDrawing(point) {
  for (let i = drawings.length - 1; i >= 0; i -= 1) {
    const drawing = drawings[i];
    if (drawing.type === "pen") {
      for (let j = 1; j < drawing.points.length; j += 1) {
        if (distanceToSegment(point, drawing.points[j - 1], drawing.points[j]) < 8) {
          return i;
        }
      }
    } else if (distanceToSegment(point, drawing.start, drawing.end) < 8) {
      return i;
    }
  }
  return -1;
}

function setDrawingMode(mode) {
  drawingMode = mode;
  toolButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.tool === mode);
  });
  drawingCanvas.style.pointerEvents = mode === "none" ? "none" : "auto";
}

function getCanvasPoint(event) {
  const rect = drawingCanvas.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
}

function beginDrawing(event) {
  if (!historyData.length || drawingMode === "none") {
    return;
  }
  const point = getCanvasPoint(event);

  if (drawingMode === "eraser") {
    const hitIndex = hitTestDrawing(point);
    if (hitIndex >= 0) {
      drawings.splice(hitIndex, 1);
      redrawDrawings();
    }
    return;
  }

  if (drawingMode === "textbox") {
    openAnnotationModal({ x: point.x, y: point.y, date: "", price: "" }, "textbox");
    return;
  }

  if (drawingMode === "pen") {
    activeDrawing = {
      type: "pen",
      color: drawingColor.value,
      points: [point],
    };
  } else {
    activeDrawing = {
      type: drawingMode,
      color: drawingColor.value,
      start: point,
      end: point,
    };
  }
  redrawDrawings();
}

function moveDrawing(event) {
  if (!activeDrawing) {
    return;
  }
  const point = getCanvasPoint(event);
  if (activeDrawing.type === "pen") {
    activeDrawing.points.push(point);
  } else {
    activeDrawing.end = point;
  }
  redrawDrawings();
}

function endDrawing() {
  if (!activeDrawing) {
    return;
  }
  if (activeDrawing.type === "pen" && activeDrawing.points.length < 2) {
    activeDrawing = null;
    redrawDrawings();
    return;
  }
  if (activeDrawing.type !== "pen") {
    const dx = activeDrawing.end.x - activeDrawing.start.x;
    const dy = activeDrawing.end.y - activeDrawing.start.y;
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) {
      activeDrawing = null;
      redrawDrawings();
      return;
    }
  }
  drawings.push(activeDrawing);
  activeDrawing = null;
  redrawDrawings();
}

async function uploadExcel() {
  const file = excelInput.files[0];
  if (!file) {
    setStatus("请先选择 Excel 文件", true);
    return;
  }

  setStatus("正在导入 Excel");
  annotations = [];
  textboxes = [];
  drawings = [];
  activeDrawing = null;
  pendingAnnotation = null;

  try {
    const formData = new FormData();
    formData.append("file", file);

    const response = await fetch("/api/upload", {
      method: "POST",
      body: formData,
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.detail || "Excel 导入失败");
    }

    historyData = payload.items || [];
    hasCandlestick = Boolean(payload.meta.hasCandlestick);
    symbolTitle.textContent = payload.meta.filename;
    startDate.textContent = payload.meta.startDate || "-";
    endDate.textContent = payload.meta.endDate || "-";
    pointCount.textContent = `${payload.meta.points}`;
    providerName.textContent = hasCandlestick ? "支持" : "仅折线";
    resolverName.textContent = Object.values(payload.meta.columns).filter(Boolean).join(" / ");

    if (!hasCandlestick && chartType.value === "candlestick") {
      chartType.value = "line";
    }

    renderChart();
    setStatus(`已导入 ${payload.meta.filename}`);
  } catch (error) {
    historyData = [];
    renderChart();
    setStatus(error.message || "Excel 导入失败", true);
  }
}

async function downloadImage() {
  if (!historyData.length) {
    setStatus("请先导入并绘图", true);
    return;
  }

  const chartDataUrl = chart.getDataURL({
    type: "png",
    pixelRatio: 2,
    backgroundColor: "#fffdfa",
  });
  const chartImage = new Image();
  chartImage.src = chartDataUrl;
  await chartImage.decode();

  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = chartImage.width;
  exportCanvas.height = chartImage.height;
  const exportCtx = exportCanvas.getContext("2d");
  exportCtx.drawImage(chartImage, 0, 0);

  const ratioX = exportCanvas.width / drawingCanvas.clientWidth;
  const ratioY = exportCanvas.height / drawingCanvas.clientHeight;

  exportCtx.save();
  exportCtx.scale(ratioX, ratioY);
  exportCtx.drawImage(drawingCanvas, 0, 0, drawingCanvas.clientWidth, drawingCanvas.clientHeight);

  exportCtx.strokeStyle = "#535a63";
  exportCtx.lineWidth = 1.5;
  annotations.forEach((annotation) => {
    const anchor = getAnchorPixel(annotation);
    if (!anchor) {
      return;
    }
    exportCtx.beginPath();
    exportCtx.moveTo(anchor.x, anchor.y);
    exportCtx.lineTo(annotation.x + 14, annotation.y + 14);
    exportCtx.stroke();

    drawExportCard(exportCtx, annotation.x, annotation.y, annotation.date, annotation.text);
  });

  textboxes.forEach((textbox) => {
    drawExportCard(exportCtx, textbox.x, textbox.y, textbox.date || "文本框", textbox.text);
  });
  exportCtx.restore();

  const link = document.createElement("a");
  link.href = exportCanvas.toDataURL("image/png");
  link.download = `${symbolTitle.textContent || "price-chart"}.png`;
  link.click();
}

function drawExportCard(ctx, x, y, dateText, bodyText) {
  const width = 220;
  const padding = 14;
  const lineHeight = 18;
  const bodyLines = String(bodyText).split("\n");
  const height = 28 + bodyLines.length * lineHeight + padding;

  ctx.save();
  ctx.fillStyle = "rgba(251,243,226,0.98)";
  ctx.strokeStyle = "rgba(183,139,67,0.34)";
  ctx.lineWidth = 1;
  roundRect(ctx, x, y, width, height, 14);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#9a3d3d";
  ctx.font = '12px "Source Serif 4"';
  ctx.fillText(dateText, x + padding, y + 18);

  ctx.fillStyle = "#20466f";
  ctx.font = '13px "IBM Plex Sans"';
  bodyLines.forEach((line, index) => {
    ctx.fillText(line, x + padding, y + 40 + index * lineHeight);
  });
  ctx.restore();
}

function roundRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

uploadButton.addEventListener("click", uploadExcel);
downloadButton.addEventListener("click", downloadImage);
chartType.addEventListener("change", renderChart);
cancelAnnotation.addEventListener("click", closeAnnotationModal);
clearDrawingsButton.addEventListener("click", () => {
  drawings = [];
  activeDrawing = null;
  redrawDrawings();
});

toolButtons.forEach((button) => {
  button.addEventListener("click", () => setDrawingMode(button.dataset.tool));
});

function closeAnnotationModal() {
  annotationModal.classList.add("hidden");
  pendingAnnotation = null;
  annotationText.value = "";
}

saveAnnotation.addEventListener("click", () => {
  if (!pendingAnnotation) {
    return;
  }
  const text = annotationText.value.trim();
  if (!text) {
    annotationText.focus();
    return;
  }

  if (pendingAnnotation.kind === "textbox") {
    textboxes.push(buildTextbox(text, pendingAnnotation.x, pendingAnnotation.y));
  } else {
    const annotation = buildAnnotation(pendingAnnotation.date, pendingAnnotation.price, text);
    annotation.x = pendingAnnotation.x;
    annotation.y = pendingAnnotation.y;
    annotations.push(annotation);
  }

  closeAnnotationModal();
  renderOverlayLayer();
});

annotationModal.addEventListener("click", (event) => {
  if (event.target === annotationModal) {
    closeAnnotationModal();
  }
});

function buildAnnotation(date, price, text) {
  return {
    id: nextOverlayId(),
    date,
    price,
    text,
    x: 120,
    y: 120,
  };
}

function buildTextbox(text, x, y) {
  return {
    id: nextOverlayId(),
    date: "",
    text,
    x,
    y,
  };
}

chart.getZr().on("dblclick", (event) => {
  if (!historyData.length || drawingMode !== "none") {
    return;
  }
  const pointInGrid = chart.convertFromPixel({ seriesIndex: 0 }, [event.offsetX, event.offsetY]);
  if (!pointInGrid || pointInGrid[0] == null) {
    return;
  }

  const rawIndex = Math.round(pointInGrid[0]);
  if (rawIndex < 0 || rawIndex >= historyData.length) {
    return;
  }

  const point = historyData[rawIndex];
  const price = point.close ?? point.open ?? point.high ?? point.low;
  if (price == null) {
    return;
  }

  pendingAnnotation = {
    kind: "annotation",
    date: point.date,
    price,
    x: Math.min(event.offsetX + 18, chartStage.clientWidth - 220),
    y: Math.min(event.offsetY + 18, chartStage.clientHeight - 120),
  };
  modalTitle.textContent = "添加气泡说明";
  annotationMeta.textContent = `${point.date} · 价格 ${price}`;
  annotationText.value = "";
  annotationModal.classList.remove("hidden");
  annotationText.focus();
});

drawingCanvas.addEventListener("pointerdown", beginDrawing);
drawingCanvas.addEventListener("pointermove", moveDrawing);
drawingCanvas.addEventListener("pointerup", endDrawing);
drawingCanvas.addEventListener("pointerleave", endDrawing);

window.addEventListener("pointermove", pointerMoveOverlay);
window.addEventListener("pointerup", () => {
  draggingOverlay = null;
});

window.addEventListener("resize", () => {
  chart.resize();
  resizeDrawingCanvas();
});

setDrawingMode("none");
resizeDrawingCanvas();
