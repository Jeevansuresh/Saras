// Scene commands: bounded, declarative data for the built-in 3D engine
// (cardlib/scene-engine.js). Claude never supplies code or external resources;
// everything here is validated and clamped before it reaches the board.

const shapes = new Set([
  "box", "sphere", "cylinder", "cone", "torus", "capsule", "tube", "extrude",
  "lathe", "blades", "gear", "coil", "board", "chip", "port", "pins", "flame", "smoke",
]);
const eases = new Set(["linear", "in", "out", "inout"]);
const loops = new Set(["none", "repeat", "pingpong"]);
const materials = new Set([
  "plastic", "metal", "darkmetal", "aluminium", "brass", "copper", "gold", "rubber",
  "glass", "ceramic", "pcb", "chip", "organic", "paint",
]);
const sides = new Set(["top", "bottom", "left", "right", "front", "back"]);
const axes = new Set(["x", "y", "z"]);
const portKinds = new Set(["usb", "usb3", "usbc", "hdmi", "microhdmi", "ethernet", "audio", "sd", "header"]);
const tagColors = new Set(["yellow", "green", "blue", "pink", "purple", "orange", "grey"]);

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const vector = (value) => Array.isArray(value) && value.length === 3 && value.every((n) => finite(n) && Math.abs(n) <= 1000);
const isId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const number = (value, low, high, fallback) => (finite(value) ? clamp(value, low, high) : fallback);

/** [[r, y], ...] profiles for lathe shapes; [[x, y], ...] outlines for extrudes. */
function points2D(value, min = 2, max = 96) {
  if (!Array.isArray(value) || value.length < min || value.length > max) return null;
  if (!value.every((p) => Array.isArray(p) && p.length >= 2 && finite(p[0]) && finite(p[1]) && Math.abs(p[0]) <= 1000 && Math.abs(p[1]) <= 1000)) return null;
  return value.map((p) => [p[0], p[1]]);
}

function points3D(value, min = 2, max = 96) {
  if (!Array.isArray(value) || value.length < min || value.length > max || !value.every(vector)) return null;
  return value.map((p) => [...p]);
}

function validateSceneCommand(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  switch (c.op) {
    case "begin": return { op: "begin", title: String(c.title || "3D explanation").slice(0, 100) };
    case "clear": return { op: "clear" };
    case "camera":
      return vector(c.position) ? { op: "camera", position: c.position, target: vector(c.target) ? c.target : [0, 0, 0] } : null;
    case "explode": return finite(c.amount) ? { op: "explode", amount: clamp(c.amount, 0, 3) } : null;
    case "highlight": case "focus": case "remove":
      return isId(c.id) ? { op: c.op, id: c.id } : null;
    case "animate": {
      // Moves, rotates (degrees) and/or scales a part or every part in a group
      // over `duration` seconds, once or looping.
      const hasMove = vector(c.move), hasRotate = vector(c.rotate), hasScale = finite(c.scale);
      if (!isId(c.target) || !(hasMove || hasRotate || hasScale)) return null;
      const a = {
        op: "animate",
        target: c.target,
        duration: number(c.duration, 0.2, 20, 3),
        delay: number(c.delay, 0, 20, 0),
        ease: eases.has(c.ease) ? c.ease : "inout",
        loop: loops.has(c.loop) ? c.loop : "none",
        follow: c.follow === true,
      };
      if (hasMove) a.move = c.move.map((n) => clamp(n, -200, 200));
      if (hasRotate) a.rotate = c.rotate.map((n) => clamp(n, -3600, 3600));
      if (hasScale) a.scale = clamp(c.scale, 0.05, 10);
      if (vector(c.pivot)) a.pivot = c.pivot;
      return a;
    }
    case "part": break;
    default: return null;
  }
  if (!isId(c.id) || !shapes.has(c.shape)) return null;

  const r = {
    op: "part",
    id: c.id,
    shape: c.shape,
    position: vector(c.position) ? c.position : [0, 0, 0],
    size: vector(c.size) ? c.size.map((n) => Math.max(0.01, Math.abs(n))) : [1, 1, 1],
    rotation: vector(c.rotation) ? c.rotation : [0, 0, 0],
    color: typeof c.color === "string" && /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : null,
    material: materials.has(c.material) ? c.material : null,
    label: String(c.label || "").slice(0, 60),
    tag: tagColors.has(c.tag) ? c.tag : null,
    axis: axes.has(c.axis) ? c.axis : null,
    opacity: number(c.opacity, 0.1, 1, 1),
    spin: number(c.spin, -6, 6, 0),
    metalness: finite(c.metalness) ? clamp(c.metalness, 0, 1) : null,
    count: finite(c.count) ? Math.floor(clamp(c.count, 1, 120)) : null,
  };

  // Shape parameters (only the ones a shape uses matter; all are clamped).
  if (finite(c.round)) r.round = clamp(c.round, 0, 5);
  if (finite(c.sweep)) r.sweep = clamp(c.sweep, 10, 360);
  if (finite(c.thickness)) r.thickness = clamp(c.thickness, 0.005, 50);
  if (finite(c.radius)) r.radius = clamp(c.radius, 0.005, 500);
  if (finite(c.inner)) r.inner = clamp(c.inner, 0, 500);
  if (finite(c.outer)) r.outer = clamp(c.outer, 0.01, 500);
  if (finite(c.chord)) r.chord = clamp(c.chord, 0.01, 100);
  if (finite(c.twist)) r.twist = clamp(c.twist, -120, 120);
  if (finite(c.pitch)) r.pitch = clamp(c.pitch, -89, 89);
  if (finite(c.turns)) r.turns = clamp(c.turns, 0.5, 80);
  if (finite(c.depth)) r.depth = clamp(c.depth, 0.005, 500);
  if (finite(c.taper)) r.taper = clamp(c.taper, 0, 5);
  if (finite(c.rows)) r.rows = Math.floor(clamp(c.rows, 1, 4));
  if (c.hub === true) r.hub = true;
  if (c.closed === true) r.closed = true;
  if (c.holes === true || c.holes === false) r.holes = c.holes;
  if (portKinds.has(c.kind)) r.kind = c.kind;
  if (isId(c.group)) r.group = c.group;
  if (sides.has(c.facing)) r.facing = c.facing;
  const profile = points2D(c.profile, 2, 96);
  if (profile) r.profile = profile;
  const outline = points2D(c.outline, 3, 96);
  if (outline) r.outline = outline;
  const path = points3D(c.points, 2, 96);
  if (path) r.points = path;
  if (c.shape === "tube" && path && c.closed !== true && Array.isArray(c.endpointLabels)
    && c.endpointLabels.length === 2 && c.endpointLabels.every((label) => typeof label === "string" && label.trim())) {
    r.endpointLabels = c.endpointLabels.map((label) => label.trim().slice(0, 72));
  }

  // Placement relative to another part, so Claude needn't compute coordinates.
  if (c.attach && typeof c.attach === "object" && isId(c.attach.to) && sides.has(c.attach.side)) {
    const at = Array.isArray(c.attach.at) && c.attach.at.length === 2 && c.attach.at.every(finite)
      ? c.attach.at.map((n) => clamp(n, -1.5, 1.5)) : [0, 0];
    r.attach = { to: c.attach.to, side: c.attach.side, at, gap: number(c.attach.gap, -50, 50, 0) };
  }
  // Copies in a row, like fins, pins of a different kind, or a row of chips.
  if (c.repeat && typeof c.repeat === "object" && vector(c.repeat.step)) {
    r.repeat = { count: Math.floor(number(c.repeat.count, 1, 64, 1)), step: c.repeat.step };
  }
  return r;
}

module.exports = { validateSceneCommand };
