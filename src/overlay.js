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
const waveformBarHistory = new Array(9).fill(0);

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

function drawWaveform(localX, localY) {
  const barWidth = 3;
  const barGap = 2.5;
  const maxBarHeight = 22;
  waveformBarHistory.shift();
  waveformBarHistory.push(smoothedAudioLevel);

  drawingContext.save();
  drawingContext.fillStyle = bubbleBackground;
  roundedRectanglePath(localX - 6, localY - maxBarHeight / 2 - 6, waveformBarHistory.length * (barWidth + barGap) + 10, maxBarHeight + 12, 10);
  drawingContext.fill();

  drawingContext.fillStyle = buddyBlue;
  waveformBarHistory.forEach((level, barIndex) => {
    const barHeight = Math.max(3, Math.min(maxBarHeight, level * maxBarHeight * 4));
    roundedRectanglePath(localX + barIndex * (barWidth + barGap), localY - barHeight / 2, barWidth, barHeight, 1.5);
    drawingContext.fill();
  });
  drawingContext.restore();
}

function drawSpinner(localX, localY, timeMs) {
  const spinnerRadius = 8;
  const startAngle = (timeMs / 160) % (Math.PI * 2);
  drawingContext.save();
  drawingContext.lineWidth = 2.5;
  drawingContext.lineCap = "round";
  drawingContext.strokeStyle = "rgba(59,130,246,0.25)";
  drawingContext.beginPath();
  drawingContext.arc(localX, localY, spinnerRadius, 0, Math.PI * 2);
  drawingContext.stroke();
  drawingContext.strokeStyle = buddyBlue;
  drawingContext.beginPath();
  drawingContext.arc(localX, localY, spinnerRadius, startAngle, startAngle + Math.PI * 1.2);
  drawingContext.stroke();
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

function renderFrame(timeMs) {
  requestAnimationFrame(renderFrame);
  drawingContext.clearRect(0, 0, window.innerWidth, window.innerHeight);
  if (!latestFrame) return;

  const frame = latestFrame;
  const localX = frame.buddyX - displayOriginX;
  const localY = frame.buddyY - displayOriginY;

  // Skip drawing when the buddy is on another display.
  const margin = 400;
  if (localX < -margin || localY < -margin || localX > window.innerWidth + margin || localY > window.innerHeight + margin) {
    return;
  }

  smoothedAudioLevel += (frame.audioLevel - smoothedAudioLevel) * 0.4;

  const pulseScale = frame.voiceState === "responding" ? 1 + Math.sin(timeMs / 180) * 0.08 : 1;

  if (frame.voiceState === "processing") {
    drawSpinner(localX + 8, localY + 8, timeMs);
  } else {
    drawBuddyTriangle(localX, localY, frame.headingRadians, pulseScale);
  }

  if (frame.voiceState === "listening") {
    drawWaveform(localX + 24, localY + 10);
  }

  if (frame.pointingLabel) {
    drawTextBubble(localX + 20, localY + 20, frame.pointingLabel, true);
  } else if (frame.statusBubbleText) {
    drawTextBubble(localX + 24, localY + 26, frame.statusBubbleText, false);
  }
}
requestAnimationFrame(renderFrame);
