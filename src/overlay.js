// Renders the blue buddy for one display. The main process computes the
// buddy's global position every frame; this overlay subtracts its own
// display origin and draws, so the buddy moves seamlessly across monitors.

const queryParameters = new URLSearchParams(location.search);
const displayOriginX = Number(queryParameters.get("originX") || 0);
const displayOriginY = Number(queryParameters.get("originY") || 0);

const buddyCanvas = document.getElementById("buddyCanvas");
const drawingContext = buddyCanvas.getContext("2d");

const buddyBlue = "#3b82f6";
const buddyBlueGlow = "rgba(59, 130, 246, 0.55)";
const bubbleBackground = "rgba(17, 24, 39, 0.92)";
const bubbleText = "#f9fafb";

let latestFrame = null;
let smoothedAudioLevel = 0;
const waveformBarHistory = new Array(7).fill(0);
let previousVoiceState = "idle";

function resizeCanvasToWindow() {
  const pixelRatio = window.devicePixelRatio || 1;
  buddyCanvas.width = Math.round(window.innerWidth * pixelRatio);
  buddyCanvas.height = Math.round(window.innerHeight * pixelRatio);
  drawingContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
}
window.addEventListener("resize", resizeCanvasToWindow);
resizeCanvasToWindow();

window.saras.on("overlay-frame", (frame) => {
  latestFrame = frame;
});

function drawBuddyTriangle(localX, localY, headingRadians, pulseScale) {
  drawingContext.save();
  drawingContext.translate(localX, localY);
  drawingContext.rotate(headingRadians);
  drawingContext.scale(pulseScale, pulseScale);

  // Cursor-shaped triangle with its tip at the origin, pointing up-left.
  drawingContext.beginPath();
  drawingContext.moveTo(0, 0);
  drawingContext.lineTo(4, 17);
  drawingContext.lineTo(8.5, 11);
  drawingContext.lineTo(16, 9);
  drawingContext.closePath();

  drawingContext.shadowColor = buddyBlueGlow;
  drawingContext.shadowBlur = 14;
  drawingContext.fillStyle = buddyBlue;
  drawingContext.fill();
  drawingContext.shadowBlur = 0;
  drawingContext.lineWidth = 1.5;
  drawingContext.strokeStyle = "rgba(255,255,255,0.9)";
  drawingContext.stroke();
  drawingContext.restore();
}

function drawVoiceIndicator(frame, timeMs) {
  const state = frame.voiceState;
  if (state !== previousVoiceState) {
    waveformBarHistory.fill(0);
    smoothedAudioLevel = 0;
    previousVoiceState = state;
  }
  if (!frame.showVoiceIndicator || (state === "idle" && !frame.showIdleIndicator)) return;

  const x = window.innerWidth / 2;
  const y = 28;
  drawingContext.save();
  drawingContext.fillStyle = state === "idle" ? "rgba(17,24,39,0.72)" : bubbleBackground;
  const width = state === "idle" ? 62 : 134;
  roundedRectanglePath(x - width / 2, y - 14, width, 28, 14);
  drawingContext.fill();
  drawingContext.strokeStyle = "rgba(255,255,255,0.22)";
  drawingContext.stroke();

  drawingContext.fillStyle = bubbleText;
  drawingContext.font = "600 12px Segoe UI, sans-serif";
  drawingContext.textBaseline = "middle";

  if (state === "idle") {
    drawingContext.textAlign = "center";
    drawingContext.fillText("Saras", x, y);
  } else {
    drawingContext.textAlign = "left";
    const label = state === "listening" ? "Listening" : state === "processing" ? "Thinking" : "Speaking";
    drawingContext.fillText(label, x - 16, y);
    if (state === "processing") {
      drawingContext.strokeStyle = "#93c5fd";
      drawingContext.lineWidth = 2;
      drawingContext.lineCap = "round";
      drawingContext.beginPath();
      drawingContext.arc(x - 39, y, 6, timeMs / 145, timeMs / 145 + Math.PI * 1.4);
      drawingContext.stroke();
    } else {
      smoothedAudioLevel += (frame.audioLevel - smoothedAudioLevel) * 0.4;
      waveformBarHistory.shift();
      waveformBarHistory.push(smoothedAudioLevel);
      drawingContext.fillStyle = "#93c5fd";
      for (const [index, level] of waveformBarHistory.entries()) {
        const height = 3 + Math.min(13, level * 48);
        roundedRectanglePath(x - 51 + index * 4, y - height / 2, 2.5, height, 1.25);
        drawingContext.fill();
      }
    }
  }
  drawingContext.restore();
}

function roundedRectanglePath(x, y, width, height, radius) {
  drawingContext.beginPath();
  drawingContext.moveTo(x + radius, y);
  drawingContext.arcTo(x + width, y, x + width, y + height, radius);
  drawingContext.arcTo(x + width, y + height, x, y + height, radius);
  drawingContext.arcTo(x, y + height, x, y, radius);
  drawingContext.arcTo(x, y, x + width, y, radius);
  drawingContext.closePath();
}

/** Text bubble that wraps to a max width and stays inside the display. */
function drawTextBubble(localX, localY, text, isLabel) {
  const maxBubbleWidth = isLabel ? 240 : 360;
  const padding = 9;
  const lineHeight = 17;
  drawingContext.save();
  drawingContext.font = `${isLabel ? 600 : 500} 13px "Segoe UI", system-ui, sans-serif`;

  const wrappedLines = [];
  let currentLine = "";
  for (const word of text.split(/\s+/)) {
    const candidateLine = currentLine ? `${currentLine} ${word}` : word;
    if (drawingContext.measureText(candidateLine).width > maxBubbleWidth - padding * 2 && currentLine) {
      wrappedLines.push(currentLine);
      currentLine = word;
    } else {
      currentLine = candidateLine;
    }
  }
  if (currentLine) wrappedLines.push(currentLine);

  const textWidth = Math.max(...wrappedLines.map((line) => drawingContext.measureText(line).width));
  const bubbleWidth = textWidth + padding * 2;
  const bubbleHeight = wrappedLines.length * lineHeight + padding * 2 - 4;
  const bubbleX = Math.min(Math.max(8, localX), window.innerWidth - bubbleWidth - 8);
  const bubbleY = Math.min(Math.max(8, localY), window.innerHeight - bubbleHeight - 8);

  drawingContext.fillStyle = isLabel ? buddyBlue : bubbleBackground;
  roundedRectanglePath(bubbleX, bubbleY, bubbleWidth, bubbleHeight, 9);
  drawingContext.fill();

  drawingContext.fillStyle = bubbleText;
  drawingContext.textBaseline = "top";
  wrappedLines.forEach((line, lineIndex) => {
    drawingContext.fillText(line, bubbleX + padding, bubbleY + padding - 2 + lineIndex * lineHeight);
  });
  drawingContext.restore();
}

// MARK: - Screen marks (circles, arrows, boxes, underlines drawn by Claude)

const markColor = "#ff5a36";
const markGlow = "rgba(255, 90, 54, 0.45)";
const markDrawInMs = 650;
const markFadeOutMs = 600;

function easeOutCubic(progress) {
  return 1 - Math.pow(1 - progress, 3);
}

function drawMarkLabel(text, x, y) {
  drawingContext.save();
  drawingContext.font = '600 13px "Segoe UI", "Nirmala UI", system-ui, sans-serif';
  const width = drawingContext.measureText(text).width + 16;
  const height = 24;
  const labelX = Math.min(Math.max(8, x), window.innerWidth - width - 8);
  const labelY = Math.min(Math.max(8, y), window.innerHeight - height - 8);
  drawingContext.fillStyle = markColor;
  roundedRectanglePath(labelX, labelY, width, height, 8);
  drawingContext.fill();
  drawingContext.fillStyle = "#fff";
  drawingContext.textBaseline = "middle";
  drawingContext.fillText(text, labelX + 8, labelY + height / 2 + 0.5);
  drawingContext.restore();
}

function drawScreenMark(mark) {
  const progress = easeOutCubic(Math.min(1, mark.ageMs / markDrawInMs));
  const fadeStart = mark.lifetimeMs - markFadeOutMs;
  const opacity = mark.ageMs > fadeStart ? Math.max(0, 1 - (mark.ageMs - fadeStart) / markFadeOutMs) : 1;
  if (opacity <= 0) return;
  const points = mark.points.map((point) => ({ x: point.x - displayOriginX, y: point.y - displayOriginY }));

  drawingContext.save();
  drawingContext.globalAlpha = opacity;
  drawingContext.strokeStyle = markColor;
  drawingContext.lineWidth = 3.5;
  drawingContext.lineCap = "round";
  drawingContext.lineJoin = "round";
  drawingContext.shadowColor = markGlow;
  drawingContext.shadowBlur = 10;

  let labelX = points[0].x;
  let labelY = points[0].y;

  if (mark.kind === "circle") {
    // A hand-drawn loop: starts at the top-left and overshoots a little.
    const { x, y } = points[0];
    const radiusX = mark.radius * 1.08;
    const radiusY = mark.radius * 0.92;
    const startAngle = -Math.PI * 0.75;
    drawingContext.beginPath();
    drawingContext.ellipse(x, y, radiusX, radiusY, -0.08, startAngle, startAngle + Math.PI * 2.12 * progress);
    drawingContext.stroke();
    labelX = x + radiusX * 0.7;
    labelY = y - radiusY - 30;
  } else if (mark.kind === "box") {
    const left = Math.min(points[0].x, points[1].x);
    const top = Math.min(points[0].y, points[1].y);
    const width = Math.abs(points[1].x - points[0].x);
    const height = Math.abs(points[1].y - points[0].y);
    drawingContext.shadowBlur = 0;
    drawingContext.fillStyle = "rgba(255, 214, 10, 0.28)";
    drawingContext.fillRect(left, top, width * progress, height);
    drawingContext.lineWidth = 2.5;
    roundedRectanglePath(left - 3, top - 3, width + 6, height + 6, 6);
    drawingContext.globalAlpha = opacity * progress;
    drawingContext.stroke();
    labelX = left;
    labelY = top - 30;
  } else {
    const start = points[0];
    const end = points[1];
    const tip = { x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress };
    drawingContext.beginPath();
    drawingContext.moveTo(start.x, start.y);
    drawingContext.lineTo(tip.x, tip.y);
    drawingContext.stroke();
    if (mark.kind === "arrow" && progress > 0.15) {
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const headLength = 16;
      drawingContext.beginPath();
      drawingContext.moveTo(tip.x - headLength * Math.cos(angle - 0.45), tip.y - headLength * Math.sin(angle - 0.45));
      drawingContext.lineTo(tip.x, tip.y);
      drawingContext.lineTo(tip.x - headLength * Math.cos(angle + 0.45), tip.y - headLength * Math.sin(angle + 0.45));
      drawingContext.stroke();
    }
    // Arrows label their tail; underlines label just above their start.
    labelX = mark.kind === "arrow" ? start.x - 8 : start.x;
    labelY = mark.kind === "arrow" ? start.y + (start.y <= end.y ? -32 : 8) : start.y - 34;
  }
  drawingContext.restore();

  if (mark.label && progress >= 1) {
    drawingContext.save();
    drawingContext.globalAlpha = opacity;
    drawMarkLabel(mark.label, labelX, labelY);
    drawingContext.restore();
  }
}

// MARK: - Drawing on the screen while asking (hold Ctrl + Alt and drag)
//
// While push-to-talk is held, the main process makes this overlay accept the
// mouse. Strokes are drawn here instantly and sent to the main process in
// global coordinates, so they can be drawn onto the screenshot Claude sees.

const inkColor = "#ff3b30";
const inkWidth = 4;
let isInkModeOn = false;
let inkStrokes = [];
let currentInkStroke = null;

function finishInkStroke() {
  if (!currentInkStroke) return;
  const stroke = currentInkStroke;
  currentInkStroke = null;
  if (stroke.length < 2) return;
  inkStrokes.push(stroke);
  window.saras.send("ink-stroke", {
    points: stroke.map((point) => ({ x: point.x + displayOriginX, y: point.y + displayOriginY })),
  });
}

window.saras.on("ink-mode", ({ enabled } = {}) => {
  isInkModeOn = Boolean(enabled);
  document.body.style.cursor = isInkModeOn ? "crosshair" : "";
  if (!isInkModeOn) finishInkStroke();
});

window.saras.on("ink-clear", () => {
  inkStrokes = [];
  currentInkStroke = null;
});

buddyCanvas.addEventListener("pointerdown", (event) => {
  if (!isInkModeOn || event.button !== 0) return;
  buddyCanvas.setPointerCapture(event.pointerId);
  currentInkStroke = [{ x: event.clientX, y: event.clientY }];
});

buddyCanvas.addEventListener("pointermove", (event) => {
  if (!currentInkStroke) return;
  const events = event.getCoalescedEvents ? event.getCoalescedEvents() : [event];
  for (const item of events.length ? events : [event]) currentInkStroke.push({ x: item.clientX, y: item.clientY });
});

buddyCanvas.addEventListener("pointerup", finishInkStroke);
buddyCanvas.addEventListener("pointercancel", finishInkStroke);

function traceInkStroke(context, points, scale = 1) {
  if (points.length < 2) return;
  context.beginPath();
  context.moveTo(points[0].x * scale, points[0].y * scale);
  for (let index = 1; index < points.length - 1; index += 1) {
    const midX = (points[index].x + points[index + 1].x) / 2;
    const midY = (points[index].y + points[index + 1].y) / 2;
    context.quadraticCurveTo(points[index].x * scale, points[index].y * scale, midX * scale, midY * scale);
  }
  const last = points[points.length - 1];
  context.lineTo(last.x * scale, last.y * scale);
  context.stroke();
}

function drawInk() {
  if (isInkModeOn) {
    // A practically invisible fill so every pixel takes the mouse while drawing.
    drawingContext.fillStyle = "rgba(0, 0, 0, 0.012)";
    drawingContext.fillRect(0, 0, window.innerWidth, window.innerHeight);
  }
  if (!inkStrokes.length && !currentInkStroke) return;
  drawingContext.save();
  drawingContext.strokeStyle = inkColor;
  drawingContext.lineWidth = inkWidth;
  drawingContext.lineCap = "round";
  drawingContext.lineJoin = "round";
  drawingContext.shadowColor = "rgba(255, 59, 48, 0.35)";
  drawingContext.shadowBlur = 6;
  for (const stroke of inkStrokes) traceInkStroke(drawingContext, stroke);
  if (currentInkStroke) traceInkStroke(drawingContext, currentInkStroke);
  drawingContext.restore();
}

// Draws strokes (already in image pixels) onto a screenshot for Claude.
window.saras.on("ink-compose", async ({ composeId, imageBase64, mediaType, strokes, lineWidth } = {}) => {
  try {
    const bytes = Uint8Array.from(atob(imageBase64), (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: mediaType || "image/jpeg" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    context.strokeStyle = inkColor;
    context.lineWidth = lineWidth || inkWidth;
    context.lineCap = "round";
    context.lineJoin = "round";
    for (const stroke of strokes || []) traceInkStroke(context, stroke);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    const buffer = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < buffer.length; index += 0x8000) binary += String.fromCharCode(...buffer.subarray(index, index + 0x8000));
    window.saras.send("ink-composed", { composeId, imageBase64: btoa(binary) });
  } catch (error) {
    window.saras.send("ink-composed", { composeId, error: String(error) });
  }
});

function renderFrame(timeMs) {
  requestAnimationFrame(renderFrame);
  drawingContext.clearRect(0, 0, window.innerWidth, window.innerHeight);
  drawInk();
  if (!latestFrame) return;

  const frame = latestFrame;
  // Marks may be on this display even when the buddy is on another one.
  for (const mark of frame.screenMarks || []) drawScreenMark(mark);

  drawVoiceIndicator(frame, timeMs);

  const localX = frame.buddyX - displayOriginX;
  const localY = frame.buddyY - displayOriginY;

  // Skip drawing when the buddy is on another display.
  const margin = 400;
  if (localX < -margin || localY < -margin || localX > window.innerWidth + margin || localY > window.innerHeight + margin) {
    return;
  }

  const pulseScale = frame.voiceState === "responding" ? 1 + Math.sin(timeMs / 180) * 0.08 : 1;
  drawBuddyTriangle(localX, localY, frame.headingRadians, pulseScale);

  if (frame.pointingLabel) {
    drawTextBubble(localX + 20, localY + 20, frame.pointingLabel, true);
  } else if (frame.statusBubbleText) {
    drawTextBubble(localX + 24, localY + 26, frame.statusBubbleText, false);
  }
}
requestAnimationFrame(renderFrame);
