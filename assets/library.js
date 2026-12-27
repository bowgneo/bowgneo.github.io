(() => {
  const views = document.querySelector('.views');
  const recent = document.getElementById('latest');
  const series = document.getElementById('series');
  const library = series.parentElement;
  const timeline = recent.querySelector('ol');
  const pager = recent.querySelector('.pager');
  const status = recent.querySelector('[role="status"]');
  const wide = matchMedia('(min-width: 64rem)');
  const pageSize = 6;
  const chapters = [];

  // The HTML chapter lists are also the source for search and the no-script directory.
  const strip = document.getElementById('series-strip');
  const groups = Array.from(series.querySelectorAll('.series-card'));
  const controls = series.querySelector('.series-controls');
  const back = controls.querySelector('.back');
  const forward = controls.querySelector('.forward');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const single = matchMedia('(max-width: 38rem)');
  const position = controls.querySelector('.series-position');
  let active = -1;

  function reveal(index) {
    active = index;
    groups.forEach((group, i) => {
      group.hidden = i !== active;
      group.open = i === active;
      strip.children[i].setAttribute(single.matches ? 'aria-current' : 'aria-expanded', String(i === active));
    });
    position.textContent = single.matches ? (index + 1) + ' / ' + groups.length : '';
  }

  function makeTopic(group, i) {
    const summary = group.querySelector('summary');
    const diagram = summary.querySelector('svg').cloneNode(true);
    const art = diagram.querySelector('use');
    diagram.setAttribute('viewBox', '0 0 320 140');
    art.setAttribute('href', 'assets/series.svg?v=1#' + art.getAttribute('href').split('#')[1]);
    const title = summary.querySelector('span').cloneNode(true);
    const count = summary.querySelector('small').cloneNode(true);
    const trigger = document.createElement(single.matches ? 'a' : 'button');
    trigger.id = 'topic-' + i;
    group.id = 'chapters-' + i;
    group.setAttribute('aria-labelledby', trigger.id);

    // A single visible topic always shows its chapters. The drawing links to the full directory.
    if (single.matches) {
      const directory = group.querySelector('.directory');
      trigger.href = directory.href;
      trigger.draggable = false;
      trigger.setAttribute('aria-label', title.textContent + ' · ' + count.textContent.trim() + '，查看系列目录');
      const family = title.querySelector('.series-family');
      count.querySelector('svg').remove();
      if (family) count.prepend(family, ' · ');
      title.append(directory.querySelector('svg').cloneNode(true));
      trigger.append(count, title, diagram);
    } else {
      trigger.type = 'button';
      trigger.setAttribute('aria-controls', group.id);
      trigger.append(diagram, title, count);
      trigger.addEventListener('click', () => {
        reveal(i === active ? -1 : i);
        const start = trigger.offsetLeft;
        if (start < strip.scrollLeft - 1 || start + trigger.offsetWidth > strip.scrollLeft + strip.clientWidth + 1) {
          slideTo(start);
        }
      });
    }
    return trigger;
  }

  function renderTopics() {
    if (strip.firstElementChild?.matches(single.matches ? 'a' : 'button')) return;
    strip.replaceChildren(...groups.map(makeTopic));
    strip.hidden = false;
    strip.setAttribute('aria-label', single.matches ? '滑动切换系列，点击查看目录' : '选择系列查看章节');
    reveal(active < 0 && !wide.matches ? 0 : active);
    if (active >= 0) strip.scrollLeft = strip.children[active].offsetLeft;
    syncControls();
  }

  function syncControls() {
    if (!strip.clientWidth) return;
    const maximum = strip.scrollWidth - strip.clientWidth;
    controls.hidden = maximum < 2;
    back.disabled = strip.scrollLeft < 2;
    forward.disabled = strip.scrollLeft > maximum - 2;
  }

  function slideTo(left) {
    strip.scrollTo({ left, behavior: reduceMotion.matches ? 'instant' : 'smooth' });
  }

  function shift(direction) {
    if (groups.length < 2) return;
    const step = strip.children[1].offsetLeft;
    slideTo((Math.round(strip.scrollLeft / step) + direction) * step);
  }

  // Follow an open chapter list when its drawing leaves the viewport.
  function followSelection() {
    if (active < 0 || grab?.dragging || !strip.clientWidth || groups.length < 2) return;
    const step = strip.children[1].offsetLeft;
    const first = Math.max(0, Math.min(groups.length - 1, Math.round(strip.scrollLeft / step)));
    const last = first + Math.round(strip.clientWidth / step) - 1;
    if (active < first) reveal(first);
    else if (active > last) reveal(last);
  }

  back.addEventListener('click', () => shift(-1));
  forward.addEventListener('click', () => shift(1));
  let settle;
  strip.addEventListener('scroll', () => {
    syncControls();
    clearTimeout(settle);
    settle = setTimeout(followSelection, 80);
  }, { passive: true });
  strip.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const target = event.key === 'ArrowLeft' ? event.target.previousElementSibling : event.target.nextElementSibling;
    target?.focus();
  });

  // Native touch and trackpad scrolling. Mouse drag snaps to the next drawing.
  let grab;
  strip.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button === 0) {
      grab = { x: event.clientX, left: strip.scrollLeft, dragging: false };
    }
  });
  strip.addEventListener('pointermove', event => {
    if (!grab || event.pointerType !== 'mouse') return;
    if (!event.buttons) { grab = null; return; }
    const delta = grab.x - event.clientX;
    if (!grab.dragging && Math.abs(delta) > 6) {
      strip.setPointerCapture(event.pointerId);
      grab.dragging = true;
      strip.classList.add('dragging');
    }
    if (grab.dragging) strip.scrollLeft = grab.left + delta;
  });
  strip.addEventListener('lostpointercapture', () => {
    if (!grab?.dragging) return;
    const delta = strip.scrollLeft - grab.left;
    const start = grab.left;
    strip.classList.remove('dragging');
    grab = null;
    if (groups.length > 1) {
      const step = strip.children[1].offsetLeft;
      const steps = Math.abs(delta) < step * .18 ? 0 : Math.sign(delta) * Math.max(1, Math.round(Math.abs(delta) / step));
      slideTo((Math.round(start / step) + steps) * step);
    }
  });
  renderTopics();
  single.addEventListener('change', renderTopics);
  new ResizeObserver(() => {
    syncControls();
    followSelection();
  }).observe(strip);

  // Keep the series order for chapter numbers and the publication date for the index.
  for (const group of groups) {
    const name = group.dataset.shortName || group.querySelector('summary span').textContent;
    group.querySelectorAll('[data-date]').forEach((link, i) => {
      chapters.push({ link, name, number: i + 1 });
    });
  }
  chapters.sort((a, b) => b.link.dataset.date.localeCompare(a.link.dataset.date)
    || (a.link.dataset.order ?? Number.MAX_SAFE_INTEGER) - (b.link.dataset.order ?? Number.MAX_SAFE_INTEGER));
  const pages = Math.max(1, Math.ceil(chapters.length / pageSize));
  let currentPage;

  function articleRow({ link: chapter, name, number }, newest) {
    const row = document.createElement('li');
    const link = chapter.cloneNode(true);
    const { date, intro } = chapter.dataset;
    const time = document.createElement('time');
    time.dateTime = date;
    const year = document.createElement('span');
    year.textContent = date.slice(0, 4) + '.';
    time.append(year, date.slice(5).replace('-', '.'));

    const title = document.createElement('span');
    title.className = 'post-title';
    const text = document.createElement('span');
    text.append(...link.childNodes);
    title.append(text);
    const note = document.createElement('small');
    const chapterLabel = `${name} · 第 ${number} 篇`;
    note.textContent = intro || chapterLabel;
    if (intro) link.title = chapterLabel;
    if (newest) row.classList.add('newest');
    link.append(time, title, note);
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
    if (!series.hidden) syncControls();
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
  function arrange() {
    views.hidden = wide.matches;
    const heading = wide.matches ? series.querySelector('.section-heading') : library.querySelector('.library-heading');
    heading.append(controls);
    sync();
  }
  arrange();
  library.querySelector('.library-heading').hidden = false;
  wide.addEventListener('change', arrange);
  addEventListener('popstate', sync);
  addEventListener('hashchange', sync);
})();
