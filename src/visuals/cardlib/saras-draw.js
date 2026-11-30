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

  // Saras palette: navy ink on warm paper, clear strokes, light tints, marigold accent.
  const palette = {
    ink: "#1f2430", muted: "#8a8f99", grid: "rgba(70,58,36,0.16)", paper: "#fffdf9",
    blue: "#3d6fd9", red: "#e05a47", green: "#2f9e6a", orange: "#ef8a2b", purple: "#7a5fd6", yellow: "#f09a1a", marigold: "#f09a1a",
    fill: { blue: "#e8effc", red: "#fdebe7", green: "#e5f5ec", orange: "#fdeedd", purple: "#efeafb", yellow: "#fff3dc", marigold: "#fff3dc", grey: "#f1efea" },
  };
  const SANS = 'Bahnschrift, "Segoe UI Variable Text", "Segoe UI", "Nirmala UI", sans-serif';
  const SERIF = '"Sitka Heading", "Sitka Text", Cambria, "Nirmala UI", serif';
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  let mainStage = null;
  const stageSizes = new WeakMap();

  /** A HiDPI canvas that scales to fit the card. Returns { canvas, ctx, width, height, clear() }. */
  function stage({ height = 260, width = null, background = null, parent = document.body } = {}) {
    const canvas = document.createElement("canvas");
    const measuredWidth = parent.clientWidth - parseFloat(getComputedStyle(parent).paddingLeft)
      - parseFloat(getComputedStyle(parent).paddingRight);
    const drawingWidth = width || Math.max(440, Math.floor(measuredWidth));
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(drawingWidth * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${drawingWidth}px`;
    canvas.style.height = "auto";
    canvas.style.display = "block";
    canvas.style.maxWidth = "100%";
    parent.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    stageSizes.set(canvas, { width: drawingWidth, height });
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const result = {
      canvas, ctx, width: drawingWidth, height,
      clear() {
        ctx.save();
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        if (background) {
          ctx.fillStyle = background;
          ctx.fillRect(0, 0, drawingWidth, height);
        } else ctx.clearRect(0, 0, drawingWidth, height);
        ctx.restore();
      },
    };
    result.clear();
    mainStage = mainStage || result;
    reportHeightSoon();
    return result;
  }

  // Explanatory text lives outside the drawing, including during animation.
  const stageLegends = new WeakMap();
  function legend(stage, entries) {
    const key = JSON.stringify(entries);
    let row = stageLegends.get(stage);
    if (row?.dataset.entries === key) return;
    if (!row) {
      row = document.createElement("ul");
      row.setAttribute("aria-label", "Diagram legend");
      row.style.cssText = "display:flex;flex-wrap:wrap;gap:6px 10px;list-style:none;padding:0;margin:8px 0 0";
      stage.canvas.after(row);
      stageLegends.set(stage, row);
    }
    row.dataset.entries = key;
    row.replaceChildren(...entries.map(({ label, color }) => {
      const item = document.createElement("li");
      item.textContent = label;
      item.style.cssText = "box-sizing:border-box;max-width:100%;overflow-wrap:anywhere;border:1px solid #ded9d0;border-left:4px solid;padding:3px 7px;border-radius:4px;background:#fffdf9;color:#1f2430";
      item.style.borderLeftColor = color || palette.ink;
      return item;
    }));
    reportHeightSoon();
  }

  function withStyle(ctx, style, draw) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    Object.assign(ctx, style);
    draw();
    ctx.restore();
  }

  function text(ctx, value, x, y, { color = palette.ink, size = 15, align = "left", baseline = "middle", bold = false, background = null } = {}) {
    withStyle(ctx, {}, () => {
      ctx.font = `${bold ? 600 : 400} ${size}px ${SANS}`;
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

  function arrow(ctx, x1, y1, x2, y2, { color = palette.ink, width = 1.6, label = "", head = 9, dashed = false, labelColor = null } = {}) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length < 1) return;
    withStyle(ctx, { strokeStyle: color, fillStyle: color, lineWidth: width }, () => {
      if (dashed) ctx.setLineDash([7, 6]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2 - Math.cos(angle) * 1.5, y2 - Math.sin(angle) * 1.5);
      ctx.stroke();
      ctx.setLineDash([]);
      // Open chevron head, rounded ends.
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(x2 - head * Math.cos(angle - 0.5), y2 - head * Math.sin(angle - 0.5));
      ctx.lineTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(angle + 0.5), y2 - head * Math.sin(angle + 0.5));
      ctx.stroke();
    });
    if (label) {
      // Put the label just past the arrow head, nudged away from the line,
      // then keep the whole label inside the canvas.
      const size = 15;
      ctx.save();
      ctx.font = `400 ${size}px ${SANS}`;
      const labelWidth = ctx.measureText(label).width;
      ctx.restore();
      const stageSize = stageSizes.get(ctx.canvas);
      const canvasWidth = stageSize?.width || ctx.canvas.clientWidth || ctx.canvas.width;
      const canvasHeight = stageSize?.height || ctx.canvas.clientHeight || ctx.canvas.height;
      let labelX = x2 + Math.cos(angle) * 12 + (Math.abs(Math.cos(angle)) < 0.5 ? 8 : 0);
      let labelY = y2 + Math.sin(angle) * 12 - (Math.abs(Math.sin(angle)) < 0.5 ? 10 : 0);
      // Work with the label's left edge, whatever the natural alignment.
      if (Math.cos(angle) < -0.3) labelX -= labelWidth;
      labelX = clamp(labelX, 6, canvasWidth - labelWidth - 6);
      labelY = clamp(labelY, size / 2 + 5, canvasHeight - size / 2 - 5);
      text(ctx, label, labelX, labelY, { color: labelColor || palette.ink, size, align: "left" });
    }
  }

  /** A force arrow from (x, y) at angleDegrees (0 = right, 90 = up), `length` pixels long. */
  function force(ctx, x, y, angleDegrees, length, label = "", color = palette.red) {
    const radians = toRadians(angleDegrees);
    arrow(ctx, x, y, x + Math.cos(radians) * length, y - Math.sin(radians) * length, { color, width: 3.5, label });
  }

  // Progress is measured by distance, so the marker moves at a steady speed around bends.
  function traverse(ctx, points, progress, { mode = "visit", color = palette.blue, width = 4 } = {}) {
    if (!Number.isFinite(progress) || points.length < 2) return;
    let total = 0;
    const segments = [];
    for (let index = 1; index < points.length; index += 1) {
      const [x1, y1] = points[index - 1];
      const [x2, y2] = points[index];
      const length = Math.hypot(x2 - x1, y2 - y1);
      if (!Number.isFinite(length)) return;
      if (!length) continue;
      segments.push({ x1, y1, x2, y2, length, start: total });
      total += length;
    }
    if (!segments.length) return;
    const distance = total * clamp(progress, 0, 1);
    const position = (at) => {
      const segment = segments.find(({ start, length }) => at <= start + length) || segments.at(-1);
      const fraction = (at - segment.start) / segment.length;
      return [lerp(segment.x1, segment.x2, fraction), lerp(segment.y1, segment.y2, fraction)];
    };
    const tip = position(distance);
    withStyle(ctx, { strokeStyle: color, fillStyle: color, lineWidth: width }, () => {
      ctx.beginPath();
      ctx.moveTo(segments[0].x1, segments[0].y1);
      for (const { x2, y2, start, length } of segments) {
        if (start + length >= distance) break;
        ctx.lineTo(x2, y2);
      }
      ctx.lineTo(...tip);
      ctx.globalAlpha *= mode === "flow" ? 0.42 : 0.72;
      ctx.stroke();
    });
    withStyle(ctx, { fillStyle: color, strokeStyle: "#ffffff", lineWidth: 1.4 }, () => {
      const count = mode === "flow" ? Math.min(5, Math.floor(distance / 10)) : 0;
      for (let index = count; index >= 0; index -= 1) {
        const [x, y] = position(distance - index * 10);
        ctx.beginPath();
        ctx.arc(x, y, index === 0 ? width + 1 : Math.max(2, width * (1 - index * 0.1)), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    });
    return tip;
  }

  // Reserve a readable spot for this badge beside the node or edge.
  function valueChange(ctx, label, before, after, x, y, progress, { at = 1, size = 14 } = {}) {
    const changed = before !== after && progress >= at;
    const value = changed ? `${label}: ${before} → ${after}` : `${label}: ${before}`;
    text(ctx, value, x, y, {
      align: "center", size, bold: changed,
      color: changed ? "#713f12" : palette.ink,
      background: changed ? "#fef3c7" : "#fffdf9",
    });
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
    const right = to ?? stageSizes.get(ctx.canvas)?.width ?? ctx.canvas.width;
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

  /** Colour name ("blue") or hex: a pastel fill with a matching stroke. */
  function swatch(color) {
    if (palette.fill[color]) return { fill: palette.fill[color], stroke: palette[color] || palette.muted };
    return { fill: color, stroke: palette.ink };
  }

  function box(ctx, x, y, width, height, { color = "blue", label = "", angle = 0 } = {}) {
    const { fill, stroke } = swatch(color);
    withStyle(ctx, { fillStyle: fill, strokeStyle: stroke, lineWidth: 1.5 }, () => {
      ctx.translate(x + width / 2, y + height / 2);
      ctx.rotate(-toRadians(angle));
      ctx.beginPath();
      ctx.roundRect(-width / 2, -height / 2, width, height, Math.min(10, height / 3));
      ctx.fill();
      ctx.stroke();
      if (label) text(ctx, label, 0, 1, { color: palette.ink, size: 16, align: "center" });
    });
  }

  /** A labelled block, like a value, a word or a step in a flow: pastel box,
   *  hand-written text centred in it. Returns its edges for drawing arrows. */
  function note(ctx, label, x, y, { width = null, height = 40, color = "blue", size = 16 } = {}) {
    ctx.save();
    ctx.font = `400 ${size}px ${SANS}`;
    const w = width || Math.max(56, ctx.measureText(String(label)).width + 32);
    ctx.restore();
    box(ctx, x, y, w, height, { color });
    text(ctx, label, x + w / 2, y + height / 2 + 1, { size, align: "center" });
    return { x, y, width: w, height, left: x, right: x + w, top: y, bottom: y + height, cx: x + w / 2, cy: y + height / 2 };
  }

  /** A small numbered circle, like step markers in a notebook. */
  function badge(ctx, number, x, y, { color = "marigold", radius = 11 } = {}) {
    withStyle(ctx, { fillStyle: palette[color] || color }, () => {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    });
    text(ctx, String(number), x, y + 1, { size: radius * 1.15, align: "center", color: "#ffffff", bold: true });
  }

  /** Dot-grid paper behind a drawing, if a card wants it on its own canvas. */
  function paper(ctx, width, height, step = 20) {
    withStyle(ctx, { fillStyle: palette.paper, strokeStyle: palette.grid, lineWidth: 1 }, () => {
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = palette.grid;
      for (let x = step / 2; x < width; x += step) for (let y = step / 2; y < height; y += step) {
        ctx.beginPath();
        ctx.arc(x, y, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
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
    const stageSize = stageSizes.get(ctx.canvas);
    const width = stageSize?.width || ctx.canvas.clientWidth;
    const height = stageSize?.height || ctx.canvas.clientHeight;
    const region = area || { x: 30, y: 10, w: (width || 430) - 50, h: (height || 260) - 40 };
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
    palette, stage, legend, animate, text, arrow, traverse, valueChange, force, dashed, ground, box, note, badge, paper, ball, plane, car, axes, plot, math,
    ease, lerp, clamp, toRadians, reportHeight: reportHeightSoon,
  });
  window.Saras = api;
})();
