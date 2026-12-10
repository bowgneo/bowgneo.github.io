(async () => {
  const card = document.querySelector('.roadmap-card');
  try {
    const response = await fetch(card.href);
    if (!response.ok) return;
    const template = document.createElement('template');
    template.innerHTML = await response.text();
    const timeline = template.content.querySelector('.road-timeline');
    if (!timeline) return;

    const active = timeline.querySelectorAll('.road-active').length;
    const done = timeline.querySelectorAll('.road-done').length;
    card.querySelector('.roadmap-summary').textContent = `${active} 个系列进行中 · ${done} 个已完结`;
  } catch {
    // The link still works with the default summary when the timeline is unavailable.
  }
})();
