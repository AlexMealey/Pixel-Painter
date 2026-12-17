import { useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useToasts } from '../editor/state';
import { Icon } from './Icon';

interface BeforeInstallPromptEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e as BeforeInstallPromptEvent;
  listeners.forEach((f) => f());
});
window.addEventListener('appinstalled', () => { deferred = null; listeners.forEach((f) => f()); });

/** "Install app" button, shown only when the browser offers PWA installation. */
export function InstallButton() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  if (!deferred) return null;
  return (
    <button className="install-btn" onClick={async () => { await deferred?.prompt(); deferred = null; force((n) => n + 1); }}>
      <Icon name="download" size={16} /> Install app
    </button>
  );
}

/** Service worker registration with an update prompt and an "offline ready" note. */
export function PwaStatus() {
  const { needRefresh: [needRefresh], offlineReady: [offlineReady, setOfflineReady], updateServiceWorker } = useRegisterSW();
  const push = useToasts((s) => s.push);
  useEffect(() => {
    if (offlineReady) { push('Ready to work offline'); setOfflineReady(false); }
  }, [offlineReady, push, setOfflineReady]);
  if (!needRefresh) return null;
  return (
    <div className="update-bar" role="status">
      A new version is available.
      <button className="primary" onClick={() => updateServiceWorker(true)}>Reload</button>
    </div>
  );
}

export function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => <div key={t.id} className={'toast ' + t.kind}>{t.text}</div>)}
    </div>
  );
}
