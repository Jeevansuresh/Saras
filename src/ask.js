// Typed-question fallback, for when the mic or AssemblyAI isn't available.

const askForm = document.getElementById("askForm");
const questionInput = document.getElementById("questionInput");

askForm.addEventListener("submit", (submitEvent) => {
  submitEvent.preventDefault();
  window.saras.send("ask-typed-question", questionInput.value);
  questionInput.value = "";
});

window.addEventListener("keydown", (keyEvent) => {
  if (keyEvent.key === "Escape") window.saras.send("ask-window-close");
});

window.saras.on("ask-window-opened", () => {
  questionInput.focus();
  questionInput.select();
});
