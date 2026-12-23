// Highlight only the article's source blocks. Keep Prism's markup plugin
// enabled so links to individual lines still target their original IDs.
(() => {
  const prism = window.Prism;
  if (!prism) return;

  // Recognize type names and calls in excerpts without the full definition.
  prism.languages.insertBefore("python", "operator", {
    "class-name-ref": { pattern: /\b[A-Z][a-zA-Z0-9]*[a-z][a-zA-Z0-9]*\b/, alias: "class-name" },
    "function-call": { pattern: /\b[a-zA-Z_]\w*(?=\s*\()/, alias: "function" }
  });
  // The shell examples include long options and quoted JSON configurations.
  prism.languages.insertBefore("bash", "parameter", {
    "config-json": { pattern: /'\s*\{[^']*\}\s*'/, greedy: true, inside: prism.languages.json },
    "long-option": { pattern: /(^|\s)--[a-z][\w-]*/m, lookbehind: true, alias: "parameter" },
    "command": { pattern: /(^|\s)(?:vllm|python3?|torchrun)(?=\s)/m, lookbehind: true, alias: "function" }
  });
  for (const code of document.querySelectorAll(".article pre > code[class*='language-']")) {
    const lang = prism.util.getLanguage(code);
    if (lang !== "text" && prism.languages[lang]) prism.highlightElement(code);
  }
})();
