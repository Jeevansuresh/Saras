//
// End-to-end self-test, loaded by main.js only when SARAS_TEST_QUESTION is set:
//
//   $env:SARAS_TEST_QUESTION = "இந்த integral எப்படி solve பண்றது?"; npm start
//
// 1. Opens a window showing ∫ (x³ − x² + x − 1)/(x − 1) dx (a normal window,
//    so it's in the screenshot like a YouTube video would be).
// 2. Turns on drawing mode, as holding Ctrl + Alt does, and circles the
//    numerator with synthetic mouse input sent to the real overlay.
// 3. Asks the question as if it had been spoken, through the real pipeline:
//    screenshot + marks → Claude → Sarvam voice → board.
// Set SARAS_TEST_OUTPUT_DIR to save the marked screenshot sent to Claude.
//

const { BrowserWindow, screen } = require("electron");
const path = require("path");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runSelfTest({ question, setInkMode, getOverlayWindows, ask }) {
  // SARAS_TEST_SCENE=none asks the question without the integral window or drawing.
  if (process.env.SARAS_TEST_SCENE === "none") {
    console.log(`🧪 Self-test: asking "${question}"`);
    ask(question);
    captureBoardLater();
    return;
  }
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const problemBounds = { x: area.x + 60, y: area.y + 60, width: 760, height: 420 };
  const problemWindow = new BrowserWindow({ ...problemBounds, show: false, autoHideMenuBar: true, title: "Integration practice" });
  await problemWindow.loadFile(path.join(__dirname, "fixtures", "integral.html"));
  problemWindow.showInactive();
  await wait(1500);
  console.log("🧪 Self-test: problem window open");

  // Circle the middle of the problem window, in the overlay's local coordinates.
  const overlay = getOverlayWindows().find(({ displayBounds }) => displayBounds.x === display.bounds.x && displayBounds.y === display.bounds.y);
  if (overlay) {
    setInkMode(true);
    await wait(300);
    const centerX = problemBounds.x - display.bounds.x + problemBounds.width / 2;
    const centerY = problemBounds.y - display.bounds.y + problemBounds.height / 2 + 20;
    const contents = overlay.window.webContents;
    const point = (angle) => ({ x: Math.round(centerX + Math.cos(angle) * 230), y: Math.round(centerY + Math.sin(angle) * 70) });
    const start = point(0);
    contents.sendInputEvent({ type: "mouseDown", x: start.x, y: start.y, button: "left", clickCount: 1 });
    for (let step = 1; step <= 40; step += 1) {
      const next = point((step / 40) * Math.PI * 2.1);
      contents.sendInputEvent({ type: "mouseMove", x: next.x, y: next.y, button: "left", modifiers: ["leftButtonDown"] });
      await wait(12);
    }
    const end = point(Math.PI * 2.1);
    contents.sendInputEvent({ type: "mouseUp", x: end.x, y: end.y, button: "left", clickCount: 1 });
    await wait(300);
    setInkMode(false);
    console.log("🧪 Self-test: circled the problem with the mouse");
  } else {
    console.warn("🧪 Self-test: no overlay on the primary display; skipping the drawing step");
  }

  console.log(`🧪 Self-test: asking "${question}"`);
  ask(question);
  captureBoardLater();
}

/** With SARAS_TEST_OUTPUT_DIR set, saves the board (top, then scrolled to the newest card) 40 s after asking. */
function captureBoardLater() {
  const outputFolder = process.env.SARAS_TEST_OUTPUT_DIR;
  if (!outputFolder) return;
  const fs = require("fs");
  setTimeout(async () => {
    const boardWindow = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.getTitle() === "Saras board");
    if (!boardWindow) {
      console.log("🧪 Self-test: no board window was opened");
      return;
    }
    const contents = boardWindow.webContents;
    await contents.executeJavaScript("document.getElementById('scroll').scrollTop = 0");
    await wait(400);
    fs.writeFileSync(path.join(outputFolder, "board-live-top.png"), (await contents.capturePage()).toPNG());
    await contents.executeJavaScript("document.querySelector('.card:last-child')?.scrollIntoView()");
    await wait(400);
    fs.writeFileSync(path.join(outputFolder, "board-live-card.png"), (await contents.capturePage()).toPNG());
    console.log("🧪 Self-test: saved board screenshots");
  }, 40000);
}

module.exports = { runSelfTest };
