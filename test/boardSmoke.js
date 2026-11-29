// Electron smoke test for the board window: renders the demo reply's steps and
// card, checks KaTeX rendered, checks the card sandbox blocks network and
// parent access, and saves a PNG of the board.
//
// Run with: npx electron test/boardSmoke.js [output.png]

const { app, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const {
  registerCardSchemePrivileges,
  registerCardProtocol,
  createBoardController,
} = require("../src/visuals/boardWindow");
const { parseReply } = require("../src/visuals/replyParser");
const { boardDemoReply } = require("../src/visuals/demoReply");

const outputPath = path.resolve(process.argv.find((arg) => arg.endsWith(".png")) || "board-smoke.png");
registerCardSchemePrivileges();

const probeCard = `<div id="out">probe</div>
<script>
  const results = {};
  try { results.parent = String(window.parent.document.title); } catch (error) { results.parent = "blocked"; }
  fetch("https://example.com").then(() => { results.fetch = "allowed"; }, () => { results.fetch = "blocked"; })
    .finally(() => { document.getElementById("out").textContent = JSON.stringify(results); document.title = JSON.stringify(results); });
</script>`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, ms, fallback) => Promise.race([promise.catch(() => fallback), wait(ms).then(() => fallback)]);
let failures = 0;
function check(condition, message) {
  console.log(`${condition ? "PASS" : "FAIL"} ${message}`);
  if (!condition) failures += 1;
}

app.whenReady().then(async () => {
  setTimeout(() => { console.log("FAIL smoke test timed out"); app.exit(1); }, 60000);
  registerCardProtocol();
  const board = createBoardController({
    settingsFilePath: path.join(app.getPath("temp"), "saras-board-smoke.json"),
    preloadPath: path.join(__dirname, "..", "src", "preload.js"),
  });
  let closeRequested = false;
  ipcMain.on("board-close", () => { closeRequested = true; });

  const { events } = parseReply(boardDemoReply, { final: true });
  for (const event of events) {
    if (event.type === "board") board.reset(event.title);
    else if (event.type === "step") board.addStep(event.kind, event.content);
    else if (event.type === "visual") board.addVisual(event.html, event.title);
    await wait(150);
  }
  board.addStep("math", "\\frac{1}{"); // invalid LaTeX must not break the board
  board.addVisual(probeCard, "Sandbox probe");

  const { BrowserWindow } = require("electron");
  const boardWindow = BrowserWindow.getAllWindows()[0];
  // Wait (up to 30 s) until the board and both cards have loaded and the probe has reported.
  const cardFrames = () => boardWindow.webContents.mainFrame.frames.filter((frame) => frame.url.startsWith("saras-card://card/"));
  const deadline = Date.now() + 30000;
  let probe = null;
  while (Date.now() < deadline) {
    await wait(500);
    if (!board.isVisible() || cardFrames().length < 2) continue;
    const titles = await Promise.all(cardFrames().map((frame) => withTimeout(frame.executeJavaScript("document.title"), 2000, "")));
    probe = titles.map((title) => { try { return JSON.parse(title); } catch { return null; } }).find(Boolean);
    if (probe) break;
  }
  check(board.isVisible(), "board window is visible");

  const summary = await boardWindow.webContents.executeJavaScript(`({
    title: document.getElementById("title").textContent,
    steps: document.querySelectorAll(".step").length,
    katex: document.querySelectorAll(".step .katex").length,
    errors: document.querySelectorAll(".step.error").length,
    current: document.querySelectorAll(".step.current").length,
    cards: [...document.querySelectorAll(".card iframe")].map((frame) => frame.getAttribute("sandbox")),
  })`);
  console.log(summary);
  check(summary.title.includes("∫"), "board title set (rendered as maths)");
  check(summary.steps === 6 && summary.katex === 5, "5 KaTeX steps + 1 fallback step rendered");
  check(summary.errors === 1, "invalid LaTeX shown as source, not crash");
  check(summary.current === 1, "exactly one current step");
  check(summary.cards.length === 2 && summary.cards.every((value) => value === "allow-scripts"), "cards framed with sandbox=allow-scripts");

  console.log("probe:", probe, "frames:", boardWindow.webContents.mainFrame.frames.map((frame) => frame.url));
  check(cardFrames().length === 2, "cards served from saras-card:");
  check(probe?.parent === "blocked", "card cannot read the board page");
  check(probe?.fetch === "blocked", "card cannot reach the network");

  const plotDrawn = await Promise.all(cardFrames().map((frame) => withTimeout(
    frame.executeJavaScript("Boolean(document.getElementById('plot')) && Boolean(document.querySelector('.katex'))"), 2000, false)));
  check(plotDrawn.some(Boolean), "demo card ran its script and used bundled KaTeX");

  boardWindow.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  await wait(300);
  check(closeRequested, "Esc in the board asks to close it");

  fs.writeFileSync(outputPath, (await boardWindow.webContents.capturePage()).toPNG());
  await boardWindow.webContents.executeJavaScript("document.getElementById('scroll').scrollTop = 0");
  await wait(600);
  fs.writeFileSync(outputPath.replace(/\.png$/, "-top.png"), (await boardWindow.webContents.capturePage()).toPNG());
  console.log(`Saved ${outputPath}`);
  console.log(failures ? `${failures} check(s) failed` : "All checks passed");
  board.shutdown();
  app.exit(failures ? 1 : 0);
});
