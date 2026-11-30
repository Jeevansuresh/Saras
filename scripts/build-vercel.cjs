const fs = require("node:fs/promises");
const path = require("node:path");
const { stripTypeScriptTypes } = require("node:module");

const root = path.resolve(__dirname, "..");
const output = path.join(root, "dist");

async function copy(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.cp(source, destination, { recursive: true });
}

async function main() {
  await fs.rm(output, { recursive: true, force: true });
  await fs.mkdir(output, { recursive: true });
  for (const file of ["index.html", "app.js", "app.css"]) {
    await fs.copyFile(path.join(root, "web", file), path.join(output, file));
  }
  await copy(path.join(root, "web/audio"), path.join(output, "audio"));
  await fs.copyFile(path.join(root, "node_modules/katex/dist/katex.min.js"), path.join(output, "katex.js"));
  await fs.copyFile(path.join(root, "node_modules/katex/dist/katex.min.css"), path.join(output, "katex.css"));
  await copy(path.join(root, "node_modules/katex/dist/fonts"), path.join(output, "fonts"));
  await copy(path.join(root, "node_modules/three/build/three.module.js"), path.join(output, "scene-lib/three/build/three.module.js"));
  await copy(path.join(root, "node_modules/three/examples/jsm"), path.join(output, "scene-lib/three/examples/jsm"));
  await fs.copyFile(path.join(root, "src/visuals/cardlib/scene-engine.js"), path.join(output, "scene-lib/engine.js"));
  const workerSource = await fs.readFile(path.join(root, "worker/src/index.ts"), "utf8");
  await fs.writeFile(path.join(root, "web/lib/worker.mjs"), stripTypeScriptTypes(workerSource));
  console.log("Built Saras web assets in dist/ and web/lib/worker.mjs");
}

main().catch((error) => {
  console.error("Could not build Saras web assets:", error.message);
  process.exitCode = 1;
});
