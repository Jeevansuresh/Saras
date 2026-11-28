const surface = document.getElementById("selectionSurface");
const canvas = document.getElementById("annotationCanvas");
const rectangle = document.getElementById("selectionRectangle");
const toolbar = document.getElementById("annotationToolbar");
const hint = document.getElementById("selectionHint");
const query = new URLSearchParams(location.search);
const displayId = query.get("displayId");
const selectionId = query.get("selectionId");
const context = canvas.getContext("2d");
let pointerId = null;
let startPoint = null;
let selectionRect = null;
let currentShape = null;
let marks = [];
let activeTool = "select";
let activeColor = "#ff3b30";
toolbar.hidden = query.get("active") !== "true";

function clampToDisplay(point) {
  return {
    x: Math.max(0, Math.min(window.innerWidth, point.x)),
    y: Math.max(0, Math.min(window.innerHeight, point.y)),
  };
}

function resizeCanvas() {
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * scale);
  canvas.height = Math.round(window.innerHeight * scale);
  canvas.style.width = `${window.innerWidth}px`;
  canvas.style.height = `${window.innerHeight}px`;
  drawMarks();
}

function traceShape(context2d, shape) {
  context2d.strokeStyle = shape.color;
  context2d.lineWidth = shape.width;
  context2d.lineCap = "round";
  context2d.lineJoin = "round";
  if (shape.type === "highlighter") {
    context2d.globalAlpha = 0.34;
    context2d.lineWidth = shape.width;
  }
  if (shape.type === "pen" || shape.type === "highlighter") {
    const points = shape.points || [];
    if (!points.length) return;
    context2d.beginPath();
    context2d.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length - 1; i += 1) {
      const midpoint = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
      context2d.quadraticCurveTo(points[i].x, points[i].y, midpoint.x, midpoint.y);
    }
    if (points.length > 1) context2d.lineTo(points[points.length - 1].x, points[points.length - 1].y);
    context2d.stroke();
  } else if (shape.type === "ellipse") {
    const x = Math.min(shape.start.x, shape.end.x);
    const y = Math.min(shape.start.y, shape.end.y);
    context2d.beginPath();
    context2d.ellipse(x + Math.abs(shape.end.x - shape.start.x) / 2, y + Math.abs(shape.end.y - shape.start.y) / 2,
      Math.abs(shape.end.x - shape.start.x) / 2, Math.abs(shape.end.y - shape.start.y) / 2, 0, 0, Math.PI * 2);
    context2d.stroke();
  } else if (shape.type === "arrow") {
    const { start, end } = shape;
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const head = Math.max(14, shape.width * 3);
    context2d.beginPath();
    context2d.moveTo(start.x, start.y);
    context2d.lineTo(end.x, end.y);
    context2d.moveTo(end.x - head * Math.cos(angle - Math.PI / 6), end.y - head * Math.sin(angle - Math.PI / 6));
    context2d.lineTo(end.x, end.y);
    context2d.lineTo(end.x - head * Math.cos(angle + Math.PI / 6), end.y - head * Math.sin(angle + Math.PI / 6));
    context2d.stroke();
  }
  context2d.globalAlpha = 1;
}

function drawMarks(previewShape = null) {
  const scale = window.devicePixelRatio || 1;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, window.innerWidth, window.innerHeight);
  [...marks, previewShape].filter(Boolean).forEach((shape) => traceShape(context, shape));
}

function setTool(tool) {
  activeTool = tool;
  surface.dataset.tool = tool;
  hint.textContent = tool === "select"
    ? "drag to select an area · then Done or Enter"
    : `draw with ${tool} · Ctrl+Z to undo · Done or Enter to ask`;
  toolbar.querySelectorAll("[data-tool]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
  });
}

function completeSelection() {
  if (pointerId !== null) return;
  window.saras.send("selection-complete", { displayId, selectionId, rect: selectionRect, marks });
}

toolbar.addEventListener("pointerdown", (event) => event.stopPropagation());
toolbar.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.tool) setTool(button.dataset.tool);
  else if (button.dataset.color) {
    activeColor = button.dataset.color;
    toolbar.querySelectorAll("[data-color]").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
  } else if (button.id === "undoMark") {
    marks.pop();
    drawMarks();
  } else if (button.id === "clearMarks") {
    marks = [];
    selectionRect = null;
    rectangle.style.display = "none";
    drawMarks();
  } else if (button.id === "finishSelection") completeSelection();
});

surface.addEventListener("pointerenter", () => window.saras.send("selection-active", { displayId, selectionId }));
surface.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || pointerId !== null || event.target.closest("#annotationToolbar")) return;
  pointerId = event.pointerId;
  startPoint = clampToDisplay({ x: event.clientX, y: event.clientY });
  surface.setPointerCapture(pointerId);
  if (activeTool === "select") {
    selectionRect = { x: startPoint.x, y: startPoint.y, width: 0, height: 0 };
    rectangle.style.display = "block";
  } else {
    currentShape = {
      type: activeTool,
      color: activeColor,
      width: activeTool === "highlighter" ? 28 : 6,
      points: [startPoint],
      start: startPoint,
      end: startPoint,
    };
  }
});

surface.addEventListener("pointermove", (event) => {
  if (event.pointerId !== pointerId) return;
  const point = clampToDisplay({ x: event.clientX, y: event.clientY });
  if (activeTool === "select") {
    selectionRect = { x: Math.min(startPoint.x, point.x), y: Math.min(startPoint.y, point.y),
      width: Math.abs(point.x - startPoint.x), height: Math.abs(point.y - startPoint.y) };
    Object.assign(rectangle.style, { left: `${selectionRect.x}px`, top: `${selectionRect.y}px`,
      width: `${selectionRect.width}px`, height: `${selectionRect.height}px` });
  } else if (currentShape) {
    currentShape.end = point;
    if (activeTool === "pen" || activeTool === "highlighter") currentShape.points.push(point);
    drawMarks(currentShape);
  }
});

surface.addEventListener("pointerup", (event) => {
  if (event.pointerId !== pointerId) return;
  const point = clampToDisplay({ x: event.clientX, y: event.clientY });
  if (activeTool === "select") {
    selectionRect = { x: Math.min(startPoint.x, point.x), y: Math.min(startPoint.y, point.y),
      width: Math.abs(point.x - startPoint.x), height: Math.abs(point.y - startPoint.y) };
    Object.assign(rectangle.style, { left: `${selectionRect.x}px`, top: `${selectionRect.y}px`,
      width: `${selectionRect.width}px`, height: `${selectionRect.height}px` });
  } else if (currentShape) {
    currentShape.end = point;
    if ((activeTool === "pen" || activeTool === "highlighter") && currentShape.points.length === 1) currentShape.points.push(point);
    marks.push(currentShape);
    currentShape = null;
    drawMarks();
  }
  pointerId = null;
  startPoint = null;
});

surface.addEventListener("pointercancel", () => {
  pointerId = null;
  startPoint = null;
  currentShape = null;
  drawMarks();
});

surface.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  window.saras.send("selection-cancel", { selectionId });
});

document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    marks.pop();
    drawMarks();
  } else if (event.key === "Enter") {
    event.preventDefault();
    completeSelection();
  } else if (event.key === "Escape") {
    event.preventDefault();
    window.saras.send("selection-cancel", { selectionId });
  }
});

window.saras.on("selection-set-active", ({ displayId: activeDisplayId, selectionId: activeSelectionId }) => {
  toolbar.hidden = activeSelectionId !== selectionId || activeDisplayId !== displayId;
});
window.saras.on("selection-confirm", ({ selectionId: activeSelectionId }) => {
  if (activeSelectionId === selectionId) completeSelection();
});
window.saras.on("selection-undo", ({ selectionId: activeSelectionId }) => {
  if (activeSelectionId !== selectionId) return;
  marks.pop();
  drawMarks();
});

window.saras.on("compose-annotations", ({ composeId, imageBase64, imageWidth, imageHeight, pixelPerDipX, pixelPerDipY, annotations }) => {
  const image = new Image();
  image.onload = () => {
    const offscreen = document.createElement("canvas");
    offscreen.width = imageWidth;
    offscreen.height = imageHeight;
    const offscreenContext = offscreen.getContext("2d");
    offscreenContext.drawImage(image, 0, 0, imageWidth, imageHeight);
    offscreenContext.setTransform(pixelPerDipX, 0, 0, pixelPerDipY, 0, 0);
    annotations.forEach((shape) => traceShape(offscreenContext, shape));
    window.saras.send("annotations-composed", { composeId,
      imageBase64: offscreen.toDataURL("image/png").split(",")[1] });
  };
  image.src = `data:image/png;base64,${imageBase64}`;
});

setTool("select");
resizeCanvas();
window.addEventListener("resize", resizeCanvas);
