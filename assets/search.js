(() => {
  const trigger = document.querySelector('.open-search');
  const home = document.querySelector('.site-name').href;
  const dialog = document.createElement('dialog');
  dialog.className = 'search-dialog';
  dialog.setAttribute('aria-label', '搜索文章');
  dialog.innerHTML = `
    <form class="search-form" method="dialog">
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.25"/><path d="m16 16 5 5"/></svg>
      <input id="article-query" type="search" aria-label="搜索文章" placeholder="搜索文章或系列" autocomplete="off" autofocus>
      <button type="button">关闭</button>
    </form>
    <p class="search-status" role="status"></p>
    <ul class="result-list"></ul>`;
  document.body.append(dialog);
  const input = dialog.querySelector('input');
  const status = dialog.querySelector('.search-status');
  const list = dialog.querySelector('ul');
  const entries = new Map();
  const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  let loading = false;
  let complete = false;
  let partial = false;

  function add(link, base, series, summary = '') {
    const url = new URL(link.getAttribute('href'), base);
    if (url.origin !== location.origin || url.hash) return;
    const entry = entries.get(url.href) ?? { title: link.textContent.trim(), url: url.href, series, body: '' };
    if (summary) entry.summary = summary;
    entries.set(url.href, entry);
    return entry;
  }

  function indexHome(doc) {
    return Array.from(doc.querySelectorAll('.series-card'), card => {
      const directory = add(card.querySelector('.directory'), home, '');
      directory.title = card.querySelector('summary span').textContent;
      for (const link of card.querySelectorAll('.series-chapters a')) add(link, home, directory.title);
      return directory;
    });
  }

  async function read(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Search source unavailable');
    const template = document.createElement('template');
    template.innerHTML = await response.text();
    return template.content;
  }

  async function indexContent() {
    loading = true;
    partial = false;
    try {
      const series = indexHome(document.querySelector('.series-card') ? document : await read(home));
      render();
      const directories = await Promise.allSettled(series.map(async directory => {
        const doc = await read(directory.url);
        for (const card of doc.querySelectorAll('.cards li')) {
          const link = card.querySelector('h2 a, h3 a');
          if (link) add(link, directory.url, directory.title, card.querySelector('p')?.textContent);
        }
      }));
      partial = directories.some(result => result.status === 'rejected');
    } catch {
      partial = true;
    }
    const articles = await Promise.allSettled([...entries.values()].filter(e => e.series && !e.body).map(async entry => {
      const doc = await read(entry.url);
      const article = doc.querySelector('main');
      if (!article) throw new Error('Missing article');
      article.querySelectorAll('nav, aside, .downloads, script, style').forEach(node => node.remove());
      entry.body = article.textContent.replace(/\s+/g, ' ').trim();
    }));
    partial ||= articles.some(result => result.status === 'rejected');
    complete = !partial;
    loading = false;
    render();
  }

  function render() {
    const query = normalize(input.value);
    list.replaceChildren();
    if (!query) {
      status.textContent = '试试 P/D 分离、KV cache 或通信域';
      return;
    }
    const terms = query.split(' ');
    const hits = [];
    for (const entry of entries.values()) {
      const title = normalize(entry.title);
      const summary = normalize([entry.series, entry.summary].join(' '));
      const body = normalize(entry.body);
      const scores = terms.map(term => title.includes(term) ? 3 : summary.includes(term) ? 2 : body.includes(term) ? 1 : 0);
      if (scores.includes(0)) continue;
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.href = entry.url;
      link.textContent = entry.title;
      const detail = document.createElement('span');
      detail.textContent = entry.summary || entry.series;
      if (scores.includes(1)) {
        const start = Math.max(0, body.indexOf(terms[scores.indexOf(1)]) - 22);
        detail.textContent = (start ? '…' : '') + entry.body.slice(start, start + 96) + (start + 96 < entry.body.length ? '…' : '');
      }
      link.append(detail);
      row.append(link);
      hits.push({ row, score: scores.reduce((a, b) => a + b, 0) });
    }
    hits.sort((a, b) => b.score - a.score);
    list.append(...hits.map(hit => hit.row));
    const count = hits.length ? `找到 ${hits.length} 项结果` : '没有找到匹配的文章或系列';
    status.textContent = loading ? '搜索中…' : count + (partial ? '（部分内容暂不可用）' : '');
  }

  function open() {
    dialog.showModal();
    input.focus();
    input.select();
    render();
  }

  trigger.hidden = false;
  trigger.addEventListener('click', open);
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Escape' && dialog.open) {
      event.preventDefault();
      dialog.close();
      return;
    }
    if (event.key !== '/' || dialog.open) return;
    if (event.target !== input && event.target.matches('input, textarea, [contenteditable]')) return;
    event.preventDefault();
    open();
  });
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    list.querySelector('a')?.click();
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog || event.target.closest('a')) dialog.close();
  });
  input.addEventListener('input', () => {
    if (input.value.trim() && !complete && !loading) indexContent();
    render();
  });
})();
