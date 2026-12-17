import { useEffect, useRef, useState } from 'react';

export type MenuItem = { label: string; key?: string; run: () => void; disabled?: boolean } | '-';
export interface Menu { label: string; items: MenuItem[] }

export function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open === null) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="menubar" ref={ref} role="menubar">
      {menus.map((m, i) => (
        <div key={m.label} className="menu">
          <button
            className={open === i ? 'active' : ''}
            onClick={() => setOpen(open === i ? null : i)}
            onPointerEnter={() => open !== null && setOpen(i)}
            aria-haspopup="menu"
            aria-expanded={open === i}
          >
            {m.label}
          </button>
          {open === i && (
            <ul className="menu-list" role="menu">
              {m.items.map((it, j) => it === '-' ? <li key={j} className="sep" role="separator" /> : (
                <li key={j} role="none">
                  <button role="menuitem" disabled={it.disabled} onClick={() => { setOpen(null); it.run(); }}>
                    <span>{it.label}</span>
                    {it.key && <kbd>{it.key}</kbd>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
