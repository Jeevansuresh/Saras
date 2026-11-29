//
//  saras-draw.js — drawing helpers available inside every visual card as the
//  global `Saras`. Cards are written by Claude; these helpers make physics and
//  maths diagrams look consistent and keep the card code short.
//
//  Coordinates are canvas pixels: x to the right, y DOWN. Angles in degrees
//  use the maths convention: 0 = right, 90 = up.
//
//  const stage = Saras.stage({ height: 260 });
//  Saras.animate(({ ctx, p, t }) => {
//    stage.clear();
//    Saras.ground(ctx, 220);
//    Saras.plane(ctx, 60 + p * 300, 120, { angle: 10 });
//    Saras.force(ctx, 60 + p * 300, 120, 0, 70, "Thrust", "#2563eb");
//  }, { duration: 4000 });
//  Saras.onCue((index) => { ... });   // fired as Saras speaks each [CUE]
//

(function () {
  "use strict";

  const palette = {
    ink: "#0f172a", muted: "#64748b", grid: "#e2e8f0",
    blue: "#2563eb", red: "#dc2626", green: "#16a34a", orange: "#ea580c", purple: "#7c3aed", yellow: "#ca8a04",
  };
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  let mainStage = null;

  /** A HiDPI canvas as wide as the card. Returns { canvas, ctx, width, height, clear() }. */
  function stage({ height = 260, width = null, background = "#ffffff", parent = document.body } = {}) {
    const canvas = document.createElement("canvas");
    const cssWidth = width || Math.max(240, Math.floor((parent.clientWidth || document.body.clientWidth || 440)));
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssWidth * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${height}px`;
    canvas.style.display = "block";
    canvas.style.maxWidth = "100%";
    parent.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const result = {
      canvas, ctx, width: cssWidth, height,
      clear() {
        ctx.save();
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, cssWidth, height);
        ctx.restore();
      },
    };
    result.clear();
    mainStage = mainStage || result;
    reportHeightSoon();
    return result;
  }

  function withStyle(ctx, style, draw) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    Object.assign(ctx, style);
    draw();
    ctx.restore();
  }

  function text(ctx, value, x, y, { color = palette.ink, size = 14, align = "left", baseline = "middle", bold = false, background = null } = {}) {
    withStyle(ctx, {}, () => {
      ctx.font = `${bold ? 600 : 400} ${size}px "Segoe UI", "Nirmala UI", system-ui, sans-serif`;
      ctx.textAlign = align;
      ctx.textBaseline = baseline;
      if (background) {
        const width = ctx.measureText(value).width;
        const left = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
        ctx.fillStyle = background;
        ctx.fillRect(left - 4, y - size / 2 - 3, width + 8, size + 6);
      }
      ctx.fillStyle = color;
      ctx.fillText(String(value), x, y);
    });
  }

  function arrow(ctx, x1, y1, x2, y2, { color = palette.ink, width = 3, label = "", head = 11, dashed = false, labelColor = null } = {}) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length < 1) return;
    withStyle(ctx, { strokeStyle: color, fillStyle: color, lineWidth: width }, () => {
      if (dashed) ctx.setLineDash([7, 6]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2 - Math.cos(angle) * head * 0.8, y2 - Math.sin(angle) * head * 0.8);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(angle - 0.42), y2 - head * Math.sin(angle - 0.42));
      ctx.lineTo(x2 - head * Math.cos(angle + 0.42), y2 - head * Math.sin(angle + 0.42));
      ctx.closePath();
      ctx.fill();
    });
    if (label) {
      // Put the label just past the arrow head, nudged away from the line,
      // then keep the whole label inside the canvas.
      const size = 13;
      ctx.save();
      ctx.font = `600 ${size}px "Segoe UI", "Nirmala UI", system-ui, sans-serif`;
      const labelWidth = ctx.measureText(label).width;
      ctx.restore();
      const canvasWidth = ctx.canvas.clientWidth || ctx.canvas.width;
      const canvasHeight = ctx.canvas.clientHeight || ctx.canvas.height;
      let labelX = x2 + Math.cos(angle) * 12 + (Math.abs(Math.cos(angle)) < 0.5 ? 8 : 0);
      let labelY = y2 + Math.sin(angle) * 12 - (Math.abs(Math.sin(angle)) < 0.5 ? 10 : 0);
      // Work with the label's left edge, whatever the natural alignment.
      if (Math.cos(angle) < -0.3) labelX -= labelWidth;
      labelX = clamp(labelX, 6, canvasWidth - labelWidth - 6);
      labelY = clamp(labelY, size / 2 + 5, canvasHeight - size / 2 - 5);
      text(ctx, label, labelX, labelY, { color: labelColor || color, size, bold: true, align: "left", background: "rgba(255,255,255,0.85)" });
    }
  }

  /** A force arrow from (x, y) at angleDegrees (0 = right, 90 = up), `length` pixels long. */
  function force(ctx, x, y, angleDegrees, length, label = "", color = palette.red) {
    const radians = toRadians(angleDegrees);
    arrow(ctx, x, y, x + Math.cos(radians) * length, y - Math.sin(radians) * length, { color, width: 3.5, label });
  }

  function dashed(ctx, x1, y1, x2, y2, { color = palette.muted, width = 1.5 } = {}) {
    withStyle(ctx, { strokeStyle: color, lineWidth: width }, () => {
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    });
  }

  function ground(ctx, y, { color = "#94a3b8", from = 0, to = null, hatch = true } = {}) {
    const right = to === null ? ctx.canvas.width : to;
    withStyle(ctx, { strokeStyle: color, lineWidth: 2 }, () => {
      ctx.beginPath();
      ctx.moveTo(from, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      if (!hatch) return;
      ctx.lineWidth = 1;
      for (let x = from; x < right; x += 14) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - 8, y + 9);
        ctx.stroke();
      }
    });
  }

  function box(ctx, x, y, width, height, { color = palette.blue, label = "", angle = 0 } = {}) {
    withStyle(ctx, { fillStyle: color, strokeStyle: palette.ink, lineWidth: 1.5 }, () => {
      ctx.translate(x + width / 2, y + height / 2);
      ctx.rotate(-toRadians(angle));
      ctx.fillRect(-width / 2, -height / 2, width, height);
      ctx.strokeRect(-width / 2, -height / 2, width, height);
      if (label) text(ctx, label, 0, 0, { color: "#fff", bold: true, align: "center" });
    });
  }

  function ball(ctx, x, y, radius, { color = palette.orange, label = "" } = {}) {
    withStyle(ctx, {}, () => {
      const gradient = ctx.createRadialGradient(x - radius / 3, y - radius / 3, radius / 5, x, y, radius);
      gradient.addColorStop(0, "#ffffff");
      gradient.addColorStop(0.25, color);
      gradient.addColorStop(1, color);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (label) text(ctx, label, x, y, { color: "#fff", bold: true, align: "center", size: 12 });
    });
  }

  /** Side view of a plane centred on (x, y), nose to the right, tilted by angle (degrees, nose up positive). */
  function plane(ctx, x, y, { angle = 0, size = 90, color = "#e2e8f0", accent = palette.blue } = {}) {
    const s = size / 100;
    withStyle(ctx, { strokeStyle: "#334155", lineWidth: 1.5 }, () => {
      ctx.translate(x, y);
      ctx.rotate(-toRadians(angle));
      ctx.scale(s, s);
      // Tail fin
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(-42, -4); ctx.lineTo(-52, -30); ctx.lineTo(-38, -30); ctx.lineTo(-26, -4); ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Fuselage
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-50, -6);
      ctx.quadraticCurveTo(-52, 6, -40, 8);
      ctx.lineTo(38, 8);
      ctx.quadraticCurveTo(54, 6, 56, 0);
      ctx.quadraticCurveTo(52, -8, 36, -9);
      ctx.lineTo(-40, -9);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Windows
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath(); ctx.moveTo(40, -7); ctx.quadraticCurveTo(50, -6, 52, -1); ctx.lineTo(42, -1); ctx.closePath(); ctx.fill();
      for (let wx = -28; wx <= 26; wx += 9) { ctx.beginPath(); ctx.arc(wx, -3, 1.8, 0, Math.PI * 2); ctx.fill(); }
      // Wing
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(-6, 2); ctx.lineTo(14, 2); ctx.lineTo(-12, 20); ctx.lineTo(-22, 20); ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Tailplane
      ctx.beginPath();
      ctx.moveTo(-40, 0); ctx.lineTo(-30, 0); ctx.lineTo(-44, 9); ctx.lineTo(-50, 9); ctx.closePath();
      ctx.fill(); ctx.stroke();
    });
  }

  function car(ctx, x, y, { size = 80, color = palette.red } = {}) {
    const s = size / 100;
    withStyle(ctx, { strokeStyle: "#334155", lineWidth: 1.5 }, () => {
      ctx.translate(x, y);
      ctx.scale(s, s);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-50, -10); ctx.lineTo(-46, -24); ctx.lineTo(-20, -26); ctx.lineTo(-6, -42); ctx.lineTo(26, -42);
      ctx.lineTo(40, -26); ctx.lineTo(50, -22); ctx.lineTo(50, -10); ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#bae6fd";
      ctx.beginPath(); ctx.moveTo(-14, -26); ctx.lineTo(-2, -38); ctx.lineTo(10, -38); ctx.lineTo(10, -26); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(14, -26); ctx.lineTo(14, -38); ctx.lineTo(24, -38); ctx.lineTo(34, -26); ctx.closePath(); ctx.fill();
      for (const wheelX of [-30, 30]) {
        ctx.fillStyle = "#1e293b"; ctx.beginPath(); ctx.arc(wheelX, -10, 10, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#cbd5e1"; ctx.beginPath(); ctx.arc(wheelX, -10, 4, 0, Math.PI * 2); ctx.fill();
      }
    });
  }

  /** Axes inside box {x, y, w, h} (canvas pixels) for the ranges given. Returns {toX, toY} mappers. */
  function axes(ctx, { box: area, xMin = -5, xMax = 5, yMin = -5, yMax = 5, xLabel = "x", yLabel = "y", grid = true } = {}) {
    const region = area || { x: 30, y: 10, w: ctx.canvas.clientWidth - 50 || 380, h: ctx.canvas.clientHeight - 40 || 220 };
    const toX = (value) => region.x + ((value - xMin) / (xMax - xMin)) * region.w;
    const toY = (value) => region.y + region.h - ((value - yMin) / (yMax - yMin)) * region.h;
    withStyle(ctx, { strokeStyle: palette.grid, lineWidth: 1 }, () => {
      if (grid) {
        const step = (range) => Math.pow(10, Math.floor(Math.log10(range / 2)));
        for (let gx = Math.ceil(xMin / step(xMax - xMin)) * step(xMax - xMin); gx <= xMax; gx += step(xMax - xMin)) {
          ctx.beginPath(); ctx.moveTo(toX(gx), region.y); ctx.lineTo(toX(gx), region.y + region.h); ctx.stroke();
        }
        for (let gy = Math.ceil(yMin / step(yMax - yMin)) * step(yMax - yMin); gy <= yMax; gy += step(yMax - yMin)) {
          ctx.beginPath(); ctx.moveTo(region.x, toY(gy)); ctx.lineTo(region.x + region.w, toY(gy)); ctx.stroke();
        }
      }
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = 1.5;
      const originX = toX(clamp(0, xMin, xMax));
      const originY = toY(clamp(0, yMin, yMax));
      ctx.beginPath(); ctx.moveTo(region.x, originY); ctx.lineTo(region.x + region.w, originY); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(originX, region.y); ctx.lineTo(originX, region.y + region.h); ctx.stroke();
      text(ctx, xLabel, region.x + region.w, originY - 10, { color: palette.muted, align: "right", size: 12 });
      text(ctx, yLabel, originX + 6, region.y + 8, { color: palette.muted, size: 12 });
    });
    return { toX, toY, box: region };
  }

  /** Plots y = fn(x) on axes from Saras.axes(). Draws only up to `until` (0..1) of the x range, for animation. */
  function plot(ctx, fn, mapper, { xMin = -5, xMax = 5, color = palette.blue, width = 3, until = 1 } = {}) {
    withStyle(ctx, { strokeStyle: color, lineWidth: width }, () => {
      ctx.beginPath();
      let started = false;
      const end = xMin + (xMax - xMin) * clamp(until, 0, 1);
      const steps = 300;
      for (let index = 0; index <= steps; index += 1) {
        const x = xMin + ((end - xMin) * index) / steps;
        const y = fn(x);
        if (!Number.isFinite(y)) { started = false; continue; }
        const px = mapper.toX(x);
        const py = mapper.toY(y);
        if (py < mapper.box.y - 200 || py > mapper.box.y + mapper.box.h + 200) { started = false; continue; }
        if (started) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        started = true;
      }
      ctx.stroke();
    });
  }

  const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);
  const lerp = (a, b, p) => a + (b - a) * p;

  /**
   * Runs draw({ ctx, t, p, dt }) every frame. t = seconds since start,
   * p = progress 0..1 over `duration` ms (wraps when loop is true).
   * Adds a small replay button. Returns { restart(), stop(), running }.
   */
  function animate(draw, { duration = 4000, loop = false, stage: target = null } = {}) {
    const drawingStage = target || mainStage || stage();
    let startedAt = performance.now();
    let lastFrame = startedAt;
    let frameRequest = null;
    const controller = { running: true };

    function frame(now) {
      const elapsed = now - startedAt;
      const rawProgress = elapsed / duration;
      const p = loop ? rawProgress % 1 : Math.min(1, rawProgress);
      try {
        draw({ ctx: drawingStage.ctx, stage: drawingStage, t: elapsed / 1000, p, dt: (now - lastFrame) / 1000 });
      } catch (error) {
        controller.running = false;
        console.error(error);
        return;
      }
      lastFrame = now;
      if (loop || rawProgress < 1) frameRequest = requestAnimationFrame(frame);
      else controller.running = false;
    }

    controller.restart = () => {
      cancelAnimationFrame(frameRequest);
      startedAt = performance.now();
      lastFrame = startedAt;
      controller.running = true;
      frameRequest = requestAnimationFrame(frame);
    };
    controller.stop = () => {
      cancelAnimationFrame(frameRequest);
      controller.running = false;
    };
    addReplayButton(controller.restart);
    frameRequest = requestAnimationFrame(frame);
    return controller;
  }

  let replayButton = null;
  function addReplayButton(onReplay) {
    if (!replayButton) {
      replayButton = document.createElement("button");
      replayButton.type = "button";
      replayButton.textContent = "↻ replay";
      replayButton.title = "Play the animation again";
      replayButton.style.cssText = "position:fixed;top:8px;right:8px;z-index:10;border:1px solid #cbd5e1;border-radius:8px;background:rgba(255,255,255,.92);color:#334155;font:12px 'Segoe UI',sans-serif;padding:3px 8px;cursor:pointer";
      document.body.appendChild(replayButton);
    }
    replayButton.onclick = onReplay;
  }

  // Speech cues: the board forwards each [CUE] as Saras reaches it.
  const cueListeners = [];
  const api = {
    cueIndex: -1,
    onCue(listener) {
      cueListeners.push(listener);
      // Catch up if a cue already arrived before this card's code ran.
      for (let index = 0; index <= api.cueIndex; index += 1) listener(index, receivedCueNames[index] || "");
    },
  };
  const receivedCueNames = [];
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.type !== "saras-cue" || event.source !== window.parent) return;
    const index = Number(data.index) || 0;
    receivedCueNames[index] = String(data.name || "");
    api.cueIndex = Math.max(api.cueIndex, index);
    for (const listener of cueListeners) {
      try { listener(index, receivedCueNames[index]); } catch (error) { console.error(error); }
    }
  });

  // Tell the board how tall the card wants to be.
  let heightTimer = null;
  function reportHeightSoon() {
    clearTimeout(heightTimer);
    heightTimer = setTimeout(() => {
      const height = Math.ceil(document.documentElement.scrollHeight);
      window.parent.postMessage({ type: "saras-resize", height }, "*");
    }, 30);
  }
  window.addEventListener("load", reportHeightSoon);
  if (window.ResizeObserver) {
    window.addEventListener("DOMContentLoaded", () => new ResizeObserver(reportHeightSoon).observe(document.body));
  }

  /** Renders LaTeX into an element (KaTeX is bundled). */
  function math(element, latex, { display = false } = {}) {
    window.katex.render(latex, element, { displayMode: display, throwOnError: false });
    reportHeightSoon();
  }

  Object.assign(api, {
    palette, stage, animate, text, arrow, force, dashed, ground, box, ball, plane, car, axes, plot, math,
    ease, lerp, clamp, toRadians, reportHeight: reportHeightSoon,
  });
  window.Saras = api;
})();
