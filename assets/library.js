(() => {
  const views = document.querySelector('.views');
  const recent = document.getElementById('latest');
  const series = document.getElementById('series');
  const library = series.parentElement;
  const sidebar = document.querySelector('.sidebar');
  const timeline = recent.querySelector('ol');
  const older = recent.querySelector('.older');
  const figure = document.getElementById('figure').content.firstElementChild;
  const chapters = [];
  const limit = 6;
  const wide = matchMedia('(min-width: 64rem)');

  // The series index supplies both views and the search catalog.
  for (const group of series.querySelectorAll('.series-card')) {
    const name = group.dataset.shortName || group.querySelector('summary span').textContent;
    group.querySelectorAll('[data-date]').forEach((link, i) => {
      chapters.push({ link, name, number: i + 1 });
    });
  }
  chapters.sort((a, b) => b.link.dataset.date.localeCompare(a.link.dataset.date));
  const rows = chapters.map(({ link: chapter, name, number }, index) => {
    const item = document.createElement('li');
    const link = chapter.cloneNode(false);
    const title = document.createElement('span');
    title.textContent = chapter.textContent;
    const label = document.createElement('small');
    label.textContent = `${name} · 第 ${number} 篇`;
    const date = document.createElement('time');
    date.dateTime = chapter.dataset.date;
    date.textContent = date.dateTime.slice(5).replace('-', '.');
    if (chapter.dataset.figure) {
      const art = figure.cloneNode(true);
      art.querySelector('use').setAttribute('href', 'assets/diagrams.svg#' + chapter.dataset.figure);
      link.append(art);
    }
    link.append(title, label, date);
    item.hidden = index >= limit;
    item.append(link);
    timeline.append(item);
    return item;
  });

  older.hidden = rows.length <= limit;
  older.addEventListener('click', () => {
    const expand = older.getAttribute('aria-expanded') === 'false';
    older.setAttribute('aria-expanded', expand);
    older.firstChild.textContent = expand ? '收起 ' : '更早的文章 ';
    for (const row of rows.slice(limit)) row.hidden = !expand;
    if (expand) rows[limit].querySelector('a').focus({ preventScroll: true });
  });

  function select(bySeries) {
    series.hidden = !wide.matches && !bySeries;
    recent.hidden = !wide.matches && bySeries;
    for (const button of views.children) {
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      button.setAttribute('aria-pressed', String(!panel.hidden));
    }
  }

  for (const button of views.children) {
    button.addEventListener('click', () => {
      const bySeries = button.getAttribute('aria-controls') === 'series';
      select(bySeries);
      history.replaceState(null, '', bySeries ? '#series' : location.pathname + location.search);
    });
  }
  function sync() {
    select(location.hash === '#series');
  }
  // Keep the keyboard order aligned with the visible columns.
  function arrange() {
    views.hidden = wide.matches;
    (wide.matches ? sidebar : library).append(series);
    sync();
  }
  arrange();
  wide.addEventListener('change', arrange);
  addEventListener('hashchange', sync);
})();
