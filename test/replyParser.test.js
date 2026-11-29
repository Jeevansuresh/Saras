// Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseReply, compactReplyForHistory } = require("../src/visuals/replyParser");

const integralReply = `[BOARD:Integral]
[STEP]x^3 - x^2 + x - 1 = x^2(x-1) + 1(x-1)[/STEP]
முதல் ரெண்டு term-ல x squared common எடுக்கலாம்.
[STEP]= (x-1)(x^2+1)[/STEP]
அப்புறம் common factor வெளிய வரும். [POINT:none]`;

test("splits speech from board steps with spoken offsets", () => {
  const { speakable, events, pointTag, isComplete } = parseReply(integralReply, { final: true });
  assert.equal(isComplete, true);
  assert.ok(!speakable.includes("[") && !speakable.includes("x^3"));
  assert.ok(speakable.includes("common எடுக்கலாம்."));
  assert.deepEqual(events.map((event) => event.type), ["board", "step", "step"]);
  assert.equal(events[0].title, "Integral");
  assert.equal(events[1].content, "x^3 - x^2 + x - 1 = x^2(x-1) + 1(x-1)");
  assert.equal(events[1].offset, 1); // after the newline that followed [BOARD]
  // Second step sits right after the first spoken sentence.
  assert.equal(speakable.slice(0, events[2].offset).trim(), "முதல் ரெண்டு term-ல x squared common எடுக்கலாம்.");
  assert.equal(pointTag, "[POINT:none]");
});

test("never exposes a half-streamed tag as speech", () => {
  for (let length = 1; length <= integralReply.length; length += 1) {
    const { speakable, events } = parseReply(integralReply.slice(0, length));
    assert.ok(!/\[(S|ST|STE|STEP|B|BO|P|PO)/.test(speakable), `leaked at ${length}: ${speakable}`);
    assert.ok(!speakable.includes("x^"), `math leaked at ${length}`);
    // Offsets never exceed what has been parsed.
    for (const event of events) assert.ok(event.offset <= speakable.length);
  }
});

test("events are stable as the stream grows", () => {
  const finalEvents = parseReply(integralReply, { final: true }).events;
  for (let length = 1; length <= integralReply.length; length += 1) {
    const partial = parseReply(integralReply.slice(0, length)).events;
    partial.forEach((event, index) => assert.deepEqual(event, finalEvents[index]));
  }
});

test("keeps ordinary brackets in speech", () => {
  const { speakable, events } = parseReply("array [0] is the first item.", { final: true });
  assert.equal(speakable, "array [0] is the first item.");
  assert.equal(events.length, 0);
});

test("parses marks and visuals", () => {
  const reply = "இந்த button பாருங்க. [MARK:circle,120,40,30:save:screen2] [MARK:arrow,1,2,3,4] [MARK:highlight,5,6,70,80:row] [MARK:blob,1,2] [VISUAL:Scale]<svg></svg>[/VISUAL] done.";
  const { events, speakable } = parseReply(reply, { final: true });
  assert.deepEqual(events.map((event) => event.kind || event.type), ["circle", "arrow", "box", "visual"]);
  assert.equal(events[0].label, "save");
  assert.equal(events[0].screenNumber, 2);
  assert.deepEqual(events[0].numbers, [120, 40, 30]);
  assert.equal(events[3].html, "<svg></svg>");
  assert.equal(events[3].title, "Scale");
  assert.ok(speakable.trim().endsWith("done."));
});

test("cues are events, never speech", () => {
  const { speakable, events } = parseReply("[VISUAL:Plane]<canvas></canvas>[/VISUAL] engine pushes. [CUE:thrust] now it climbs. [CUE]", { final: true });
  assert.deepEqual(events.map((event) => event.type), ["visual", "cue", "cue"]);
  assert.equal(events[1].name, "thrust");
  assert.ok(!speakable.includes("CUE"));
  assert.ok(speakable.includes("now it climbs."));
  assert.equal(parseReply("go [CU").speakable, "go ");
});

test("an unclosed block at the end of a finished reply is still shown", () => {
  const { events, isComplete } = parseReply("hi. [STEP]a+b", { final: true });
  assert.equal(isComplete, true);
  assert.equal(events[0].content, "a+b");
});

test("history keeps tags but drops card HTML", () => {
  const compact = compactReplyForHistory("see. [VISUAL:Graph]<div>big</div>[/VISUAL] [STEP]x[/STEP]");
  assert.equal(compact, "see. (Visual history: Graph. HTML omitted from history; generate complete fresh HTML if requested again.) [STEP]x[/STEP]");
});


test("legacy placeholder cards never render or leak into speech", () => {
  for (const body of ["(card shown)", "<p>(card shown)</p>", "<!-- omitted --> (card shown)", "here is the diagram"]) {
    const reply = `Look here. [VISUAL:Pi]${body}[/VISUAL] Next sentence.`;
    for (let n = 1; n <= reply.length; n++) {
      const parsed = parseReply(reply.slice(0, n));
      assert.ok(!parsed.events.some(e => e.type === "visual"));
      assert.ok(!parsed.speakable.includes("card shown"));
    }
    const parsed = parseReply(reply, { final: true });
    assert.equal(parsed.events[0].kind, "text");
    assert.match(parsed.events[0].content, /not generated/);
  }
});

test("history compaction removes legacy markers and is idempotent", () => {
  const compact = compactReplyForHistory("[VISUAL:Pi](card shown)[/VISUAL]");
  assert.ok(!compact.includes("[VISUAL"));
  assert.ok(!compact.includes("(card shown)"));
  assert.equal(compactReplyForHistory(compact), compact);
});

test("fresh SVG and three.js cards are preserved", () => {
  for (const html of ['<svg><circle r="5"/></svg>', '<canvas></canvas><script type="module">import * as THREE from "three";</script>']) {
    const result = parseReply(`[VISUAL:Pi]${html}[/VISUAL]`, { final: true });
    assert.equal(result.events[0].html, html);
  }
});
