const { validateSceneCommand } = require("./sceneProtocol");
//
//  replyParser.js — splits a (possibly still streaming) Claude reply into the
//  part Saras speaks and the visual events that go on the board or screen.
//
//  Claude interleaves tags with its spoken text, so each visual lands right
//  before the sentence that talks about it:
//
//    [BOARD:title]                  start a fresh board (title optional: [BOARD])
//    [STEP]latex[/STEP]             one line of maths on the board (KaTeX)
//    [NOTE]plain words[/NOTE]       one line of plain text on the board
//    [VISUAL:title]html[/VISUAL]    a small sandboxed HTML/SVG card
//    [MARK:kind,n,n,...:label]      a mark drawn on the real screen
//    [CUE] or [CUE:name]            tells the newest card to play its next
//                                   animation phase (Saras.onCue in the card)
//    [POINT:...]                    the existing pointer tag (kept for main.js)
//
//  parseReply() is pure and re-run on the full text after every delta. Every
//  event carries `offset`: how many characters of spoken text came before it,
//  which is what lets the speaker reveal it when that sentence is heard.
//

const blockTagNames = ["STEP", "NOTE", "VISUAL", "SCENE"];
const knownTagOpeners = ["[SCENE]","[BOARD]", "[BOARD:", "[STEP]", "[NOTE]", "[VISUAL]", "[VISUAL:", "[MARK:", "[POINT:", "[CUE]", "[CUE:"];
const markKinds = new Set(["circle", "arrow", "box", "highlight", "underline"]);

/** True when `fragment` (text starting at "[") is, or may still become, a known tag. */
function couldBeKnownTag(fragment) {
  return knownTagOpeners.some((opener) =>
    fragment.length >= opener.length ? fragment.startsWith(opener) : opener.startsWith(fragment));
}

/**
 * Parses `[MARK:circle,x,y,r:label:screen2]`, `[MARK:arrow,x1,y1,x2,y2:label]`,
 * `[MARK:box,x,y,w,h:label]` (highlight is an alias of box) and
 * `[MARK:underline,x1,y1,x2,y2]`. Returns null for anything malformed.
 */
function parseMarkTag(body) {
  const parts = body.split(":");
  const [kindName, ...numberParts] = parts[0].split(",").map((part) => part.trim());
  const kind = kindName.toLowerCase() === "highlight" ? "box" : kindName.toLowerCase();
  if (!markKinds.has(kind)) return null;
  const numbers = numberParts.map(Number);
  const requiredCount = kind === "circle" ? 3 : 4;
  if (numbers.length < requiredCount || numbers.slice(0, requiredCount).some((value) => !Number.isFinite(value))) return null;

  let label = "";
  let screenNumber = null;
  for (const extra of parts.slice(1)) {
    const screenMatch = /^\s*screen(\d+)\s*$/i.exec(extra);
    if (screenMatch) screenNumber = Number(screenMatch[1]);
    else if (extra.trim()) label = extra.trim();
  }
  return { kind, numbers: numbers.slice(0, requiredCount), label, screenNumber };
}

/**
 * @param {string} text   the reply so far (or the whole reply)
 * @param {{ final?: boolean }} options  final = the stream has ended
 * @returns {{ speakable: string, events: object[], pointTag: string, isComplete: boolean }}
 *   speakable  text to speak, tags removed; while streaming it stops before any
 *              tag that hasn't closed yet, so half a tag is never read aloud
 *   events     visual events in reply order, each with `offset` into speakable
 *   pointTag   the raw [POINT:...] tag, if any
 *   isComplete false when parsing stopped at an unfinished tag
 */
function parseReply(text, { final = false } = {}) {
  let speakable = "";
  const events = [];
  let pointTag = "";
  let cursor = 0;

  while (cursor < text.length) {
    const bracketIndex = text.indexOf("[", cursor);
    if (bracketIndex === -1) {
      speakable += text.slice(cursor);
      cursor = text.length;
      break;
    }
    speakable += text.slice(cursor, bracketIndex);
    cursor = bracketIndex;

    const rest = text.slice(bracketIndex);
    if (!couldBeKnownTag(rest.slice(0, 8))) {
      // An ordinary "[" in speech.
      speakable += "[";
      cursor += 1;
      continue;
    }

    const openerEnd = text.indexOf("]", bracketIndex);
    if (openerEnd === -1) {
      if (!final) return { speakable, events, pointTag, isComplete: false };
      cursor = text.length; // an unfinished tag at the very end: drop it
      break;
    }

    const opener = text.slice(bracketIndex + 1, openerEnd); // e.g. "STEP" or "BOARD:title"
    const colonIndex = opener.indexOf(":");
    const tagName = (colonIndex === -1 ? opener : opener.slice(0, colonIndex)).toUpperCase();
    const tagArgument = colonIndex === -1 ? "" : opener.slice(colonIndex + 1).trim();
    const offset = speakable.length;

    if (blockTagNames.includes(tagName)) {
      const closer = `[/${tagName}]`;
      const closerIndex = text.indexOf(closer, openerEnd + 1);
      if (closerIndex === -1 && !final) return { speakable, events, pointTag, isComplete: false };
      const bodyEnd = closerIndex === -1 ? text.length : closerIndex;
      const body = text.slice(openerEnd + 1, bodyEnd).trim();
      if (body) {
        if (tagName === "SCENE") {
          try { const command = validateSceneCommand(JSON.parse(body));
            if (command && closerIndex !== -1) events.push({type:"scene", command, offset});
          } catch { /* Incomplete or invalid commands never execute. */ }
        }
        else if (tagName === "STEP") events.push({ type: "step", kind: "math", content: body, offset });
        else if (tagName === "NOTE") events.push({ type: "step", kind: "text", content: body, offset });
        else if (isRenderableVisual(body)) events.push({ type: "visual", title: tagArgument, html: body, offset });
        else events.push({ type: "step", kind: "text", content: "The diagram was not generated. Please ask Saras to redraw it.", offset });
      }
      cursor = closerIndex === -1 ? text.length : closerIndex + closer.length;
      continue;
    }

    if (tagName === "BOARD") {
      events.push({ type: "board", title: tagArgument, offset });
    } else if (tagName === "MARK") {
      const mark = parseMarkTag(tagArgument);
      if (mark) events.push({ type: "mark", ...mark, offset });
    } else if (tagName === "CUE") {
      events.push({ type: "cue", name: tagArgument, offset });
    } else if (tagName === "POINT") {
      pointTag = text.slice(bracketIndex, openerEnd + 1);
    }
    cursor = openerEnd + 1;
  }

  return { speakable, events, pointTag, isComplete: true };
}

/** Reject plain-text placeholders, including the old compacted-history marker.
 * This checks content, not whether generated JavaScript will execute correctly.
 */
function isRenderableVisual(html) {
  const body = String(html || "").replace(/<!--[\s\S]*?-->/g, "").trim();
  const visibleText = body.replace(/<[^>]*>/g, "").trim();
  if (/^\(?\s*card shown\s*\)?[.!]?$/i.test(visibleText)) return false;
  return /<(?:svg|canvas|script|div|section|table|img|p|h[1-6])(?:\s|>)/i.test(body);
}

/** Keep context without presenting omitted HTML as an example to reproduce. */
function compactReplyForHistory(text) {
  return text.replace(/\[VISUAL(:[^\]]*)?\][\s\S]*?(\[\/VISUAL\]|$)/g, (_match, title = "") => {
    const label = title.slice(1).replace(/[<>\[\]\r\n]/g, " ");
    return `(Visual history: ${label || "untitled"}. HTML omitted from history; generate complete fresh HTML if requested again.)`;
  });
}

module.exports = { parseReply, parseMarkTag, compactReplyForHistory, isRenderableVisual };
