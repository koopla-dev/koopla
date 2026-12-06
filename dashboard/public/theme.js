// Applies a saved theme before first paint (ADR-0008 §8). It is a same-origin
// classic script, so the CSP needs no 'unsafe-inline'. The system theme is
// pure CSS and needs nothing here.
try {
  var saved = localStorage.getItem("koopla.theme");
  if (saved === "light" || saved === "dark") {
    document.documentElement.dataset.theme = saved;
  }
} catch {
  // Storage is blocked: the system theme applies.
}
