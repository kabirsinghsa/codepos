export type ColorMode = 'light' | 'dark';
const KEY = 'ges_color_mode';

export function getColorMode(): ColorMode {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* ignore */ }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyColorMode(mode: ColorMode) {
  document.documentElement.classList.toggle('dark', mode === 'dark');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'dark' ? '#0A0E14' : '#1B2430');
}

export function setColorMode(mode: ColorMode) {
  try { localStorage.setItem(KEY, mode); } catch { /* ignore */ }
  applyColorMode(mode);
}
