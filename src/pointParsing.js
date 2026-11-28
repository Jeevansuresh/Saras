// Port of CompanionManager.parsePointingCoordinates (Swift).
// Parses a trailing [POINT:x,y:label:screenN] or [POINT:none] tag from
// Claude's reply. Returns the spoken text (tag removed) plus the optional
// coordinate, label, and 1-based screen number.

const pointTagPattern = /\[POINT:(?:none|(\d+)\s*,\s*(\d+)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?)\]\s*$/;

function parsePointingCoordinates(responseText) {
  const match = pointTagPattern.exec(responseText);
  if (!match) {
    return { spokenText: responseText.trim(), coordinate: null, elementLabel: null, screenNumber: null };
  }

  const spokenText = responseText.slice(0, match.index).trim();

  if (match[1] === undefined || match[2] === undefined) {
    return { spokenText, coordinate: null, elementLabel: "none", screenNumber: null };
  }

  return {
    spokenText,
    coordinate: { x: Number(match[1]), y: Number(match[2]) },
    elementLabel: match[3] ? match[3].trim() : null,
    screenNumber: match[4] ? Number(match[4]) : null,
  };
}

module.exports = { parsePointingCoordinates };
