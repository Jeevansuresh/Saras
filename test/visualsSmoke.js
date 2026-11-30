// Electron smoke test for diagram cards: the animated plane demo (2D helpers +
// speech cues) and a three.js 3D card, inside the real board window.
//
// Run with: npx electron test/visualsSmoke.js [output-folder]

const { app, BrowserWindow } = require("electron");
const path = require("path");
const fs = require("fs");
const { registerCardSchemePrivileges, registerCardProtocol, createBoardController } = require("../src/visuals/boardWindow");
const { parseReply } = require("../src/visuals/replyParser");
const { planeDemoReply } = require("../src/visuals/demoReply");

const outputFolder = path.resolve(process.argv.slice(2).find((arg) => !arg.startsWith("-") && !arg.endsWith(".js")) || ".");
registerCardSchemePrivileges();

const cubeCard = `<div id="status">loading</div>
<script type="module">
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
const width = document.body.clientWidth, height = 300;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(width, height);
renderer.setClearColor(0xffffff);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
camera.position.set(3, 2.4, 3.4);
new OrbitControls(camera, renderer.domElement);
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const light = new THREE.DirectionalLight(0xffffff, 1.2); light.position.set(3, 5, 2); scene.add(light);
const cube = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.4, 1.4), new THREE.MeshStandardMaterial({ color: 0x2563eb }));
scene.add(cube);
scene.add(new THREE.LineSegments(new THREE.EdgesGeometry(cube.geometry), new THREE.LineBasicMaterial({ color: 0x0f172a })));
renderer.setAnimationLoop(() => { cube.rotation.y += 0.01; renderer.render(scene, camera); });
document.getElementById("status").textContent = "a = 1.4, V = a³";
document.title = "3d-ok";
</script>`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, ms, fallback) => Promise.race([promise.catch(() => fallback), wait(ms).then(() => fallback)]);
let failures = 0;
function check(condition, message) {
  console.log(`${condition ? "PASS" : "FAIL"} ${message}`);
  if (!condition) failures += 1;
}

app.whenReady().then(async () => {
  setTimeout(() => { console.log("FAIL timed out"); app.exit(1); }, 90000);
  let allowThreeD = true;
  registerCardProtocol({ isThreeDAllowed: () => allowThreeD });
  const board = createBoardController({
    settingsFilePath: path.join(app.getPath("temp"), "saras-visuals-smoke.json"),
    preloadPath: path.join(__dirname, "..", "src", "preload.js"),
  });

  // 1. The plane demo, with its cues spoken one by one.
  const events = parseReply(planeDemoReply, { final: true }).events;
  for (const event of events) {
    if (event.type === "board") board.reset(event.title);
    else if (event.type === "visual") board.addVisual(event.html, event.title);
    else if (event.type === "step") board.addStep(event.kind, event.content);
  }
  const boardWindow = BrowserWindow.getAllWindows()[0];
  const frames = () => boardWindow.webContents.mainFrame.frames.filter((frame) => frame.url.startsWith("saras-card://card/"));
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline && !(board.isVisible() && frames().length === 1)) await wait(400);
  await wait(1500);
  const planeFrame = frames()[0];
  check(Boolean(planeFrame), "plane card loaded");
  const hasHelpers = planeFrame && await withTimeout(planeFrame.executeJavaScript("typeof Saras === 'object' && Boolean(document.querySelector('canvas'))"), 3000, false);
  check(hasHelpers, "Saras drawing helpers available and a canvas was drawn");

  boardWindow.webContents.capturePage().then((image) => fs.writeFileSync(path.join(outputFolder, "plane-phase0.png"), image.toPNG()));
  for (let cue = 0; cue < 2; cue += 1) {
    board.cue("");
    await wait(3600);
  }
  const cueIndex = planeFrame && await withTimeout(planeFrame.executeJavaScript("Saras.cueIndex"), 3000, -2);
  check(cueIndex === 1, `card received both speech cues (cueIndex ${cueIndex})`);
  const frameHeight = await boardWindow.webContents.executeJavaScript("document.querySelector('.card iframe').getBoundingClientRect().height");
  check(frameHeight >= 240 && frameHeight <= 320, `card resized itself to its content (${Math.round(frameHeight)}px)`);
  await boardWindow.webContents.executeJavaScript("document.querySelector('.card').scrollIntoView()");
  await wait(400);
  fs.writeFileSync(path.join(outputFolder, "plane-phase2.png"), (await boardWindow.webContents.capturePage()).toPNG());

  const [originalWidth, originalHeight] = boardWindow.getSize();
  boardWindow.setSize(340, originalHeight);
  board.reset("Narrow board");
  board.addVisual(`<script>
    const stage = Saras.stage({ height: 220 });
    stage.ctx.fillRect(420, 10, 10, 10);
    Saras.legend(stage, [{ label: "Chain pulls", color: "#166534" }, { label: "Rear sprocket spins" }]);
    const scale = devicePixelRatio;
    document.title = stage.ctx.getImageData(425 * scale, 15 * scale, 1, 1).data[3] === 255 ? "edge-visible" : "edge-clipped";
  </script>`, "Full drawing");
  let narrowFits = false;
  for (let attempt = 0; attempt < 20 && !narrowFits; attempt += 1) {
    await wait(200);
    const frame = frames()[0];
    if (frame) narrowFits = await withTimeout(frame.executeJavaScript(`(() => {
      const canvas = document.querySelector("canvas");
      if (!canvas || document.title !== "edge-visible") return false;
      const bounds = canvas.getBoundingClientRect();
      const entries = [...document.querySelectorAll("ul li")].map((item) => item.getBoundingClientRect());
      return bounds.right <= innerWidth && Math.abs(bounds.width / bounds.height - 2) < 0.02
        && entries.length === 2 && entries.every((entry) => entry.top >= bounds.bottom && entry.right <= innerWidth);
    })()`), 1000, false);
  }
  check(narrowFits, "narrow board keeps the right edge visible and preserves the aspect ratio with both legend labels outside the drawing");
  boardWindow.setSize(originalWidth, originalHeight);

  board.addVisual("<svg viewBox='0 0 40 40'><circle cx='20' cy='20' r='12'/></svg>", "Magnified detail");
  await wait(400);
  const visibleTitle = () => boardWindow.webContents.executeJavaScript(
    "document.querySelector('.card:not([hidden]) figcaption')?.textContent"
  );
  check(await visibleTitle() === "Magnified detail", "the newly narrated diagram replaces the previous view");
  await boardWindow.webContents.executeJavaScript("document.querySelector('.visual-navigation button').click()");
  check(await visibleTitle() === "Full drawing", "Previous view restores the overview");
  await boardWindow.webContents.executeJavaScript("document.querySelector('.visual-navigation button:last-child').click()");
  check(await visibleTitle() === "Magnified detail", "Next view restores the close-up");

  board.reset("Graph traversal");
  board.addVisual(`<script>
    const stage = Saras.stage({ width: 440, height: 220 });
    const { ctx } = stage;
    const path = [[32, 75], [132, 75], [132, 175]];
    const samples = [];
    const labels = [];
    const fillText = ctx.fillText.bind(ctx);
    ctx.fillText = (value, ...args) => { labels.push(value); fillText(value, ...args); };
    Saras.animate(({ p }) => {
      stage.clear();
      Saras.arrow(ctx, 32, 75, 132, 75);
      Saras.arrow(ctx, 132, 75, 132, 175);
      if (p < 0.5) samples[0] = Saras.traverse(ctx, path, p, { mode: "flow" });
      else samples[1] = Saras.traverse(ctx, path, p, { mode: "flow" });
      Saras.valueChange(ctx, "ex", 0, 2, 230, 175, p);
      if (p === 1 && samples[0]?.[0] > 32 && samples[0][0] < 132
        && samples[1]?.[0] === 132 && samples[1][1] === 175
        && labels[0] === "ex: 0" && labels.at(-1) === "ex: 0 \u2192 2") document.title = "flow-tested";
    }, { duration: 900, stage });
  </script>`, "Flow over two edges");
  let flowPassed = false;
  for (let attempt = 0; attempt < 25 && !flowPassed; attempt += 1) {
    await wait(200);
    const frame = frames()[0];
    if (frame) flowPassed = await withTimeout(frame.executeJavaScript('document.title === "flow-tested"'), 1000, false);
  }
  check(flowPassed, "flow moves around the bend and highlights the changed value only on arrival");

  // 2. A three.js card with orbit controls.
  board.reset("Volume of a cube");
  board.addVisual(cubeCard, "Drag to rotate");
  let threeOk = false;
  for (let attempt = 0; attempt < 40 && !threeOk; attempt += 1) {
    await wait(500);
    const titles = await Promise.all(frames().map((frame) => withTimeout(frame.executeJavaScript("document.title"), 1500, "")));
    threeOk = titles.includes("3d-ok");
  }
  check(threeOk, "three.js + OrbitControls imported and rendered in the sandboxed card");
  await wait(800);
  fs.writeFileSync(path.join(outputFolder, "cube-3d.png"), (await boardWindow.webContents.capturePage()).toPNG());

  // 3. With 3D turned off (useVisual3D false), the protocol refuses three.js.
  allowThreeD = false;
  board.reset("3D off");
  board.addVisual(cubeCard, "Should not render");
  await wait(6000);
  const titlesWhenOff = await Promise.all(frames().map((frame) => withTimeout(frame.executeJavaScript("document.title"), 1500, "")));
  check(frames().length === 1 && !titlesWhenOff.includes("3d-ok"), "three.js is refused when 3D is off");

  console.log(failures ? `${failures} check(s) failed` : "All checks passed");
  board.shutdown();
  app.exit(failures ? 1 : 0);
});
