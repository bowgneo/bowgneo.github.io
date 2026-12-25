(() => {
  const views = document.querySelector('.views');
  const recent = document.getElementById('latest');
  const series = document.getElementById('series');
  const library = series.parentElement;
  const sidebar = document.querySelector('.sidebar');
  const timeline = recent.querySelector('ol');
  const pager = recent.querySelector('.pager');
  const status = recent.querySelector('[role="status"]');
  const figure = document.getElementById('figure').content.firstElementChild;
  const wide = matchMedia('(min-width: 64rem)');
  const pageSize = 6;
  const chapters = [];

  // Keep the series order for chapter numbers and the publication date for the index.
  for (const group of series.querySelectorAll('.series-card')) {
    const name = group.dataset.shortName || group.querySelector('summary span').textContent;
    group.querySelectorAll('[data-date]').forEach((link, i) => {
      chapters.push({ link, name, number: i + 1 });
    });
  }
  chapters.sort((a, b) => b.link.dataset.date.localeCompare(a.link.dataset.date));
  const pages = Math.max(1, Math.ceil(chapters.length / pageSize));
  let currentPage;

  function articleRow({ link: chapter, name, number }, featured) {
    const row = document.createElement('li');
    const link = chapter.cloneNode(true);
    const { date, figure: diagram, intro } = chapter.dataset;
    const seriesLabel = `${name} · 第 ${number} 篇`;
    const title = document.createElement('span');
    title.className = 'post-title';
    title.append(...link.childNodes);
    const label = document.createElement('small');
    const time = document.createElement('time');
    time.dateTime = date;
    time.textContent = (featured ? date : date.slice(5)).replaceAll('-', '.');
    if (featured) {
      row.className = 'featured';
      label.textContent = seriesLabel;
      link.append(label, title);
      if (intro) {
        const summary = document.createElement('p');
        summary.textContent = intro;
        link.append(summary);
      }
      const read = document.createElement('span');
      read.className = 'read-article';
      read.setAttribute('aria-hidden', 'true');
      read.textContent = '阅读全文';
      link.append(time, read);
      if (diagram) {
        const art = figure.cloneNode(true);
        art.querySelector('use').setAttribute('href', 'assets/diagrams.svg?v=8#' + diagram);
        link.append(art);
      }
    } else {
      label.textContent = intro || seriesLabel;
      if (intro) link.title = seriesLabel;
      link.append(title, time, label);
    }
    row.append(link);
    return row;
  }

  function pageURL(page) {
    const url = new URL(location.href);
    url.hash = '';
    // On narrow screens the plain homepage opens the series, so page 1 needs an explicit link.
    if (page === 1 && wide.matches) url.searchParams.delete('page');
    else url.searchParams.set('page', page);
    return url;
  }

  function pageLink(page, label) {
    const active = page === currentPage;
    const disabled = page < 1 || page > pages;
    const node = document.createElement(active || disabled ? 'span' : 'a');
    node.textContent = label || page;
    if (label) node.className = page < currentPage ? 'previous' : 'next';
    else node.setAttribute('aria-label', `第 ${page} 页`);
    if (active) node.setAttribute('aria-current', 'page');
    else if (disabled) node.setAttribute('aria-disabled', 'true');
    else node.href = pageURL(page).href;
    return node;
  }

  function renderPage(requested) {
    const page = Number.isInteger(requested) ? Math.min(pages, Math.max(1, requested)) : 1;
    if (currentPage !== page) {
      currentPage = page;
      const start = (page - 1) * pageSize;
      timeline.start = start + 1;
      timeline.replaceChildren(...chapters.slice(start, start + pageSize)
        .map((entry, index) => articleRow(entry, start + index === 0)));
    }
    pager.hidden = pages < 2;
    if (pager.hidden) return;
    const first = Math.max(1, Math.min(page - 2, pages - 4));
    const numbers = [];
    for (let n = first; n <= Math.min(first + 4, pages); n++) numbers.push(pageLink(n));
    pager.replaceChildren(pageLink(page - 1, '上一页'), ...numbers, pageLink(page + 1, '下一页'));
    status.textContent = `共 ${chapters.length} 篇文章，第 ${page} 页，共 ${pages} 页`;
  }

  function sync() {
    const requested = new URLSearchParams(location.search).get('page');
    const bySeries = location.hash === '#series' || (requested === null && location.hash !== '#latest');
    series.hidden = !wide.matches && !bySeries;
    recent.hidden = !wide.matches && bySeries;
    for (const button of views.children) {
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      button.setAttribute('aria-pressed', String(!panel.hidden));
    }
    renderPage(Number(requested));
  }

  pager.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    history.pushState(null, '', link.href);
    sync();
    timeline.querySelector('a').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });

  for (const button of views.children) {
    button.addEventListener('click', () => {
      const bySeries = button.getAttribute('aria-controls') === 'series';
      history.replaceState(null, '', bySeries ? '#series' : pageURL(currentPage));
      sync();
    });
  }
  // Keep the keyboard order aligned with the visible columns.
  function arrange() {
    views.hidden = wide.matches;
    (wide.matches ? sidebar : library).append(series);
    sync();
  }
  arrange();
  library.querySelector('.library-heading').hidden = false;
  wide.addEventListener('change', arrange);
  addEventListener('popstate', sync);
  addEventListener('hashchange', sync);
})();
