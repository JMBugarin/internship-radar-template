export type Theme = 'light' | 'dark';
const KEY = 'radar-theme';

export function getTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function applyTheme(t: Theme, remember: boolean): void {
  document.documentElement.dataset.theme = t;
  if (!remember) return;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts for this page only.
  }
}
