// A scripted reply for "Play board demo" in the tray: the integral from the
// visual board brief, ∫ (x³ − x² + x − 1) / (x − 1) dx. It streams through
// the real pipeline (parser → speech → board), so it doubles as an end-to-end
// check and as a demo that works without Claude.

const boardDemoReply = `[BOARD:∫ (x³ − x² + x − 1) / (x − 1) dx]
[STEP]I = \\int \\frac{x^3 - x^2 + x - 1}{x - 1}\\,dx[/STEP]
इंटीग्रल के अंदर इस भिन्न को देखिए। सीधे भाग देने के बजाय, ऊपर और नीचे एक जैसा गुणनखंड ढूँढ़ते हैं।
[STEP]x^3 - x^2 + x - 1 = x^2(x - 1) + 1(x - 1)[/STEP]
पहले दो पदों को एक समूह में और आख़िरी दो को दूसरे में रखिए। पहले समूह से एक्स का वर्ग बाहर निकालें। अब दोनों समूहों में एक ही कोष्ठक दिख रहा है।
[STEP]= (x - 1)(x^2 + 1)[/STEP]
उस साझा कोष्ठक को बाहर निकालिए। अब अंश दो गुणनखंडों के गुणनफल के रूप में लिखा है। उनमें से एक ठीक वही है जो हर में है।
[STEP]I = \\int \\frac{(x - 1)(x^2 + 1)}{x - 1}\\,dx = \\int (x^2 + 1)\\,dx[/STEP]
जहाँ एक्स एक के बराबर नहीं है, वहाँ साझा गुणनखंड काट सकते हैं। अब एक्स का वर्ग और एक बचते हैं। दोनों पदों का अलग अलग समाकलन करेंगे।
[STEP]I = \\frac{x^3}{3} + x + C[/STEP]
एक्स के वर्ग के लिए घात का नियम लगाइए। स्थिर संख्या एक का समाकलन एक्स है। अंत में समाकलन का स्थिरांक जोड़ें। पूरा जवाब बोर्ड पर है।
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
[NOTE]इंजन का धक्का अधिक है → रफ़्तार बढ़ती है[/NOTE]
हवाई जहाज़ को रनवे पर देखिए। इंजन उसे आगे धकेलते हैं और हवा पीछे की ओर खींचती है। इंजन का धक्का ज़्यादा है, इसलिए जहाज़ की रफ़्तार बढ़ती है।
[CUE]
[NOTE]रफ़्तार ↑ → ऊपर की ओर बल ↑[/NOTE]
रफ़्तार बढ़ने पर पंखों से लगने वाला ऊपर की ओर बल बढ़ता है। हरे तीर को बढ़ते हुए देखिए। अभी जहाज़ रनवे पर ही है।
[CUE]
[NOTE]पर्याप्त ऊपर की ओर बल → उड़ान[/NOTE]
उड़ान भरते समय पायलट जहाज़ का अगला हिस्सा ऊपर उठाता है। पंखों से इतना ऊपर की ओर बल मिलता है कि जहाज़ ज़मीन छोड़ देता है। अब उसे ऊपर जाते देखिए।
[POINT:none]`;

module.exports = { boardDemoReply, planeDemoReply };
