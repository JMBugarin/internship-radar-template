type Listener = () => void;
const listeners = new Set<Listener>();

export function navigate(path: string): void {
  if (path === location.pathname + location.search) return;
  history.pushState(null, '', path);
  for (const l of listeners) l();
}

export function replaceSearch(search: string): void {
  history.replaceState(null, '', location.pathname + search);
}

export function onRoute(l: Listener): () => void {
  listeners.add(l);
  window.addEventListener('popstate', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('popstate', l);
  };
}
