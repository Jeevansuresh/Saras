// scene-engine.js — the built-in 3D engine for Saras's board.
//
// Claude streams small JSON commands ([SCENE] blocks); this fixed engine turns
// them into an illustrated model, one part at a time, while Saras talks.
// The look is a clean technical illustration: rounded parts with ink
// outlines, soft studio light, a white floor with a soft shadow, and
// hand-written sticky-note labels with leader lines.
//
// Runs inside the sandboxed saras-card: frame. No network, no generated code.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const HEIGHT = 400;
const LABEL_FONT = 'Bahnschrift, "Segoe UI Variable Text", "Segoe UI", "Nirmala UI", sans-serif';
const DEFAULT_VIEW = new THREE.Vector3(0.95, 0.85, 1.3).normalize();
const deg = (d) => (d * Math.PI) / 180;
const easeOutBack = (t) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

// ---------- page ----------

document.body.style.cssText += ";padding:0;margin:0;background:#f3efe6;overflow:hidden";
const stage = document.createElement("div");
stage.style.cssText = `position:relative;width:100%;height:${HEIGHT}px;overflow:hidden;background:#f3efe6`;
document.body.append(stage);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.domElement.style.cssText = "display:block;position:absolute;inset:0;width:100%;height:100%";
stage.append(renderer.domElement);

// Labels are HTML over the canvas: crisp text, real fonts, leader lines in SVG.
const svgNS = "http://www.w3.org/2000/svg";
const leaderLayer = document.createElementNS(svgNS, "svg");
leaderLayer.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible";
stage.append(leaderLayer);
const labelLayer = document.createElement("div");
labelLayer.style.cssText = "position:absolute;inset:0;pointer-events:none";
stage.append(labelLayer);

const style = document.createElement("style");
style.textContent = `
  /* Saras labels: a white notebook callout, the words marked with a highlighter
     stroke in the part's colour; the leader line ends in a dot of that colour. */
  .tag { position:absolute; left:0; top:0; padding:4px 10px 5px; border:1px solid #1f2430; border-radius:8px;
    background:#ffffff; font:500 14px/1.25 ${LABEL_FONT}; color:#1f2430; white-space:nowrap;
    box-shadow:0 2px 6px rgba(31,36,48,.12); max-width:calc(100% - 16px); overflow:hidden; text-overflow:ellipsis; }
  .tag span { background:linear-gradient(transparent 58%, var(--mark) 58%, var(--mark) 92%, transparent 92%); padding:0 2px; }
  .tag.hot { background:#1f2430; color:#ffffff; }
  .tag.hot span { background:none; }
  .tag.hidden { visibility:hidden; }
  .footer { display:flex; align-items:center; justify-content:space-between; height:28px; padding:0 8px 0 12px;
    background:#fffdf9; border-top:1px solid #ebe5d8; font:12px/1.3 Bahnschrift, "Segoe UI", sans-serif; color:#8a8f99; }
  .reset { padding:2px 8px; border:0; border-radius:6px; background:transparent; color:#3a3a3a; font:inherit; cursor:pointer; }
  .reset:hover { background:#f0f0f0; }
`;
document.head.append(style);
const footer = document.createElement("div");
footer.className = "footer";
const hint = document.createElement("span");
hint.textContent = "Drag to turn · scroll to zoom · click a part";
const resetButton = document.createElement("button");
resetButton.className = "reset";
resetButton.textContent = "Reset view";
const replayButton = document.createElement("button");
replayButton.className = "reset";
replayButton.textContent = "Replay";
replayButton.hidden = true;
const footerButtons = document.createElement("span");
footerButtons.append(replayButton, resetButton);
footer.append(hint, footerButtons);
document.body.append(footer);

const tagPalette = {
  yellow: ["#ffe2a8", "#f09a1a"], green: ["#cdeedb", "#2f9e6a"], blue: ["#d3e1fb", "#3d6fd9"],
  pink: ["#fbd6dd", "#d9536b"], purple: ["#e2d9fb", "#7a5fd6"], orange: ["#fddcc0", "#ef8a2b"], grey: ["#e6e4df", "#8a8f99"],
};
const tagOrder = ["yellow", "blue", "green", "pink", "purple", "orange"];

// ---------- scene ----------

const scene = new THREE.Scene();
scene.background = new THREE.Color("#f3efe6");
const pmrem = new THREE.PMREMGenerator(renderer);
const room = new RoomEnvironment();
scene.environment = pmrem.fromScene(room, 0.04).texture;
room.dispose();
pmrem.dispose();

const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 5000);
camera.position.copy(DEFAULT_VIEW).multiplyScalar(14);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;

scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b8b8, 1.1));
const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.radius = 6;
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.02;
scene.add(keyLight, keyLight.target);
const fillLight = new THREE.DirectionalLight(0xffffff, 0.6);
scene.add(fillLight);

// White floor meeting a light grey wall, with a soft contact shadow.
const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xfffdf9 }));
floor.rotation.x = -Math.PI / 2;
const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.16 }));
shadowCatcher.rotation.x = -Math.PI / 2;
shadowCatcher.receiveShadow = true;
scene.add(floor, shadowCatcher);

const model = new THREE.Group();
scene.add(model);

// ---------- materials ----------

const materialPresets = {
  plastic: { color: "#d6d6d6", roughness: 0.55, metalness: 0 },
  metal: { color: "#b8bdc4", roughness: 0.34, metalness: 0.85 },
  darkmetal: { color: "#53585f", roughness: 0.42, metalness: 0.8 },
  aluminium: { color: "#cdd1d6", roughness: 0.3, metalness: 0.9 },
  brass: { color: "#c9a24a", roughness: 0.32, metalness: 0.9 },
  copper: { color: "#c27a4e", roughness: 0.32, metalness: 0.9 },
  gold: { color: "#d8b24a", roughness: 0.28, metalness: 1 },
  rubber: { color: "#2a2a2a", roughness: 0.9, metalness: 0 },
  glass: { color: "#cfe6f7", roughness: 0.06, metalness: 0, transparent: true, opacity: 0.32 },
  ceramic: { color: "#f1eee7", roughness: 0.42, metalness: 0 },
  pcb: { color: "#2e9a55", roughness: 0.62, metalness: 0 },
  chip: { color: "#1d2024", roughness: 0.45, metalness: 0.1 },
  organic: { color: "#c9545e", roughness: 0.5, metalness: 0, clearcoat: 0.35 },
  paint: { color: "#4f7fd6", roughness: 0.38, metalness: 0.1, clearcoat: 0.4 },
};

function makeMaterial(c, override = {}) {
  const preset = materialPresets[override.material || c.material] || materialPresets.plastic;
  const options = {
    color: new THREE.Color(override.color || c.color || preset.color),
    roughness: override.roughness ?? preset.roughness,
    metalness: override.metalness ?? (c.metalness ?? preset.metalness),
    side: override.side ?? THREE.FrontSide,
  };
  const opacity = Math.min(c.opacity ?? 1, preset.opacity ?? 1);
  if (opacity < 1 || preset.transparent) Object.assign(options, { transparent: true, opacity, depthWrite: opacity > 0.6 });
  if (preset.clearcoat) return new THREE.MeshPhysicalMaterial({ ...options, clearcoat: preset.clearcoat, clearcoatRoughness: 0.4 });
  return new THREE.MeshStandardMaterial(options);
}

const inkMaterial = new THREE.LineBasicMaterial({ color: 0x232323, transparent: true, opacity: 0.55 });

// ---------- geometry helpers ----------

/** Orients geometry built around +y to the requested axis. */
function orient(geometry, axis) {
  if (axis === "x") geometry.rotateZ(-Math.PI / 2);
  else if (axis === "z") geometry.rotateX(Math.PI / 2);
  return geometry;
}

/** Angle (around the build axis) that faces the default camera, for cutaways. */
function facingAngle(axis) {
  const m = new THREE.Matrix4();
  if (axis === "x") m.makeRotationZ(-Math.PI / 2);
  else if (axis === "z") m.makeRotationX(Math.PI / 2);
  const xImage = new THREE.Vector3(1, 0, 0).applyMatrix4(m);
  const zImage = new THREE.Vector3(0, 0, 1).applyMatrix4(m);
  return Math.atan2(DEFAULT_VIEW.dot(xImage), DEFAULT_VIEW.dot(zImage));
}

function roundedBox(x, y, z, radius) {
  const r = Math.max(0.001, Math.min(radius, x / 2 - 0.001, y / 2 - 0.001, z / 2 - 0.001));
  return new RoundedBoxGeometry(x, y, z, 3, r);
}

/** Smooth helix or path tube. */
function tubeAlong(points, radius, closed = false) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed);
  return new THREE.TubeGeometry(curve, Math.max(24, points.length * 12), radius, 14, closed);
}

/** A revolved profile, optionally with a wall and a cut-away wedge facing the camera. */
function lathe(c) {
  let profile = (c.profile || [[0.5, -0.5], [0.5, 0.5]]).map(([r, y]) => new THREE.Vector2(Math.max(0, r), y));
  const sweep = deg(c.sweep ?? 360);
  const isPartial = sweep < Math.PI * 2 - 0.001;
  // A wall thickness turns the profile into a closed outline, so cut edges look solid.
  if (c.thickness && profile.length >= 2) {
    const inner = profile.map((p) => new THREE.Vector2(Math.max(0, p.x - c.thickness), p.y)).reverse();
    profile = [...profile, ...inner, profile[0].clone()];
  }
  const segments = 72;
  const phiStart = isPartial ? facingAngle(c.axis || "y") - Math.PI - sweep / 2 : 0;
  const body = new THREE.LatheGeometry(profile, segments, phiStart, sweep);
  const pieces = [body];
  if (isPartial && c.thickness) {
    // Cap both cut faces with the wall's cross-section.
    const shape = new THREE.Shape(profile.map((p) => new THREE.Vector2(p.x, p.y)));
    for (const [phi, flip] of [[phiStart, true], [phiStart + sweep, false]]) {
      const cap = new THREE.ShapeGeometry(shape);
      if (flip) cap.scale(1, 1, -1);
      cap.rotateY(phi - Math.PI / 2);
      pieces.push(cap.toNonIndexed());
    }
    pieces[0] = body.toNonIndexed();
  }
  const geometry = pieces.length > 1 ? mergeGeometries(pieces.map(stripToPositionNormalUv)) : body;
  geometry.computeVertexNormals();
  return orient(geometry, c.axis || "y");
}

function stripToPositionNormalUv(g) {
  const out = g.index ? g.toNonIndexed() : g;
  for (const name of Object.keys(out.attributes)) if (!["position", "normal", "uv"].includes(name)) out.deleteAttribute(name);
  if (!out.attributes.uv) out.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((out.attributes.position.count) * 2), 2));
  if (!out.attributes.normal) out.computeVertexNormals();
  return out;
}

/** A ring of twisted blades (fans, compressor and turbine stages, propellers). */
function blades(c) {
  const inner = c.inner ?? 0.4;
  const outer = Math.max(inner + 0.05, c.outer ?? 1.5);
  const span = outer - inner;
  const chord = c.chord ?? span * 0.35;
  const thickness = c.thickness ?? chord * 0.08;
  const twist = deg(c.twist ?? 25);
  const pitch = deg(c.pitch ?? 30);
  const count = Math.max(2, c.count || 12);
  const parts = [];
  for (let i = 0; i < count; i += 1) {
    const blade = new THREE.BoxGeometry(chord, span, thickness, 2, 8, 1);
    const position = blade.attributes.position;
    for (let v = 0; v < position.count; v += 1) {
      const y = position.getY(v);
      const t = (y + span / 2) / span;
      // Twist along the span and taper the tip a little.
      const angle = pitch + twist * (t - 0.5);
      const taper = 1 - 0.25 * t;
      const x = position.getX(v) * taper;
      const z = position.getZ(v);
      position.setXYZ(v, x * Math.cos(angle) - z * Math.sin(angle), y + inner + span / 2, x * Math.sin(angle) + z * Math.cos(angle));
    }
    // Blades fan out around the y axis (the ring's axis is y here).
    blade.rotateX(Math.PI / 2);
    blade.rotateY((i / count) * Math.PI * 2);
    parts.push(stripToPositionNormalUv(blade));
  }
  if (c.hub) parts.push(stripToPositionNormalUv(new THREE.CylinderGeometry(inner, inner, chord * 1.1, 40)));
  const geometry = mergeGeometries(parts);
  geometry.computeVertexNormals();
  return orient(geometry, c.axis || "y");
}

/** A spur gear with real teeth, extruded along its axis. */
function gear(c) {
  const radius = c.radius ?? c.size[0] / 2;
  const width = c.thickness ?? c.size[1];
  const teeth = Math.max(6, c.count || 18);
  const depth = Math.min(radius * 0.3, c.depth ?? radius * 0.14);
  const root = radius - depth;
  const shape = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i += 1) {
    const a = i * step;
    const points = [
      [root, a], [root, a + step * 0.12], [radius, a + step * 0.3], [radius, a + step * 0.55], [root, a + step * 0.73],
    ];
    points.forEach(([r, angle], j) => {
      const x = Math.cos(angle) * r;
      const y = Math.sin(angle) * r;
      if (i === 0 && j === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
  }
  shape.closePath();
  const holeRadius = c.inner ?? radius * 0.18;
  if (holeRadius > 0) {
    const hole = new THREE.Path();
    hole.absarc(0, 0, holeRadius, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: true, bevelSize: width * 0.06, bevelThickness: width * 0.06, bevelSegments: 2, curveSegments: 4 });
  geometry.translate(0, 0, -width / 2);
  geometry.rotateX(-Math.PI / 2); // extruded along z -> along y
  return orient(geometry, c.axis || "y");
}

function coil(c) {
  const radius = c.radius ?? c.size[0] / 2;
  const length = c.size[1];
  const turns = c.turns ?? 8;
  const wire = c.thickness ?? radius * 0.12;
  const points = [];
  const steps = Math.ceil(turns * 24);
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const a = t * turns * Math.PI * 2;
    points.push([Math.cos(a) * radius, -length / 2 + t * length, Math.sin(a) * radius]);
  }
  return orient(tubeAlong(points, wire), c.axis || "y");
}

function extrude(c) {
  const [x, y, z] = c.size;
  const outline = c.outline || c.profile || [[-x / 2, -y / 2], [x / 2, -y / 2], [x / 2, y / 2], [-x / 2, y / 2]];
  const shape = new THREE.Shape(outline.map(([px, py]) => new THREE.Vector2(px, py)));
  const depth = c.depth ?? z;
  const bevel = Math.min(depth * 0.2, 0.06);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 16 });
  geometry.translate(0, 0, -depth / 2);
  return geometry;
}

// ---------- part builders ----------

/** Adds a mesh plus its ink outline to a group. */
function addMesh(group, geometry, material, { position = [0, 0, 0], outline = true, rotation = null } = {}) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.fromArray(position);
  if (rotation) mesh.rotation.set(...rotation);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  if (outline && !material.transparent) {
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 32), inkMaterial);
    edges.raycast = () => {};
    mesh.add(edges);
  }
  return mesh;
}

const darkMaterial = () => new THREE.MeshStandardMaterial({ color: 0x17191c, roughness: 0.7 });
const goldMaterial = () => makeMaterial({}, { material: "gold" });
const metalMaterial = () => makeMaterial({}, { material: "metal" });

// ---------- effects ----------

/** A soft round puff, shared by all smoke particles. */
const puffTexture = (() => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.5, "rgba(255,255,255,0.55)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
})();
const smokeParticles = [];

/** Axis direction (unit vector) a flame or smoke trail points along. */
function axisVector(axis, flip = false) {
  const v = axis === "x" ? new THREE.Vector3(1, 0, 0) : axis === "z" ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  return flip ? v.negate() : v;
}

/** Flame: layered glowing cones pointing down its axis (exhaust), flickering. */
function buildFlame(group, c) {
  const [x, y] = c.size;
  const layers = [
    { color: c.color || "#ff5a1f", radius: x / 2, length: y, opacity: 0.7 },
    { color: "#ff9a1f", radius: x * 0.34, length: y * 0.74, opacity: 0.85 },
    { color: "#ffd84a", radius: x * 0.18, length: y * 0.45, opacity: 0.95 },
  ];
  for (const layer of layers) {
    const geometry = new THREE.ConeGeometry(layer.radius, layer.length, 28, 1, true);
    geometry.rotateX(Math.PI); // point down
    geometry.translate(0, -layer.length / 2, 0);
    orient(geometry, c.axis);
    const material = new THREE.MeshBasicMaterial({
      // Normal blending: additive glow washes out to white on the light stage.
      color: layer.color, transparent: true, opacity: layer.opacity, toneMapped: false,
      depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.isEffect = true;
    group.add(mesh);
  }
}

function emitSmoke(holder, now) {
  const c = holder.userData.command;
  if (now - (holder.userData.lastPuffAt || 0) < 45) return;
  holder.userData.lastPuffAt = now;
  if (smokeParticles.length > 160) {
    const oldest = smokeParticles.shift();
    scene.remove(oldest.sprite);
    oldest.sprite.material.dispose();
  }
  const origin = new THREE.Vector3();
  holder.getWorldPosition(origin);
  const size = Math.max(0.2, c.size[0]);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: puffTexture, color: c.color || "#d9d6d0", transparent: true, opacity: 0.75, depthWrite: false,
  }));
  sprite.position.copy(origin).add(new THREE.Vector3((Math.random() - 0.5) * size * 0.4, 0, (Math.random() - 0.5) * size * 0.4));
  sprite.scale.setScalar(size * 0.6);
  scene.add(sprite);
  const drift = axisVector(c.axis, true).multiplyScalar(size * 0.9)
    .add(new THREE.Vector3((Math.random() - 0.5) * size, (Math.random() - 0.2) * size * 0.3, (Math.random() - 0.5) * size));
  smokeParticles.push({ sprite, born: now, life: 2600, drift, size });
}

function updateSmoke(now, dt) {
  for (let i = smokeParticles.length - 1; i >= 0; i -= 1) {
    const particle = smokeParticles[i];
    const age = (now - particle.born) / particle.life;
    if (age >= 1) {
      scene.remove(particle.sprite);
      particle.sprite.material.dispose();
      smokeParticles.splice(i, 1);
      continue;
    }
    particle.sprite.position.addScaledVector(particle.drift, dt * (1 - age * 0.7));
    particle.sprite.scale.setScalar(particle.size * (0.6 + age * 2.4));
    particle.sprite.material.opacity = 0.75 * (1 - age);
  }
}

function clearSmoke() {
  for (const particle of smokeParticles) { scene.remove(particle.sprite); particle.sprite.material.dispose(); }
  smokeParticles.length = 0;
}

/** Direction vector and rotation for a part that "faces" a side. */
const facingRotation = { front: 0, right: Math.PI / 2, back: Math.PI, left: -Math.PI / 2 };

function buildPart(c) {
  const group = new THREE.Group();
  const [x, y, z] = c.size;
  const material = makeMaterial(c);
  switch (c.shape) {
    case "box":
      addMesh(group, roundedBox(x, y, z, c.round ?? Math.min(x, y, z) * 0.12), material);
      break;
    case "sphere": {
      const mesh = addMesh(group, new THREE.SphereGeometry(0.5, 48, 32), material, { outline: false });
      mesh.scale.set(x, y, z);
      break;
    }
    case "cylinder": {
      const top = (x / 2) * (c.taper ?? 1);
      addMesh(group, orient(new THREE.CylinderGeometry(top, x / 2, y, 48), c.axis), material);
      break;
    }
    case "cone":
      addMesh(group, orient(new THREE.CylinderGeometry(0, x / 2, y, 48), c.axis), material);
      break;
    case "torus":
      addMesh(group, orient(new THREE.TorusGeometry(x / 2, Math.min(y, x / 3), 18, 64).rotateX(Math.PI / 2), c.axis), material, { outline: false });
      break;
    case "capsule":
      addMesh(group, orient(new THREE.CapsuleGeometry(x / 2, Math.max(0.01, y - x), 8, 24), c.axis), material, { outline: false });
      break;
    case "tube": {
      const points = c.points || [[0, -y / 2, 0], [0, y / 2, 0]];
      addMesh(group, tubeAlong(points, c.radius ?? Math.min(x, z) / 2, c.closed), material, { outline: false });
      break;
    }
    case "extrude":
      addMesh(group, extrude(c), material);
      break;
    case "lathe":
      addMesh(group, lathe(c), makeMaterial(c, { side: (c.sweep ?? 360) < 360 || !c.thickness ? THREE.DoubleSide : THREE.FrontSide }));
      break;
    case "blades":
      addMesh(group, blades(c), makeMaterial(c, { material: c.material || "metal", side: THREE.DoubleSide }), { outline: false });
      break;
    case "gear":
      addMesh(group, gear(c), makeMaterial(c, { material: c.material || "metal" }));
      break;
    case "coil":
      addMesh(group, coil(c), makeMaterial(c, { material: c.material || "copper" }), { outline: false });
      break;
    case "board": {
      // A circuit board: rounded slab, gold mounting holes and faint traces.
      const corner = c.round ?? Math.min(x, z) * 0.05;
      const outline = new THREE.Shape();
      outline.moveTo(-x / 2 + corner, -z / 2);
      outline.lineTo(x / 2 - corner, -z / 2); outline.quadraticCurveTo(x / 2, -z / 2, x / 2, -z / 2 + corner);
      outline.lineTo(x / 2, z / 2 - corner); outline.quadraticCurveTo(x / 2, z / 2, x / 2 - corner, z / 2);
      outline.lineTo(-x / 2 + corner, z / 2); outline.quadraticCurveTo(-x / 2, z / 2, -x / 2, z / 2 - corner);
      outline.lineTo(-x / 2, -z / 2 + corner); outline.quadraticCurveTo(-x / 2, -z / 2, -x / 2 + corner, -z / 2);
      const slab = new THREE.ExtrudeGeometry(outline, { depth: y, bevelEnabled: false, curveSegments: 6 });
      slab.rotateX(Math.PI / 2);
      slab.translate(0, y / 2, 0);
      addMesh(group, slab, makeMaterial(c, { material: c.material || "pcb" }));
      if (c.holes !== false) {
        const inset = Math.min(x, z) * 0.07;
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          const ring = new THREE.Mesh(new THREE.TorusGeometry(inset * 0.42, inset * 0.13, 10, 28).rotateX(Math.PI / 2), goldMaterial());
          ring.position.set(sx * (x / 2 - inset), y / 2 + 0.002, sz * (z / 2 - inset));
          group.add(ring);
        }
      }
      const trace = new THREE.MeshStandardMaterial({ color: new THREE.Color(c.color || "#2e9a55").offsetHSL(0, 0, 0.07), roughness: 0.7 });
      for (let i = 0; i < 6; i += 1) {
        const line = new THREE.Mesh(new THREE.BoxGeometry(x * (0.25 + (i % 3) * 0.15), 0.004, Math.min(x, z) * 0.006), trace);
        line.position.set(((i % 2) - 0.5) * x * 0.25, y / 2 + 0.003, (i / 5 - 0.5) * z * 0.6);
        group.add(line);
      }
      break;
    }
    case "chip": {
      addMesh(group, roundedBox(x, y, z, Math.min(x, z) * 0.06), makeMaterial(c, { material: c.material || "chip" }));
      const dot = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(x, z) * 0.06, Math.min(x, z) * 0.06, 0.004, 16), new THREE.MeshStandardMaterial({ color: 0x3a3e44 }));
      dot.position.set(-x * 0.32, y / 2 + 0.002, -z * 0.32);
      group.add(dot);
      if (c.count && c.count > 1) {
        // Leads along two sides.
        const leads = Math.min(16, Math.round(c.count / 2));
        for (let i = 0; i < leads; i += 1) for (const side of [-1, 1]) {
          const lead = new THREE.Mesh(new THREE.BoxGeometry(x / (leads * 2.2), y * 0.25, z * 0.12), metalMaterial());
          lead.position.set((i - (leads - 1) / 2) * (x / leads), -y * 0.3, side * (z / 2 + z * 0.05));
          group.add(lead);
        }
      }
      break;
    }
    case "port": {
      // Connectors: a metal or plastic shell with a dark opening on its front (+z) face.
      const kind = c.kind || "usb";
      const shell = makeMaterial(c, { material: c.material || (kind === "audio" ? "rubber" : "metal") });
      addMesh(group, roundedBox(x, y, z, Math.min(x, y, z) * 0.08), shell);
      const opening = darkMaterial();
      if (kind === "usb" || kind === "usb3") {
        const stacked = y > x * 0.9;
        const slots = stacked ? [y * 0.24, -y * 0.24] : [0];
        for (const sy of slots) {
          addMesh(group, roundedBox(x * 0.74, y * (stacked ? 0.3 : 0.55), 0.02, 0.01), opening, { position: [0, sy, z / 2 + 0.006], outline: false });
          const tongue = new THREE.Mesh(new THREE.BoxGeometry(x * 0.6, y * (stacked ? 0.09 : 0.16), 0.03),
            new THREE.MeshStandardMaterial({ color: kind === "usb3" ? 0x2f6fe0 : 0xf2f2f2, roughness: 0.5 }));
          tongue.position.set(0, sy + y * 0.03, z / 2 + 0.012);
          group.add(tongue);
        }
      } else if (kind === "ethernet") {
        addMesh(group, roundedBox(x * 0.7, y * 0.5, 0.02, 0.01), opening, { position: [0, -y * 0.08, z / 2 + 0.006], outline: false });
        const clip = new THREE.Mesh(new THREE.BoxGeometry(x * 0.3, y * 0.12, 0.03), opening);
        clip.position.set(0, -y * 0.36, z / 2 + 0.008);
        group.add(clip);
      } else if (kind === "audio") {
        const hole = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(x, y) * 0.22, Math.min(x, y) * 0.22, 0.02, 24).rotateX(Math.PI / 2), opening);
        hole.position.set(0, 0, z / 2 + 0.006);
        group.add(hole);
      } else {
        addMesh(group, roundedBox(x * 0.72, y * 0.45, 0.02, Math.min(x, y) * 0.1), opening, { position: [0, 0, z / 2 + 0.006], outline: false });
      }
      group.rotation.y = facingRotation[c.facing] ?? 0;
      break;
    }
    case "pins": {
      // A pin header: black plastic strip with gold pins in one or two rows.
      const rows = c.rows ?? 2;
      const perRow = Math.max(1, c.count || 20); // count = pins per row
      const pitch = x / perRow;
      const baseHeight = Math.min(y * 0.3, pitch * 0.9);
      addMesh(group, roundedBox(x, baseHeight, pitch * rows, pitch * 0.12), makeMaterial(c, { material: "chip", color: "#1b1b1b" }), { position: [0, baseHeight / 2, 0] });
      const pinWidth = Math.min(pitch * 0.3, 0.09);
      const pinGeometry = new THREE.BoxGeometry(pinWidth, y, pinWidth);
      const pinMaterial = makeMaterial(c, { material: c.material || "gold", color: c.color || "#e6c15a", roughness: 0.35, metalness: 0.7 });
      const pins = new THREE.InstancedMesh(pinGeometry, pinMaterial, perRow * rows);
      const matrix = new THREE.Matrix4();
      let index = 0;
      for (let row = 0; row < rows; row += 1) for (let i = 0; i < perRow; i += 1) {
        matrix.makeTranslation((i - (perRow - 1) / 2) * pitch, y / 2, (row - (rows - 1) / 2) * pitch);
        pins.setMatrixAt(index++, matrix);
      }
      pins.castShadow = true;
      group.add(pins);
      break;
    }
    case "flame":
      buildFlame(group, c);
      break;
    case "smoke":
      // An emitter: invisible itself, it leaves puffs behind as it moves.
      break;
    default:
      addMesh(group, roundedBox(x, y, z, 0.05), material);
  }

  // Copies in a row.
  if (c.repeat && c.repeat.count > 1) {
    const original = [...group.children];
    for (let i = 1; i < c.repeat.count; i += 1) {
      for (const child of original) {
        const copy = child.clone();
        copy.position.add(new THREE.Vector3(...c.repeat.step).multiplyScalar(i));
        group.add(copy);
      }
    }
  }

  const inner = new THREE.Group();
  inner.add(group);
  inner.rotation.set(...c.rotation.map(deg));
  const holder = new THREE.Group();
  holder.add(inner);
  holder.userData = {
    command: c, basePosition: new THREE.Vector3(), appearedAt: performance.now(),
    isEffect: c.shape === "flame" || c.shape === "smoke",
    explodeOffset: new THREE.Vector3(),
    // Animation state, applied on top of the part's place: a move, a rotation
    // (degrees) and a scale, both about `pivot` (world point).
    motion: { move: new THREE.Vector3(), rotate: new THREE.Vector3(), scale: 1, pivot: null },
  };
  return holder;
}

// ---------- placement ----------

const parts = new Map();
let explodeAmount = 0;
let explodeShown = 0;
const modelCenter = new THREE.Vector3();

/** Box of the meshes only (labels and outlines don't count), measured at full
 *  size even while a part is still popping in. */
function meshBox(object) {
  const savedScale = object.scale.clone();
  object.scale.setScalar(1);
  object.updateMatrixWorld(true);
  const box = meshBoxAsIs(object);
  object.scale.copy(savedScale);
  object.updateMatrixWorld(true);
  return box;
}

function meshBoxAsIs(object) {
  const box = new THREE.Box3();
  object.traverse((node) => {
    if (node.isMesh || node.isInstancedMesh) {
      if (node.isInstancedMesh) {
        node.computeBoundingBox();
        box.union(node.boundingBox.clone().applyMatrix4(node.matrixWorld));
      } else box.expandByObject(node);
    }
  });
  return box;
}

function resolvePosition(holder) {
  const c = holder.userData.command;
  const base = new THREE.Vector3(...c.position);
  const target = c.attach && parts.get(c.attach.to);
  if (target) {
    // Sit this part against a face of another part, so nothing floats.
    const savedTarget = target.position.clone();
    target.position.copy(target.userData.basePosition);
    const targetBox = meshBox(target);
    target.position.copy(savedTarget);
    holder.position.set(0, 0, 0);
    const ownBox = meshBox(holder);
    const own = { min: ownBox.min, max: ownBox.max, center: ownBox.getCenter(new THREE.Vector3()) };
    const t = { min: targetBox.min, max: targetBox.max, center: targetBox.getCenter(new THREE.Vector3()), half: targetBox.getSize(new THREE.Vector3()).multiplyScalar(0.5) };
    const [u, v] = c.attach.at;
    const gap = c.attach.gap;
    const p = new THREE.Vector3();
    switch (c.attach.side) {
      case "top": p.set(t.center.x + u * t.half.x - own.center.x, t.max.y - own.min.y + gap, t.center.z + v * t.half.z - own.center.z); break;
      case "bottom": p.set(t.center.x + u * t.half.x - own.center.x, t.min.y - own.max.y - gap, t.center.z + v * t.half.z - own.center.z); break;
      case "right": p.set(t.max.x - own.min.x + gap, t.center.y + v * t.half.y - own.center.y, t.center.z + u * t.half.z - own.center.z); break;
      case "left": p.set(t.min.x - own.max.x - gap, t.center.y + v * t.half.y - own.center.y, t.center.z + u * t.half.z - own.center.z); break;
      case "front": p.set(t.center.x + u * t.half.x - own.center.x, t.center.y + v * t.half.y - own.center.y, t.max.z - own.min.z + gap); break;
      case "back": p.set(t.center.x + u * t.half.x - own.center.x, t.center.y + v * t.half.y - own.center.y, t.min.z - own.max.z - gap); break;
    }
    base.add(p);
  }
  holder.userData.basePosition.copy(base);
}

function placeAll() {
  const box = new THREE.Box3();
  for (const holder of parts.values()) {
    holder.position.copy(holder.userData.basePosition);
    if (!holder.userData.isEffect) box.union(meshBox(holder));
  }
  if (!box.isEmpty()) box.getCenter(modelCenter);
  for (const holder of parts.values()) {
    holder.position.copy(holder.userData.basePosition);
    holder.userData.explodeOffset.set(0, 0, 0);
    if (explodeShown > 0.001) {
      const center = meshBox(holder).getCenter(new THREE.Vector3());
      const direction = center.sub(modelCenter);
      if (direction.lengthSq() < 1e-6) direction.set(0, 1, 0);
      holder.userData.explodeOffset.copy(direction.multiplyScalar(explodeShown));
    }
    applyOffsets(holder);
  }
}

function applyOffsets(holder) {
  const { basePosition, explodeOffset, motion, appearedAt } = holder.userData;
  const position = basePosition.clone().add(explodeOffset);
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(deg(motion.rotate.x), deg(motion.rotate.y), deg(motion.rotate.z)));
  if (motion.pivot) position.sub(motion.pivot).multiplyScalar(motion.scale).applyQuaternion(quaternion).add(motion.pivot);
  position.add(motion.move);
  holder.position.copy(position);
  holder.quaternion.copy(quaternion);
  if (!appearedAt) holder.scale.setScalar(motion.scale);
}

// ---------- motion ----------
// Any part or group can move, rotate (about its centre or a pivot) and scale,
// once or in a loop: launches, pistons, hinges, pendulums, heartbeats, orbits.

const motions = [];        // running animations
const playedMotions = [];  // every animate command this scene, for Replay
const motionEase = {
  linear: (t) => t,
  in: (t) => t * t * t,
  out: (t) => 1 - Math.pow(1 - t, 3),
  inout: easeInOut,
};

function holdersFor(target) {
  const direct = parts.get(target);
  if (direct) return [direct];
  return [...parts.values()].filter((holder) => holder.userData.command.group === target);
}

function startMotion(c, now = performance.now()) {
  const holders = holdersFor(c.target);
  if (!holders.length) return;
  autoFit = true;
  // Rotation and scale happen about the given pivot, or the group's centre.
  let pivot = c.pivot ? new THREE.Vector3(...c.pivot) : null;
  if (!pivot && (c.rotate || c.scale)) {
    const box = new THREE.Box3();
    for (const holder of holders) if (!holder.userData.isEffect) box.union(meshBox(holder));
    pivot = box.isEmpty() ? holders[0].position.clone() : box.getCenter(new THREE.Vector3());
    pivot.sub(holders[0].userData.motion.move); // pivot in the unmoved frame
  }
  for (const holder of holders) if (pivot) holder.userData.motion.pivot = pivot.clone();
  motions.push({
    holders,
    from: holders.map((h) => ({ move: h.userData.motion.move.clone(), rotate: h.userData.motion.rotate.clone(), scale: h.userData.motion.scale })),
    move: new THREE.Vector3(...(c.move || [0, 0, 0])),
    rotate: new THREE.Vector3(...(c.rotate || [0, 0, 0])),
    scale: c.scale ?? 1,
    start: now + c.delay * 1000,
    duration: c.duration * 1000,
    ease: motionEase[c.ease] || easeInOut,
    loop: c.loop || "none",
    follow: c.follow,
  });
  replayButton.hidden = false;
}

function replayMotions() {
  if (focusedWireId) setHot(null);
  motions.length = 0;
  clearSmoke();
  for (const holder of parts.values()) {
    const motion = holder.userData.motion;
    motion.move.set(0, 0, 0); motion.rotate.set(0, 0, 0); motion.scale = 1; motion.pivot = null;
    applyOffsets(holder);
  }
  autoFit = true;
  fit();
  const now = performance.now() + 600; // let the camera settle first
  for (const c of playedMotions) startMotion(c, now);
}

function updateMotions(now) {
  let active = false;
  let moved = false;
  const followed = new Set();
  for (let i = motions.length - 1; i >= 0; i -= 1) {
    const m = motions[i];
    if (now < m.start) { active = true; continue; }
    const raw = (now - m.start) / m.duration;
    let phase;
    if (m.loop === "repeat") phase = raw % 1;
    else if (m.loop === "pingpong") { const cycle = raw % 2; phase = cycle <= 1 ? cycle : 2 - cycle; }
    else phase = Math.min(1, raw);
    const k = m.ease(phase);
    m.holders.forEach((holder, index) => {
      const from = m.from[index];
      const motion = holder.userData.motion;
      motion.move.copy(from.move).addScaledVector(m.move, k);
      motion.rotate.copy(from.rotate).addScaledVector(m.rotate, k);
      motion.scale = from.scale * (1 + (m.scale - 1) * k);
      applyOffsets(holder);
    });
    moved = true;
    if (m.follow) {
      for (const holder of m.holders) {
        if (!holder.userData.isEffect && holder.parent === model) followed.add(holder);
      }
    }
    if (m.loop === "none" && raw >= 1) motions.splice(i, 1);
    active = true;
  }
  return { active, moved, followed };
}

// ---------- camera ----------

const viewDirection = DEFAULT_VIEW.clone();
let autoFit = true;
let cameraTween = null;
let motionSubjects = null;
let motionZoom = 1;
let motionCameraDistance = null;
let adjustingMotionView = false;

function fitTarget(holders = parts.values(), useCurrentScale = false, direction = viewDirection) {
  const box = new THREE.Box3();
  for (const holder of holders) {
    if (holder.userData.isEffect || holder.parent !== model) continue;
    holder.updateMatrixWorld(true);
    box.union(useCurrentScale ? meshBoxAsIs(holder) : meshBox(holder));
  }
  if (box.isEmpty()) return null;
  const center = box.getCenter(new THREE.Vector3());
  const basis = new THREE.Matrix4().lookAt(direction, new THREE.Vector3(), camera.up);
  const right = new THREE.Vector3().setFromMatrixColumn(basis, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(basis, 1);
  const halfHeight = Math.tan(deg(camera.fov) / 2) * 0.8;
  const halfWidth = halfHeight * camera.aspect;
  const corner = new THREE.Vector3();
  let distance = 0.05;
  for (let i = 0; i < 8; i += 1) {
    corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
    const depth = corner.dot(direction);
    distance = Math.max(distance, depth + Math.abs(corner.dot(right)) / halfWidth,
      depth + Math.abs(corner.dot(up)) / halfHeight);
  }
  return { center, distance, box };
}

function glideCamera(to, lookAt, duration = 700) {
  const fromDistance = camera.position.distanceTo(controls.target);
  const toDistance = to.distanceTo(lookAt);
  controls.minDistance = Math.min(controls.minDistance, fromDistance, toDistance);
  controls.maxDistance = Math.max(controls.maxDistance, fromDistance, toDistance);
  setCameraRange(Math.max(fromDistance, toDistance));
  cameraTween = {
    fromPosition: camera.position.clone(), toPosition: to,
    fromTarget: controls.target.clone(), toTarget: lookAt,
    start: performance.now(), duration, toDistance,
  };
}

function setOrbitBounds(fittedDistance, minimumZoom = 0.55) {
  controls.minDistance = fittedDistance * minimumZoom;
  controls.maxDistance = fittedDistance * 4;
}

function setCameraRange(distance) {
  camera.near = Math.max(0.01, distance / 100);
  camera.far = Math.max(1, distance * 20);
  camera.updateProjectionMatrix();
}

function frameMotion(dt) {
  const offset = camera.position.clone().sub(controls.target);
  const previousDistance = offset.length();
  const direction = previousDistance > 0 ? offset.normalize() : viewDirection;
  const target = fitTarget(motionSubjects || parts.values(), true, direction);
  if (!target) return;
  cameraTween = null;
  if (adjustingMotionView && motionCameraDistance) {
    motionZoom = THREE.MathUtils.clamp(motionZoom * previousDistance / motionCameraDistance, 0.95, 4);
  }
  // Keep tracking while applying the user's zoom relative to the moving model.
  const desired = target.distance * motionZoom;
  const distance = adjustingMotionView ? desired
    : Math.max(desired, THREE.MathUtils.damp(previousDistance, desired, 5, dt));
  setOrbitBounds(target.distance, 0.95);
  controls.target.copy(target.center);
  camera.position.copy(target.center).addScaledVector(direction, distance);
  setCameraRange(Math.max(distance, target.distance));
  motionCameraDistance = distance;
}

function fit(immediate = false) {
  motionSubjects = null;
  motionZoom = 1;
  motionCameraDistance = null;
  adjustingMotionView = false;
  const target = fitTarget();
  if (!target) return;
  const position = target.center.clone().add(viewDirection.clone().multiplyScalar(target.distance));
  if (immediate) {
    setCameraRange(target.distance);
    camera.position.copy(position);
    controls.target.copy(target.center);
    setOrbitBounds(target.distance);
  } else glideCamera(position, target.center);
  updateStage(target.box);
}

/** Floor, shadow and light follow the model's size. */
function updateStage(box) {
  const size = box.getSize(new THREE.Vector3());
  const span = Math.max(size.x, size.y, size.z, 1);
  const center = box.getCenter(new THREE.Vector3());
  const floorY = box.min.y - span * 0.002;
  floor.position.set(center.x, floorY - span * 0.001, center.z);
  floor.scale.set(span * 60, span * 60, 1);
  shadowCatcher.position.set(center.x, floorY, center.z);
  shadowCatcher.scale.set(span * 6, span * 6, 1);
  keyLight.position.set(center.x + span * 0.6, center.y + span * 2.2, center.z + span * 1.1);
  keyLight.target.position.copy(center);
  const shadowCamera = keyLight.shadow.camera;
  shadowCamera.left = shadowCamera.bottom = -span * 1.4;
  shadowCamera.right = shadowCamera.top = span * 1.4;
  shadowCamera.near = span * 0.1;
  shadowCamera.far = span * 6;
  shadowCamera.updateProjectionMatrix();
  fillLight.position.set(center.x - span, center.y + span * 0.6, center.z - span * 0.4);
}

function resetView() {
  if (focusedWireId) setHot(null);
  needsRender = 3;
  viewDirection.copy(DEFAULT_VIEW);
  autoFit = true;
  fit();
}
resetButton.addEventListener("click", resetView);
replayButton.addEventListener("click", () => { replayMotions(); needsRender = 3; });

// ---------- labels ----------

const labels = new Map(); // id -> { element, line, dot, color }
let hotId = null;
let focusedWireId = null;
let nextTagColor = 0;

function setLabel(holder, endpoint = null) {
  const c = holder.userData.command;
  const key = endpoint === null ? c.id : `${c.id}:${endpoint}`;
  const label = endpoint === null ? c.label : c.endpointLabels?.[endpoint];
  const existing = labels.get(key);
  if (!label) {
    if (existing) removeLabel(key);
    return;
  }
  const colorName = c.tag || existing?.colorName || tagOrder[nextTagColor++ % tagOrder.length];
  const [fill, edge] = tagPalette[colorName];
  const entry = existing || {
    element: Object.assign(document.createElement("div"), { className: "tag" }),
    line: document.createElementNS(svgNS, "line"),
    dot: document.createElementNS(svgNS, "circle"),
  };
  entry.colorName = colorName;
  entry.partId = c.id;
  entry.endpoint = endpoint;
  const text = document.createElement("span");
  text.textContent = label;
  entry.element.replaceChildren(text);
  entry.element.style.setProperty("--mark", fill);
  entry.element.style.setProperty("--edge", edge);
  entry.line.setAttribute("stroke", "#2a2a2a");
  entry.line.setAttribute("stroke-width", "1.5");
  entry.dot.setAttribute("r", "4.5");
  entry.dot.setAttribute("fill", edge);
  entry.dot.setAttribute("stroke", "#ffffff");
  entry.dot.setAttribute("stroke-width", "2");
  if (!existing) {
    labelLayer.append(entry.element);
    leaderLayer.append(entry.line, entry.dot);
    labels.set(key, entry);
  }
}

function removeLabel(id) {
  const entry = labels.get(id);
  if (!entry) return;
  entry.element.remove();
  entry.line.remove();
  entry.dot.remove();
  labels.delete(id);
}

/** Places each label just outside the model, straight out from its part, so
 *  leader lines are short and don't cross; overlapping labels push apart. */
function layoutLabels() {
  const width = stage.clientWidth;
  const height = HEIGHT;
  const margin = 8;
  const toScreen = (v) => {
    const p = v.clone().project(camera);
    return { x: (p.x * 0.5 + 0.5) * width, y: (-p.y * 0.5 + 0.5) * height, behind: p.z > 1 };
  };

  // The model's footprint on screen.
  const modelBox = new THREE.Box3();
  const focusedWire = parts.get(focusedWireId);
  for (const holder of focusedWire ? [focusedWire] : parts.values()) modelBox.union(meshBox(holder));
  if (modelBox.isEmpty()) return;
  const rect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let i = 0; i < 8; i += 1) {
    const corner = new THREE.Vector3(i & 1 ? modelBox.max.x : modelBox.min.x, i & 2 ? modelBox.max.y : modelBox.min.y, i & 4 ? modelBox.max.z : modelBox.min.z);
    const s = toScreen(corner);
    rect.left = Math.min(rect.left, s.x); rect.right = Math.max(rect.right, s.x);
    rect.top = Math.min(rect.top, s.y); rect.bottom = Math.max(rect.bottom, s.y);
  }
  const items = [];
  for (const [id, entry] of labels) {
    const holder = parts.get(entry.partId);
    if (!holder) continue;
    const isEndpoint = entry.endpoint !== null;
    const visible = isEndpoint ? entry.partId === focusedWireId : !focusedWireId;
    let anchor;
    if (visible && isEndpoint) {
      const path = holder.userData.command.points;
      const point = path[entry.endpoint === 0 ? 0 : path.length - 1];
      anchor = toScreen(holder.children[0].children[0].localToWorld(new THREE.Vector3(...point)));
    } else if (visible) {
      anchor = toScreen(meshBox(holder).getCenter(new THREE.Vector3()));
    }
    if (!anchor || anchor.behind || anchor.x < 0 || anchor.x > width || anchor.y < 0 || anchor.y > height) { entry.element.classList.add("hidden"); entry.line.style.display = entry.dot.style.display = "none"; continue; }
    entry.element.classList.remove("hidden");
    entry.line.style.display = entry.dot.style.display = "";
    const w = entry.element.offsetWidth || 80;
    const h = entry.element.offsetHeight || 28;
    items.push({ id, entry, anchor, w, h });
  }

  const gap = 6;
  const placed = [];
  const overlaps = (a, b) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x
    && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
  // Give the selected part first pick of the available space.
  items.sort((a, b) => Number(b.id === hotId) - Number(a.id === hotId) || a.anchor.y - b.anchor.y);
  for (const it of items) {
    const preferredY = Math.round(Math.max(margin, Math.min(height - margin - it.h, it.anchor.y - it.h / 2)));
    const left = Math.floor(rect.left - it.w - 14);
    const right = Math.ceil(rect.right + 14);
    const sidePositions = it.anchor.x <= (rect.left + rect.right) / 2 ? [left, right] : [right, left];
    const candidates = [];
    for (const x of sidePositions) {
      if (x < margin || x + it.w > width - margin) continue;
      for (let y = margin; y + it.h <= height - margin; y += it.h + gap) candidates.push({ x, y });
      candidates.push({ x, y: preferredY });
    }
    const preferredX = Math.round(Math.max(margin, Math.min(width - margin - it.w, it.anchor.x - it.w / 2)));
    for (const y of [Math.floor(rect.top - it.h - 14), Math.ceil(rect.bottom + 14)]) {
      if (y < margin || y + it.h > height - margin) continue;
      for (let x = margin; x + it.w <= width - margin; x += it.w + gap) candidates.push({ x, y });
      candidates.push({ x: preferredX, y });
    }
    candidates.sort((a, b) => Math.hypot(a.x + it.w / 2 - it.anchor.x, a.y - preferredY)
      - Math.hypot(b.x + it.w / 2 - it.anchor.x, b.y - preferredY));
    const slot = candidates.find(({ x, y }) => !placed.some((other) => overlaps({ ...it, x, y }, other)));
    if (!slot) {
      it.entry.element.classList.add("hidden");
      it.entry.line.style.display = it.entry.dot.style.display = "none";
      continue;
    }
    Object.assign(it, slot);
    placed.push(it);
    const { element, line, dot } = it.entry;
    element.style.transform = `translate(${Math.round(it.x)}px, ${Math.round(it.y)}px)`;
    element.classList.toggle("hot", it.id === hotId);
    // Leader from the nearest point of the label's edge to the part.
    const ex = Math.max(it.x + 6, Math.min(it.x + it.w - 6, it.anchor.x));
    const ey = Math.max(it.y, Math.min(it.y + it.h, it.anchor.y));
    line.setAttribute("x1", ex); line.setAttribute("y1", ey);
    line.setAttribute("x2", it.anchor.x); line.setAttribute("y2", it.anchor.y);
    dot.setAttribute("cx", it.anchor.x); dot.setAttribute("cy", it.anchor.y);
  }
}

// ---------- highlight ----------

const wireColors = new WeakMap();

function setHot(id, wireCloseUp = false) {
  hotId = id;
  focusedWireId = wireCloseUp ? id : null;
  for (const [partId, holder] of parts) {
    holder.traverse((node) => {
      if ((node.isMesh || node.isInstancedMesh) && node.material?.emissive) {
        node.material.emissive.set(partId === id ? 0x3a3000 : 0x000000);
        if (holder.userData.command.shape === "tube") {
          const material = node.material;
          if (!wireColors.has(material)) wireColors.set(material, material.color.clone());
          material.color.copy(wireColors.get(material));
          if (focusedWireId && partId !== focusedWireId) material.color.multiplyScalar(0.3);
        }
      }
    });
  }
}

function focusOn(id) {
  const holder = parts.get(id);
  if (!holder) return;
  const wireCloseUp = Boolean(holder.userData.command.endpointLabels);
  setHot(id, wireCloseUp);
  if (wireCloseUp) {
    const direction = camera.position.clone().sub(controls.target).normalize();
    const target = fitTarget([holder], true, direction);
    if (!target) return;
    autoFit = false;
    const distance = target.distance * 1.2;
    setCameraRange(distance);
    glideCamera(target.center.clone().addScaledVector(direction, distance), target.center);
    return;
  }
  const box = meshBox(holder);
  const center = box.getCenter(new THREE.Vector3());
  const whole = fitTarget();
  if (!whole) return;
  // Move closer, but keep the whole model readable.
  const distance = Math.max(whole.distance * 0.6, box.getBoundingSphere(new THREE.Sphere()).radius * 4);
  const lookAt = whole.center.clone().lerp(center, 0.6);
  autoFit = false;
  glideCamera(lookAt.clone().add(viewDirection.clone().multiplyScalar(distance)), lookAt, 800);
}

// ---------- commands ----------

let needsRender = 3;
function apply(c) {
  if (!c || typeof c.op !== "string") return;
  switch (c.op) {
    case "begin":
    case "clear":
      for (const holder of parts.values()) { model.remove(holder); disposeObject(holder); }
      for (const id of [...labels.keys()]) removeLabel(id);
      parts.clear();
      cameraTween = null;
      motionSubjects = null;
      motionZoom = 1;
      motionCameraDistance = null;
      adjustingMotionView = false;
      motions.length = 0;
      playedMotions.length = 0;
      replayButton.hidden = true;
      clearSmoke();
      explodeAmount = explodeShown = 0;
      hotId = null;
      focusedWireId = null;
      nextTagColor = 0;
      viewDirection.copy(DEFAULT_VIEW);
      autoFit = true;
      break;
    case "part": {
      if (parts.size >= 150 && !parts.has(c.id)) return;
      const old = parts.get(c.id);
      if (old) { model.remove(old); disposeObject(old); }
      const holder = buildPart(c);
      model.add(holder);
      parts.set(c.id, holder);
      resolvePosition(holder);
      if (old) holder.userData.appearedAt = 0; // replacing: no pop
      setLabel(holder);
      setLabel(holder, 0);
      setLabel(holder, 1);
      if (focusedWireId || hotId === c.id) setHot(hotId, Boolean(parts.get(focusedWireId)?.userData.command.endpointLabels));
      placeAll();
      if (autoFit) fit(parts.size === 1);
      break;
    }
    case "remove": {
      const holder = parts.get(c.id);
      if (holder) {
        model.remove(holder);
        disposeObject(holder);
        parts.delete(c.id);
        removeLabel(c.id);
        removeLabel(`${c.id}:0`);
        removeLabel(`${c.id}:1`);
        if (hotId === c.id) setHot(null);
      }
      placeAll();
      break;
    }
    case "camera": {
      if (focusedWireId) setHot(null);
      const direction = new THREE.Vector3().fromArray(c.position).sub(new THREE.Vector3().fromArray(c.target));
      if (direction.lengthSq() > 1e-6) viewDirection.copy(direction.normalize());
      autoFit = true;
      fit();
      break;
    }
    case "explode":
      explodeAmount = c.amount;
      break;
    case "animate":
      playedMotions.push(c);
      startMotion(c);
      break;
    case "highlight":
      setHot(c.id);
      break;
    case "focus":
      focusOn(c.id);
      break;
  }
  needsRender = 3;
  document.title = `scene-ready:${parts.size}`;
}

function disposeObject(object) {
  object.traverse((node) => {
    node.geometry?.dispose();
    if (node.material && node.material !== inkMaterial) {
      for (const m of Array.isArray(node.material) ? node.material : [node.material]) m.dispose();
    }
  });
}

// ---------- interaction ----------

controls.addEventListener("start", () => {
  if (motions.length) {
    adjustingMotionView = true;
    motionCameraDistance ??= camera.position.distanceTo(controls.target);
  } else autoFit = false;
  cameraTween = null;
});
controls.addEventListener("change", () => { needsRender = 2; });
const raycaster = new THREE.Raycaster();
renderer.domElement.addEventListener("click", (event) => {
  const rect = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1), camera);
  const hit = raycaster.intersectObjects([...parts.values()], true).find((h) => h.object.isMesh || h.object.isInstancedMesh);
  if (!hit) return;
  let node = hit.object;
  while (node && !node.userData.command) node = node.parent;
  if (node) {
    const { id, endpointLabels } = node.userData.command;
    if (endpointLabels) focusOn(id);
    else setHot(id);
    needsRender = 2;
  }
});

function resizeViewport() {
  const width = Math.max(1, stage.clientWidth);
  const pixelRatio = Math.min(window.devicePixelRatio, 2);
  if (renderer.getPixelRatio() !== pixelRatio) renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, HEIGHT, false);
  camera.aspect = width / HEIGHT;
  camera.updateProjectionMatrix();
  if (autoFit && motionSubjects) frameMotion(0);
  else if (autoFit && motions.length === 0) fit();
  needsRender = 2;
}
resizeViewport();
new ResizeObserver(resizeViewport).observe(stage);
window.addEventListener("resize", resizeViewport);
renderer.domElement.addEventListener("webglcontextrestored", resizeViewport);

// ---------- loop ----------

let previous = performance.now();
function tick(now) {
  requestAnimationFrame(tick);
  if (document.hidden) return;
  const dt = Math.min(0.05, (now - previous) / 1000);
  previous = now;
  let animating = false;

  if (cameraTween) {
    const t = Math.min(1, (now - cameraTween.start) / cameraTween.duration);
    const k = easeInOut(t);
    camera.position.lerpVectors(cameraTween.fromPosition, cameraTween.toPosition, k);
    controls.target.lerpVectors(cameraTween.fromTarget, cameraTween.toTarget, k);
    if (t >= 1) {
      setOrbitBounds(cameraTween.toDistance);
      setCameraRange(cameraTween.toDistance);
      cameraTween = null;
    }
    animating = true;
  }
  const exploding = Math.abs(explodeShown - explodeAmount) > 0.001;
  if (exploding) {
    explodeShown += (explodeAmount - explodeShown) * Math.min(1, dt * 6);
    placeAll();
    animating = true;
  }
  const motion = updateMotions(now);
  if (motion.active) animating = true;
  if (smokeParticles.length) { updateSmoke(now, dt); animating = true; }
  for (const holder of parts.values()) {
    const { appearedAt, command } = holder.userData;
    if (command.shape === "flame") {
      const flicker = holder.children[0].children[0];
      flicker.scale.set(0.94 + Math.random() * 0.12, 0.85 + Math.random() * 0.3, 0.94 + Math.random() * 0.12);
      animating = true;
    } else if (command.shape === "smoke") {
      emitSmoke(holder, now);
      animating = true;
    }
    if (appearedAt) {
      // Parts pop in: a quick scale-up with a little overshoot.
      const t = Math.min(1, (now - appearedAt) / 340);
      const s = 0.55 + 0.45 * easeOutBack(t);
      holder.scale.setScalar(s);
      if (t >= 1) { holder.userData.appearedAt = 0; holder.scale.setScalar(holder.userData.motion.scale); }
      animating = true;
    }
    if (command.spin) {
      const inner = holder.children[0];
      const axis = command.axis || "y";
      inner.children[0].rotation[axis] += dt * command.spin;
      animating = true;
    }
  }
  if (autoFit && (motion.moved || exploding)) {
    motionSubjects = motion.followed.size ? motion.followed : null;
    frameMotion(dt);
  }
  controls.update();
  const fromBelow = camera.position.y < floor.position.y + 0.001;
  floor.visible = shadowCatcher.visible = !fromBelow;
  if (needsRender > 0 || animating) {
    renderer.render(scene, camera);
    layoutLabels();
    needsRender -= 1;
  }
}
requestAnimationFrame(tick);

window.addEventListener("message", (event) => {
  if (event.source !== parent || event.data?.type !== "scene-command") return;
  try { apply(event.data.command); } catch (error) { console.error("Scene command failed", error); }
});
parent.postMessage({ type: "scene-ready" }, "*");
