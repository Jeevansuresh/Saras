const rgb = {
  leaf: "#43864f", dark: "#255a36", bright: "#9ac668", yellow: "#e1a128",
};

const scene = (command) => "[SCENE]" + JSON.stringify(command) + "[/SCENE]";
const part = (id, shape, size, position, options = {}) => scene({ op: "part", id, shape, size, position, ...options });
const rocketGroup = { group: "rocket", color: "#f5f4ef" };
const rocket = [
  scene({ op: "begin", title: "Space launch · thrust and liftoff" }),
  part("pad", "box", [7, .25, 7], [0, -.2, 0], { color: "#404754", label: "Launch pad", round: .05 }),
  part("body", "cylinder", [1.4, 4.1, 1.4], [0, 2.55, 0], { ...rocketGroup, label: "Rocket" }),
  part("nose", "cone", [1.4, 1.5, 1.4], [0, 5.35, 0], rocketGroup),
  part("stripe", "cylinder", [1.43, .4, 1.43], [0, 3.8, 0], { ...rocketGroup, color: "#c95239" }),
  part("nozzle", "cylinder", [.82, .48, .82], [0, .28, 0], { ...rocketGroup, color: "#242733" }),
  part("tower", "box", [.62, 4.7, .62], [-2.1, 2.2, 0], { color: "#697985", round: .04 }),
  "The rocket stands on its launch pad.",
  part("flame", "flame", [.75, 1.65, .75], [0, .15, 0], { group: "rocket" }),
  part("plume", "smoke", [1, 1, 1], [0, .02, 0], { group: "rocket" }),
  scene({ op: "animate", target: "rocket", move: [0, 25, 0], duration: 7, ease: "in", follow: true }),
  "The rocket lifts off.",
  "The camera follows the rocket.",
].join("\n");

function card(name, drawing) {
  return `[VISUAL:${name}]
<script>
const stage = Saras.stage({ width: 520, height: 240 });
const { ctx } = stage;
const colors = ${JSON.stringify(rgb)};
${drawing}
</script>
[/VISUAL]`;
}

const leaf = [
  "[BOARD:Where does chlorophyll live?]",
  card("A leaf and a closer look", `
function drawLeaf(zoom) {
  stage.clear();
  ctx.save();
  ctx.translate(260, 120);
  ctx.scale(zoom, zoom);
  ctx.translate(-260, -120);
  ctx.beginPath(); ctx.moveTo(105, 145);
  ctx.bezierCurveTo(150, 44, 292, 43, 411, 70);
  ctx.bezierCurveTo(380, 154, 284, 214, 105, 145);
  ctx.fillStyle = colors.leaf; ctx.fill();
  ctx.strokeStyle = colors.dark; ctx.lineWidth = 4; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(75, 157); ctx.quadraticCurveTo(235, 126, 405, 74); ctx.stroke();
  for (let i = 0; i < 5; i++) {
    const x = 145 + i * 45; const y = 138 - i * 11;
    Saras.dashed(ctx, x, y, x + 30, y - (55 - i * 4), { color: colors.bright });
    Saras.dashed(ctx, x, y, x + 40, y + 30, { color: colors.bright });
  }
  ctx.strokeStyle = colors.yellow; ctx.lineWidth = 3; ctx.strokeRect(236, 92, 48, 48);
  ctx.restore();
}
Saras.animate(({ p }) => drawLeaf(1 + Saras.ease(p) * 2.4), { duration: 4200 });
Saras.legend(stage, [{label:"Leaf", color:colors.leaf}, {label:"Patch to magnify", color:colors.yellow}]);
`),
  "We start with a whole leaf and magnify a patch.",
  card("Leaf tissue → one cell", `
const cells = [[114,82],[243,83],[369,77],[142,166],[272,168],[390,162]];
for (const [x,y] of cells) {
  ctx.fillStyle = "#e6efc8"; ctx.strokeStyle = colors.dark; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.ellipse(x,y,67,43,.14,0,2*Math.PI); ctx.fill(); ctx.stroke();
  for (let i = 0; i < 5; i++) Saras.ball(ctx, x - 39 + i * 18, y - 10 + (i%2)*13, 6, {color:colors.leaf});
}
ctx.strokeStyle = colors.yellow; ctx.lineWidth = 4; ctx.strokeRect(234,67,23,24);
Saras.legend(stage, [{label:"Leaf cells",color:"#a3bd64"}, {label:"Chloroplast",color:colors.leaf}]);
`),
  "Inside the tissue, we can pick one chloroplast.",
  card("Inside a chloroplast", `
ctx.fillStyle = "#eaf3c9"; ctx.strokeStyle = colors.dark; ctx.lineWidth = 4;
ctx.beginPath(); ctx.ellipse(252,120,186,82,0,0,2*Math.PI); ctx.fill(); ctx.stroke();
ctx.beginPath(); ctx.ellipse(252,120,178,74,0,0,2*Math.PI); ctx.stroke();
for (let stack = 0; stack < 3; stack++) for (let disk = 0; disk < 5; disk++) {
  ctx.fillStyle = disk === 2 ? colors.leaf : colors.bright;
  ctx.beginPath(); ctx.ellipse(152+stack*96,139-disk*9,34,9,0,0,2*Math.PI); ctx.fill(); ctx.stroke();
}
for (const x of [235, 245, 255, 265]) Saras.ball(ctx, x, 121, 3.5, {color:"#325ab2"});
Saras.arrow(ctx, 277, 20, 254, 103, {color:colors.yellow, width:4});
Saras.legend(stage, [{label:"Chloroplast envelope",color:colors.dark}, {label:"Thylakoid membranes",color:colors.leaf}, {label:"Chlorophyll (schematic)",color:"#325ab2"}, {label:"Incoming light",color:colors.yellow}]);
`),
  "Inside the chloroplast, chlorophyll in the thylakoid membranes absorbs light.",
].join("\n");

const gears = [
  scene({ op: "begin", title: "How two gears transfer motion" }),
  part("large", "gear", [2, .42, 2], [-1.05, 0, 0], { radius: 1.3, thickness: .28, inner: .22, count: 24, color: "#327c77", axis: "z", spin: 1, label: "Input gear" }),
  part("small", "gear", [1, .42, 1], [.77, 0, 0], { radius: .65, thickness: .28, inner: .13, count: 12, color: "#d0823d", axis: "z", spin: -2, label: "Output gear" }),
  scene({ op: "camera", position: [0.1, .14, 1], target: [0, 0, 0] }),
  "One gear turns the other in the opposite direction.",
  "The small gear turns more times for each turn of the large gear.",
].join("\n");

module.exports = { rocket, leaf, gears };
