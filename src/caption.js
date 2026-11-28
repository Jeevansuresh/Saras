const caption = document.getElementById("caption");
let captionText = "";

window.saras.on("caption-show", ({ text, visibleCharacters = 0 }) => {
  captionText = String(text || "");
  caption.textContent = captionText.slice(0, visibleCharacters);
  caption.classList.add("visible");
  caption.scrollTop = caption.scrollHeight;
});

window.saras.on("caption-progress", ({ visibleCharacters = 0 }) => {
  caption.textContent = captionText.slice(0, visibleCharacters);
  caption.scrollTop = caption.scrollHeight;
});

window.saras.on("caption-hide", () => {
  caption.classList.remove("visible");
  setTimeout(() => {
    if (!caption.classList.contains("visible")) {
      captionText = "";
      caption.textContent = "";
    }
  }, 240);
});
