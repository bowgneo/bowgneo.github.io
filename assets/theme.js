(() => {
  const key = 'grant-theme';
  const themes = {
    sage: '松绿', light: '浅色',
    dark: '深色', mist: '雾蓝',
  };
  const replacements = new Map([
    ['warm', 'sage'], ['lilac', 'mist'],
    ['pine', 'dark'], ['ocean', 'dark'], ['midnight', 'dark'],
  ]);
  const system = matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  let choice;
  let picker;

  function selectedTheme() {
    return Object.prototype.hasOwnProperty.call(themes, choice) ? choice : system.matches ? 'dark' : 'light';
  }

  function apply() {
    const theme = selectedTheme();
    root.dataset.theme = theme;
    if (meta) meta.content = getComputedStyle(root).getPropertyValue('--canvas').trim();
    if (!picker) return;
    const toggle = picker.querySelector('.theme-switch');
    toggle.title = '切换配色，当前为' + themes[theme];
    toggle.setAttribute('aria-label', toggle.title);
    for (const option of picker.querySelectorAll('[data-color]')) {
      option.setAttribute('aria-pressed', String(option.dataset.color === theme));
    }
  }

  function sync() {
    try {
      const saved = localStorage.getItem(key);
      choice = replacements.get(saved) ?? saved;
      if (choice !== saved) localStorage.setItem(key, choice);
    } catch { /* Keep this page's choice. */ }
    apply();
  }

  sync();
  system.addEventListener?.('change', apply);
  window.addEventListener('pageshow', sync);
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) sync();
  });

  function mountPicker() {
    const header = document.querySelector('header');
    if (!header || header.querySelector('.theme-picker')) return;
    picker = document.createElement('div');
    picker.className = 'theme-picker';
    picker.innerHTML = `
      <button type="button" class="theme-switch" aria-expanded="false" aria-controls="theme-options">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2.6a9.4 9.4 0 0 0 0 18.8c3.4 0 3.7-2.2 2.3-4.2-1-1.6 0-3.2 1.8-3.2h1.8c2.4 0 3.5-1.6 3.5-3.8C21.4 6.1 17 2.6 12 2.6Z"/>
          <g fill="currentColor" stroke="none">
            <circle cx="6.6" cy="11.9" r="1.35"/><circle cx="9.4" cy="7.7" r="1.35"/>
            <circle cx="14.2" cy="7.25" r="1.35"/><circle cx="17.5" cy="10.3" r="1.35"/>
          </g>
        </svg>
      </button>
      <div id="theme-options" role="group" aria-label="配色" hidden></div>`;
    const toggle = picker.querySelector('.theme-switch');
    const options = picker.querySelector('#theme-options');
    let previewTimer;

    // A preview only repaints this page. The saved choice and check mark stay put.
    function endPreview() {
      clearTimeout(previewTimer);
      root.dataset.theme = selectedTheme();
    }

    function setOpen(open) {
      if (!open && !options.hidden) endPreview();
      options.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
    }

    for (const [color, name] of Object.entries(themes)) {
      const option = document.createElement('button');
      option.type = 'button';
      option.dataset.color = color;
      option.textContent = name;
      option.addEventListener('pointerenter', event => {
        if (event.pointerType !== 'mouse') return;
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => { root.dataset.theme = color; }, 130);
      });
      option.addEventListener('focus', () => {
        clearTimeout(previewTimer);
        root.dataset.theme = color;
      });
      option.addEventListener('click', () => {
        choice = color;
        try { localStorage.setItem(key, choice); } catch { /* Storage is optional. */ }
        apply();
        setOpen(false);
        toggle.focus({ preventScroll: true });
      });
      options.append(option);
    }

    options.addEventListener('pointerleave', endPreview);
    options.addEventListener('focusout', event => {
      if (!options.contains(event.relatedTarget)) endPreview();
    });
    toggle.addEventListener('click', () => setOpen(options.hidden));
    picker.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !options.hidden) {
        setOpen(false);
        toggle.focus({ preventScroll: true });
      }
    });
    document.addEventListener('click', event => {
      if (!picker.contains(event.target)) setOpen(false);
    });
    document.addEventListener('focusin', event => {
      if (!picker.contains(event.target)) setOpen(false);
    });
    (header.querySelector('.site-tools') ?? header.querySelector('.main-nav') ?? header).append(picker);
    apply();
  }

  // The header is ready at "interactive", before deferred highlighting and analytics scripts.
  if (document.readyState === 'loading') {
    document.addEventListener('readystatechange', mountPicker, { once: true });
  } else {
    mountPicker();
  }
})();
