// Bounded declarative commands: no generated scripts or external resources.
const shapes = new Set(["box", "sphere", "cylinder", "cone", "torus", "tube", "extrude", "board", "chip", "port", "pins", "gear"]);
const vector = v => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && Math.abs(n) <= 1000);
function validateSceneCommand(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const id = v => typeof v === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(v);
  if (c.op === "begin") return {op:c.op, title:String(c.title || "3D explanation").slice(0,100)};
  if (c.op === "clear") return {op:c.op};
  if (c.op === "camera" && vector(c.position)) return {op:c.op, position:c.position, target:vector(c.target)?c.target:[0,0,0]};
  if (c.op === "explode" && Number.isFinite(c.amount)) return {op:c.op, amount:Math.max(0,Math.min(3,c.amount))};
  if (["highlight","remove"].includes(c.op) && id(c.id)) return {op:c.op,id:c.id};
  if (c.op !== "part" || !id(c.id) || !shapes.has(c.shape)) return null;
  const r={op:"part",id:c.id,shape:c.shape,position:vector(c.position)?c.position:[0,0,0],size:vector(c.size)?c.size.map(n=>Math.max(0.01,Math.abs(n))):[1,1,1],rotation:vector(c.rotation)?c.rotation:[0,0,0],color:/^#[0-9a-f]{6}$/i.test(c.color)?c.color:"#64748b",label:String(c.label||"").slice(0,80),metalness:Math.max(0,Math.min(1,Number(c.metalness)||0)),spin:Math.max(-3,Math.min(3,Number(c.spin)||0)),count:Math.max(1,Math.min(40,Math.floor(Number(c.count)||12)))};
  if (Array.isArray(c.points) && c.points.length>=2 && c.points.length<=64 && c.points.every(vector)) r.points=c.points;
  return r;
}
module.exports={validateSceneCommand};
