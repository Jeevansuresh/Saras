// A scripted reply for "Play board demo" in the tray: the integral from the
// visual board brief, ∫ (x³ − x² + x − 1) / (x − 1) dx. It streams through
// the real pipeline (parser → speech → board), so it doubles as an end-to-end
// check and as a demo that works without Claude.

const boardDemoReply = `[BOARD:∫ (x³ − x² + x − 1) / (x − 1) dx]
[STEP]I = \\int \\frac{x^3 - x^2 + x - 1}{x - 1}\\,dx[/STEP]
இந்த integral-ஐ நேரா பண்றது கஷ்டம், அதனால முதல்ல மேல இருக்கற numerator-ஐ factorise பண்ணலாம்.
[STEP]x^3 - x^2 + x - 1 = x^2(x - 1) + 1(x - 1)[/STEP]
முதல் ரெண்டு term-ல x squared common எடுக்கலாம், அடுத்த ரெண்டு term-ல one common எடுக்கலாம்.
[STEP]= (x - 1)(x^2 + 1)[/STEP]
இப்போ ரெண்டு பகுதியிலயும் அதே bracket இருக்கு, அதை வெளிய எடுத்துடலாம்.
[STEP]I = \\int \\frac{(x - 1)(x^2 + 1)}{x - 1}\\,dx = \\int (x^2 + 1)\\,dx[/STEP]
மேலயும் கீழயும் அதே factor இருக்கறதால cancel ஆயிடும், simple-ஆன integral தான் மிச்சம்.
[STEP]I = \\frac{x^3}{3} + x + C[/STEP]
ஒவ்வொரு term-ஐயும் power rule வெச்சு integrate பண்ணா, board-ல கடைசி line தான் final answer.
[VISUAL:The answer, plotted (C = 0)]
<canvas id="plot" width="440" height="240"></canvas>
<script>
  const canvas = document.getElementById("plot");
  const context = canvas.getContext("2d");
  const toX = (x) => 220 + x * 50, toY = (y) => 120 - y * 4;
  context.strokeStyle = "#cbd5e1"; context.lineWidth = 1;
  context.beginPath(); context.moveTo(0, 120); context.lineTo(440, 120); context.moveTo(220, 0); context.lineTo(220, 240); context.stroke();
  context.strokeStyle = "#2563eb"; context.lineWidth = 3; context.beginPath();
  for (let px = 0; px <= 440; px += 2) {
    const x = (px - 220) / 50, y = x * x * x / 3 + x;
    px === 0 ? context.moveTo(px, toY(y)) : context.lineTo(px, toY(y));
  }
  context.stroke();
  context.fillStyle = "#0f172a"; context.font = "14px Segoe UI";
  const label = document.createElement("div");
  katex.render("y = \\\\tfrac{x^3}{3} + x", label);
  label.style.cssText = "position:absolute;left:24px;top:20px;font-size:18px;color:#2563eb";
  document.body.append(label);
</script>
[/VISUAL]
[POINT:none]`;


// "Play diagram demo": how a plane takes off. An animated force diagram whose
// phases change as Saras speaks each [CUE].
const planeDemoReply = `[BOARD:How a plane takes off]
[VISUAL:Forces on a plane]
<script>
const stage = Saras.stage({ height: 250 });
let phase = 0;
const captions = ["Thrust > Drag → speeds up", "Faster → more Lift", "Lift > Weight → climbs"];
const run = Saras.animate(({ ctx, p }) => {
  stage.clear();
  Saras.ground(ctx, 212);
  const x = 80 + Saras.ease(p) * 200;
  const climb = phase >= 2 ? Saras.ease(p) * 70 : 0;
  const y = 192 - climb;
  const angle = phase >= 2 ? 12 : 0;
  Saras.plane(ctx, x, y, { angle, size: 95 });
  Saras.force(ctx, x + 48, y - 2, angle, 50, "Thrust", Saras.palette.blue);
  Saras.force(ctx, x - 50, y - 2, 180 + angle, 26 + p * 18, "Drag", Saras.palette.red);
  Saras.force(ctx, x - 6, y + 14, -90, 46, "Weight", Saras.palette.purple);
  if (phase >= 1) Saras.force(ctx, x - 6, y - 12, 90, 22 + (phase >= 2 ? 58 : p * 40), "Lift", Saras.palette.green);
  Saras.text(ctx, captions[phase], 14, 22, { bold: true, size: 15 });
}, { duration: 3200 });
Saras.onCue((index) => { phase = Math.min(2, index + 1); run.restart(); });
</script>
[/VISUAL]
[NOTE]Thrust > Drag → plane வேகம் எடுக்குது[/NOTE]
engine-ஓட thrust plane-ஐ முன்னாடி தள்ளுது, காத்தோட drag அதை பின்னாடி இழுக்குது, thrust அதிகமா இருக்கறதால வேகம் கூடுது.
[CUE]
[NOTE]வேகம் ↑ → Lift ↑[/NOTE]
வேகம் ஏற ஏற wings மேல காத்து வேகமா போறதால, மேல தூக்குற lift force அதிகமாகுது.
[CUE]
[NOTE]Lift > Weight → plane மேல ஏறுது[/NOTE]
lift, plane-ஓட weight-ஐ விட அதிகமானதும் plane தரையை விட்டு மேல ஏறுது, அது தான் take off.
[POINT:none]`;

module.exports = { boardDemoReply, planeDemoReply };
