import { INSERT_ANSWER_METHOD } from "./protocol.ts";

function answer(event) {
  if (!event.isTrusted || event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const target = event.target;
  const option = target.closest?.("[data-t3-answer]");
  if (!option || target.isContentEditable) return;
  const control = target.closest("a[href],input,textarea,select,button,summary");
  if (control && control !== option) return;
  if (event.type === "keydown") {
    // A real button already turns Enter and Space into clicks.
    if (option.matches("button") || event.repeat || event.isComposing) return;
    if (event.key !== "Enter" && event.key !== " ") return;
  } else {
    if (event.button !== 0) return;
    // A drag that selects an option's text also ends in a click; that quotes, not answers.
    const selection = getSelection();
    if (selection && !selection.isCollapsed && selection.containsNode(target, true)) return;
  }
  event.preventDefault();
  const message = {
    jsonrpc: "2.0",
    method: INSERT_ANSWER_METHOD,
    params: { code: option.dataset.t3Answer },
  };
  // Native WebViews load the page at top level.
  if (window.parent !== window) window.parent.postMessage(message, "*");
  else window.ReactNativeWebView?.postMessage(JSON.stringify(message));
}

export function listenForAnswers() {
  document.addEventListener("click", answer);
  document.addEventListener("keydown", answer);
}
