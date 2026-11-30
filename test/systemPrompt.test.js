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

test("Hindi is the default teaching language and Tamil remains configurable", () => {
  const hindi = buildSystemPrompt();
  const tamil = buildSystemPrompt({ languageCode: "ta-IN" });
  assert.equal(hindi, buildSystemPrompt({ languageCode: "hi-IN" }));
  assert.match(hindi, /the default language is Hindi/);
  assert.match(hindi, /write Hindi words in Devanagari/);
  assert.match(tamil, /the default language is Tamil/);
  assert.match(tamil, /Write Tamil words in Tamil script/);
});

test("allowThreeD adds progressive scene instructions", () => {
  const prompt = buildSystemPrompt({ allowThreeD: true });
  assert.ok(prompt.includes("[SCENE]"));
  assert.ok(prompt.includes("reuse the ids from history"));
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

test("physical explanations pair the subject and its motion with formulas by default", () => {
  for (const allowThreeD of [false, true]) {
    const prompt = buildSystemPrompt({ allowThreeD });
    assert.match(prompt, /automatically show the actual subject/);
    assert.match(prompt, /If the board only has equations for that subject, add the missing visual/);
    assert.match(prompt, /place \[CUE\] after that step/);
    assert.match(prompt, /animate the hull settling until the arrows balance/);
  }
});

test("the integral example in the prompt opens with speech, before its board", () => {
  const prompt = buildSystemPrompt();
  const start = prompt.indexOf('"इस इंटीग्रल');
  assert.ok(start > 0, "example found");
  const example = prompt.slice(start + 1, prompt.indexOf("[POINT:none]", start) + "[POINT:none]".length);
  const { speakable, events } = parseReply(example, { final: true });
  assert.equal(events[0].type, "board");
  const firstSentence = speakable.slice(0, events[0].offset).trim();
  assert.ok(firstSentence.length > 10, `speech before the board: "${firstSentence}"`);
});
