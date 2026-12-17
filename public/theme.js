// Light / dark / like the system, remembered on this device. Loaded before the CSS so nothing flashes.
(() => {
  const KEY = 'orgize-theme';
  const modes = ['auto', 'light', 'dark'];
  const labels = { auto: 'Wie System', light: 'Hell', dark: 'Dunkel' };
  const icons = { auto: '◐', light: '☀︎', dark: '☾' };
  let mode = 'auto';
  try { mode = localStorage.getItem(KEY) || 'auto'; } catch {}
  if (!modes.includes(mode)) mode = 'auto';
  const root = document.documentElement;
  const apply = () => {
    if (mode === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', mode);
    const b = document.getElementById('theme');
    if (b) {
      b.textContent = icons[mode];
      b.title = `Darstellung: ${labels[mode]}`;
      b.setAttribute('aria-label', `Darstellung: ${labels[mode]} (klicken zum Wechseln)`);
    }
  };
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('theme')?.addEventListener('click', () => {
      mode = modes[(modes.indexOf(mode) + 1) % modes.length];
      try { localStorage.setItem(KEY, mode); } catch {}
      apply();
    });
  });
})();
