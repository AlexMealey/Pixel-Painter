import { useCallback, useEffect, useState } from 'react';
import { Modal } from './Modal';
import { api, ApiError } from '../net/api';
import { toast } from '../editor/state';

interface Entry {
  id: number; serverTime: number; clientTime: number; offline: number; tool: string; layerId: string | null;
  x0: number | null; y0: number | null; x1: number | null; y1: number | null; pixelCount: number; structural: number; username: string | null;
}
interface Snapshot { id: number; createdAt: number; label: string | null; username: string | null }

const time = (t: number) => new Date(t).toLocaleString();

/** Server-side history of a synced drawing: who changed what, where and when, plus restorable versions. */
export function HistoryDialog({ drawingId, canEdit, layerName, onClose }: {
  drawingId: string; canEdit: boolean; layerName: (id: string | null) => string; onClose: () => void;
}) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  const [more, setMore] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async (before?: number) => {
    try {
      const [log, s] = await Promise.all([
        api<{ entries: Entry[] }>('GET', `/api/drawings/${drawingId}/log?limit=100${before ? `&before=${before}` : ''}`),
        before ? Promise.resolve(null) : api<{ snapshots: Snapshot[] }>('GET', `/api/drawings/${drawingId}/snapshots`),
      ]);
      setEntries((cur) => (before ? [...cur, ...log.entries] : log.entries));
      setMore(log.entries.length === 100);
      if (s) setSnaps(s.snapshots);
    } catch (e) {
      setError((e as ApiError).offline ? 'History needs a connection to the server.' : (e as Error).message);
    }
  }, [drawingId]);
  useEffect(() => { void load(); }, [load]);

  const snapshot = async () => {
    const label = prompt('Name this version (optional)', '');
    if (label === null) return;
    try { await api('POST', `/api/drawings/${drawingId}/snapshots`, { label: label || undefined }); await load(); toast('Version saved'); } catch (e) { setError((e as Error).message); }
  };
  const restore = async (s: Snapshot) => {
    if (!confirm(`Restore the version from ${time(s.createdAt)}? This becomes a new change that everyone sees; nothing is lost and it can be restored back.`)) return;
    try { await api('POST', `/api/drawings/${drawingId}/snapshots/${s.id}/restore`); await load(); toast('Version restored'); } catch (e) { setError((e as Error).message); }
  };

  return (
    <Modal title="History" onClose={onClose} wide>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="history-cols">
        <section>
          <div className="row"><h3>Versions</h3><span className="spacer" />{canEdit && <button onClick={snapshot}>Save version</button>}</div>
          <p className="muted small">Saved automatically every 100 edits or 10 minutes of editing.</p>
          <ul className="plain-list versions">
            {snaps.map((s) => (
              <li key={s.id}>
                <button className="link" onClick={() => setPreview(preview === s.id ? null : s.id)}>{s.label || time(s.createdAt)}</button>
                <span className="muted small">{s.label ? time(s.createdAt) + ' · ' : ''}{s.username ?? 'automatic'}</span>
                {canEdit && <button className="link" onClick={() => restore(s)}>Restore</button>}
                {preview === s.id && <img className="snap-preview" alt="" src={`/api/drawings/${drawingId}/snapshots/${s.id}/png`} />}
              </li>
            ))}
            {!snaps.length && <li className="muted">No versions yet.</li>}
          </ul>
        </section>
        <section>
          <h3>Edit log</h3>
          <table className="table log" data-testid="edit-log">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Where</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td title={e.offline ? `Made offline at ${time(e.clientTime)}, synced ${time(e.serverTime)}` : undefined}>
                    {time(e.offline ? e.clientTime : e.serverTime)}{e.offline ? <span className="badge small">offline</span> : null}
                  </td>
                  <td>{e.username ?? '—'}</td>
                  <td>{e.tool}{e.pixelCount ? ` · ${e.pixelCount} px` : ''}{e.structural ? ' · structure' : ''}</td>
                  <td>{e.layerId ? layerName(e.layerId) : ''}{e.x0 !== null ? ` (${e.x0},${e.y0})–(${e.x1},${e.y1})` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {more && <button onClick={() => load(entries[entries.length - 1]?.id)}>Load older</button>}
        </section>
      </div>
    </Modal>
  );
}
