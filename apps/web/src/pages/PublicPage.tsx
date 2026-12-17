import { useEffect, useState } from 'react';
import { api } from '../net/api';

interface Meta { name: string; width: number; height: number; updatedAt: number }

/** Read-only view of a drawing shared with a public link. No account needed. */
export function PublicPage({ token }: { token: string }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState('');
  const [scale, setScale] = useState(8);
  const [v, setV] = useState(0);

  useEffect(() => {
    api<Meta>('GET', `/api/public/${encodeURIComponent(token)}`).then((m) => {
      setMeta(m);
      setScale(Math.max(1, Math.min(32, Math.floor(512 / Math.max(m.width, m.height)))));
    }, (e) => setError((e as Error).message));
  }, [token]);

  if (error) return <div className="center-page"><p>{error}</p><a href="/">Pixel Painter</a></div>;
  if (!meta) return <div className="center-page muted">Loading…</div>;
  const maxScale = Math.max(1, Math.floor(4096 / Math.max(meta.width, meta.height)));
  const src = `/api/public/${encodeURIComponent(token)}/png?scale=1&v=${v}`;
  const fit = Math.min(Math.floor(Math.min(window.innerWidth * 0.9, window.innerHeight * 0.7) / Math.max(meta.width, meta.height)), 64) || 1;
  return (
    <div className="public-page">
      <header className="browser-header">
        <img src="/icons/icon.svg" alt="" className="logo" />
        <strong data-testid="public-name">{meta.name}</strong>
        <span className="muted small">{meta.width} × {meta.height} · shared drawing (view only)</span>
        <span className="spacer" />
        <button onClick={() => setV((x) => x + 1)}>Refresh</button>
      </header>
      <main className="public-main">
        <img className="public-art" alt={meta.name} src={src} style={{ width: meta.width * fit, height: meta.height * fit }} />
        <div className="row">
          <label className="field">Download size
            <select value={scale} onChange={(e) => setScale(+e.target.value)}>
              {[1, 2, 4, 8, 16, 32].filter((s) => s <= maxScale).map((s) => <option key={s} value={s}>{s}× ({meta.width * s} × {meta.height * s})</option>)}
            </select>
          </label>
          <a className="button primary" href={`/api/public/${encodeURIComponent(token)}/png?scale=${scale}`} download={`${meta.name}${scale > 1 ? `@${scale}x` : ''}.png`}>Download PNG</a>
        </div>
      </main>
    </div>
  );
}
