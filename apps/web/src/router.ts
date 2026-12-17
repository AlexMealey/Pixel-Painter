import { useSyncExternalStore } from 'react';

const subscribe = (fn: () => void) => {
  window.addEventListener('popstate', fn);
  window.addEventListener('pp:navigate', fn);
  return () => {
    window.removeEventListener('popstate', fn);
    window.removeEventListener('pp:navigate', fn);
  };
};

export function usePath() {
  return useSyncExternalStore(subscribe, () => location.pathname);
}

export function navigate(path: string, replace = false) {
  if (path === location.pathname) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  window.dispatchEvent(new Event('pp:navigate'));
}
