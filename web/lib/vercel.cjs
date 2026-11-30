const { createHandler } = require("./handlers.cjs");

module.exports = createHandler({ inlineCards: true, rateLimitEnabled: true, streaming: true, maxTranscribeBytes: 4 * 1024 * 1024 });
