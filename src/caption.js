const caption = document.getElementById("caption");
const captionTextElement = document.getElementById("captionText");
const formulaElement = document.getElementById("formula");
let captionText = "";

function clearFormula() {
  formulaElement.hidden = true;
  formulaElement.replaceChildren();
}

window.saras.on("caption-show", ({ text, visibleCharacters = 0 }) => {
  captionText = String(text || "");
  captionTextElement.textContent = captionText.slice(0, visibleCharacters);
  caption.classList.add("visible");
  caption.scrollTop = caption.scrollHeight;
});

window.saras.on("caption-progress", ({ visibleCharacters = 0 }) => {
  captionTextElement.textContent = captionText.slice(0, visibleCharacters);
  caption.scrollTop = caption.scrollHeight;
});

// The maths step currently being explained, rendered as a formula instead of
// the spoken words.
window.saras.on("caption-formula", ({ latex } = {}) => {
  if (!latex) {
    clearFormula();
    return;
  }
  try {
    window.katex.render(String(latex), formulaElement, { displayMode: true, throwOnError: true, strict: "ignore" });
  } catch {
    formulaElement.textContent = String(latex);
  }
  formulaElement.hidden = false;
  formulaElement.classList.remove("fresh");
  void formulaElement.offsetWidth; // restart the fade-in
  formulaElement.classList.add("fresh");
});

window.saras.on("caption-hide", () => {
  caption.classList.remove("visible");
  setTimeout(() => {
    if (!caption.classList.contains("visible")) {
      captionText = "";
      captionTextElement.textContent = "";
      clearFormula();
    }
  }, 240);
});
