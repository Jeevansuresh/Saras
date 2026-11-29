// Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSystemPrompt } = require("../src/systemPrompt");
const { parseReply } = require("../src/visuals/replyParser");

test("3D is off by default: no three.js instructions", () => {
  const prompt = buildSystemPrompt();
  assert.ok(!/three\.js|from "three"|OrbitControls|setAnimationLoop/.test(prompt));
  assert.ok(prompt.includes("there is no 3d library"));
  assert.equal(buildSystemPrompt({ allowThreeD: false }), prompt);
});

test("allowThreeD adds the three.js card instructions", () => {
  const prompt = buildSystemPrompt({ allowThreeD: true });
  assert.ok(prompt.includes('import * as THREE from "three"'));
  assert.ok(prompt.includes("OrbitControls"));
  assert.ok(prompt.includes("or 3d (three.js)"));
  assert.ok(!prompt.includes("there is no 3d library"));
});

test("no template placeholders or broken escapes leak into either prompt", () => {
  for (const prompt of [buildSystemPrompt(), buildSystemPrompt({ allowThreeD: true })]) {
    assert.ok(!prompt.includes("${"));
    assert.ok(!prompt.includes("undefined"));
    assert.ok(prompt.includes(String.raw`I = \frac{x^3}{3} + x + C`));
  }
});

test("board answers must speak a sentence before any board tag", () => {
  const prompt = buildSystemPrompt();
  assert.match(prompt, /start a board answer with one short spoken sentence[^\n]*BEFORE any \[BOARD\] or \[STEP\] tag/);
  assert.ok(prompt.includes("say that sentence first, then [BOARD:title], then the card"));
});

test("the integral example in the prompt opens with speech, before its board", () => {
  const prompt = buildSystemPrompt();
  const start = prompt.indexOf('"இந்த integral');
  assert.ok(start > 0, "example found");
  const example = prompt.slice(start + 1, prompt.indexOf("[POINT:none]", start) + "[POINT:none]".length);
  const { speakable, events } = parseReply(example, { final: true });
  assert.equal(events[0].type, "board");
  const firstSentence = speakable.slice(0, events[0].offset).trim();
  assert.ok(firstSentence.length > 10, `speech before the board: "${firstSentence}"`);
});
