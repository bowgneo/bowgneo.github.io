const pageviewCounter = document.getElementById('pageview-total');
const localPreview = location.protocol === 'file:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const allowCounting = !localPreview && navigator.globalPrivacyControl !== true && navigator.doNotTrack !== '1';

if (pageviewCounter) {
  loadVisitorMap(updatePageviewCount());
} else if (allowCounting) {
  updatePageviewCount();
}

async function updatePageviewCount() {
  // A local preview can provide a read-only snapshot, never incrementing live counts.
  const snapshot = localPreview && pageviewCounter?.dataset.snapshot;
  const status = document.querySelector('.map-status');
  try {
    if (localPreview && !snapshot) return;
    let data;
    if (snapshot) {
      data = JSON.parse(snapshot);
    } else {
      const response = await fetch('https://grant-visitor-map.bowgneo-github-io.workers.dev/pageviews', {
        method: allowCounting ? 'POST' : 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        keepalive: true,
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error('Pageview count unavailable');
      if (!pageviewCounter) return;
      data = await response.json();
    }
    const { total, countries } = data;
    if (!Number.isSafeInteger(total)) return;
    pageviewCounter.textContent = total.toLocaleString('zh-CN');
    pageviewCounter.dataset.loaded = '';
    const ranks = Object.entries(countries ?? {})
      .filter(([code, n]) => /^[A-Z]{2}$/.test(code) && Number.isSafeInteger(n) && n > 0)
      .sort((a, b) => b[1] - a[1]);
    const regionTotal = document.getElementById('region-total');
    if (ranks.length && regionTotal) {
      const labels = new Intl.DisplayNames(['zh-CN'], { type: 'region', style: 'short' });
      regionTotal.textContent = ranks.length;
      regionTotal.parentElement.hidden = false;
      const list = document.querySelector('.map-list');
      for (const [code, n] of ranks.slice(0, 5)) {
        const row = document.createElement('li');
        const name = document.createElement('span');
        const value = document.createElement('span');
        const bar = document.createElement('i');
        name.textContent = labels.of(code);
        value.textContent = n.toLocaleString('zh-CN');
        bar.style.setProperty('--percent', (100 * n / ranks[0][1]) + '%');
        row.dataset.code = code;
        row.append(name, bar, value);
        list.append(row);
      }
    }
    pageviewCounter.closest('.pageview-total').hidden = false;
    return countries;
  } catch { /* Leave the interactive map available offline. */ }
  finally {
    if (status && !pageviewCounter.textContent) status.hidden = false;
  }
}

async function loadVisitorMap(stats) {
  const plot = document.querySelector('.visitor-map');
  const tooltip = plot.querySelector('.visitor-tooltip');
  try {
    const response = await fetch('assets/visitor-countries.json?v=region-points');
    if (!response.ok) throw new Error('Map unavailable');
    const atlas = await response.json();
    const regionNames = new Intl.DisplayNames(['zh-CN'], { type: 'region' });
    const ns = 'http://www.w3.org/2000/svg';
    const map = document.createElementNS(ns, 'svg');
    map.setAttribute('viewBox', '0 0 720 300');
    const pattern = document.createElementNS(ns, 'pattern');
    pattern.id = 'land';
    pattern.setAttribute('width', 4.5);
    pattern.setAttribute('height', 4.5);
    pattern.setAttribute('patternUnits', 'userSpaceOnUse');
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', 2.25);
    dot.setAttribute('cy', 2.25);
    dot.setAttribute('r', 1.72);
    pattern.append(dot);
    map.append(pattern);
    map.setAttribute('role', 'group');
    map.setAttribute('aria-label', '访客地图，悬停或点按地区查看浏览量');

    const regions = new Map();
    function drawRegion(code, geometry) {
      const point = Array.isArray(geometry);
      const region = document.createElementNS(ns, point ? 'circle' : 'path');
      region.setAttribute('aria-label', regionNames.of(code));
      region.dataset.code = code;
      region.setAttribute('role', 'img');
      if (point) {
        region.setAttribute('cx', geometry[0]);
        region.setAttribute('cy', geometry[1]);
      } else {
        region.setAttribute('d', geometry);
      }
      regions.set(code, region);
      map.append(region);
    }
    for (const [code, shape] of Object.entries(atlas.regions)) {
      if (code !== 'AQ') drawRegion(code, shape);
    }

    let current;
    function showRegion(region) {
      if (current) current.classList.remove('highlight');
      current = region;
      current?.classList.add('highlight');
      const caption = current?.getAttribute('aria-label');
      tooltip.hidden = !caption;
      if (caption) tooltip.textContent = caption;
    }

    function show(event) {
      showRegion(event.target.closest('[data-code]'));
    }
    map.addEventListener('pointerover', show);
    map.addEventListener('click', show);
    map.addEventListener('focusin', show);
    map.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'touch') showRegion(null);
    });
    map.addEventListener('focusout', () => showRegion(null));
    map.addEventListener('keydown', event => {
      if (event.key === 'Escape') showRegion(null);
    });
    plot.querySelector('img').replaceWith(map);
    enableMapNavigation(plot, map, tooltip);

    // The atlas and zoom controls work even while the counter is loading.
    const counts = await stats;
    if (!counts) return;
    if (counts.AQ) {
      map.setAttribute('viewBox', atlas.viewBox);
      drawRegion('AQ', atlas.regions.AQ);
    }
    for (const row of document.querySelectorAll('.map-list li')) {
      const locate = () => showRegion(regions.get(row.dataset.code));
      row.addEventListener('pointerenter', locate);
      row.addEventListener('pointerleave', () => showRegion(null));
      row.addEventListener('click', locate);
    }
    const max = Math.max(1, ...Object.values(counts));
    for (const [code, point] of Object.entries(atlas.points)) {
      if (counts[code]) drawRegion(code, point);
    }
    for (const [code, region] of regions) {
      const count = counts[code] ?? 0;
      const caption = `${regionNames.of(code)} · ${count.toLocaleString('zh-CN')} 次浏览`;
      region.setAttribute('aria-label', caption);
      if (current === region && !tooltip.hidden) tooltip.textContent = caption;
      if (count > 0) {
        region.setAttribute('tabindex', '0');
        region.style.setProperty('--country-fill', `rgb(var(--visit-rgb) / ${0.5 + 0.5 * Math.sqrt(count / max)})`);
      }
    }
  } catch {
    tooltip.textContent = '互动地图暂不可用';
    tooltip.hidden = false;
  }
}

function enableMapNavigation(plot, map, tooltip) {
  const viewport = map.parentElement;
  const controls = plot.closest('.site-count').querySelector('.map-controls');
  const zoomIn = controls.querySelector('.zoom-in');
  const zoomOut = controls.querySelector('.zoom-out');
  const reset = controls.querySelector('.zoom-reset');
  const scaleLabel = controls.querySelector('.map-scale');
  let scale = 1;

  function zoom(next, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
    next = Math.max(1, Math.min(8, next));
    if (next === scale) return;
    const ratio = next / scale;
    const left = (viewport.scrollLeft + x) * ratio - x;
    const top = (viewport.scrollTop + y) * ratio - y;
    scale = next;
    map.style.width = `${scale * 100}%`;
    map.style.setProperty('--map-scale', scale);
    viewport.scrollTo(left, top);
    viewport.toggleAttribute('data-zoomed', scale > 1);
    viewport.tabIndex = scale > 1 ? 0 : -1;
    zoomOut.disabled = reset.disabled = scale === 1;
    zoomIn.disabled = scale === 8;
    scaleLabel.textContent = `${scale}×`;
    tooltip.hidden = true;
  }

  zoomIn.addEventListener('click', () => zoom(scale * 2));
  zoomOut.addEventListener('click', () => zoom(scale / 2));
  reset.addEventListener('click', () => zoom(1));
  viewport.addEventListener('dblclick', event => {
    const bounds = viewport.getBoundingClientRect();
    zoom(scale * 2, event.clientX - bounds.left, event.clientY - bounds.top);
  });
  viewport.addEventListener('scroll', () => { tooltip.hidden = true; });
  controls.hidden = false;

  // Touch and trackpad panning use the viewport's native scrolling.
  let drag;
  let moved = false;
  viewport.addEventListener('pointerdown', event => {
    moved = false;
    if (scale === 1 || event.pointerType !== 'mouse' || event.button !== 0) return;
    drag = { x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
    event.target.setPointerCapture(event.pointerId);
  });
  viewport.addEventListener('pointermove', event => {
    if (!drag || event.pointerType !== 'mouse') return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    viewport.setAttribute('data-dragging', '');
    viewport.scrollTo(drag.left - dx, drag.top - dy);
    tooltip.hidden = true;
  });
  viewport.addEventListener('lostpointercapture', () => {
    drag = null;
    viewport.removeAttribute('data-dragging');
  });
  viewport.addEventListener('click', event => {
    if (moved) event.stopPropagation();
  }, true);
}
