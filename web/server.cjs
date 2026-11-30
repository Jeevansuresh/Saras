const http = require("node:http");
const { createHandler } = require("./lib/handlers.cjs");

http.createServer(createHandler()).listen(8080, "0.0.0.0", () => {
  console.log("Saras listening at http://localhost:8080");
});
