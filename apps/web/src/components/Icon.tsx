import type { ReactElement } from 'react';

/** Built-in line icons (no emoji/font dependency, so they render the same everywhere). */
const P = {
  pencil: <><path d="M4 20l1.2-4.8L15.5 4.9a2 2 0 0 1 2.8 0l.8.8a2 2 0 0 1 0 2.8L8.8 18.8z" /><path d="M13.5 7l3.5 3.5" /></>,
  eraser: <><path d="M3.5 15.5l9-9a2 2 0 0 1 2.8 0l3.2 3.2a2 2 0 0 1 0 2.8L12 19H7z" /><path d="M8.5 10.5l5 5" /><path d="M12 19h8" /></>,
  bucket: <><path d="M4.5 11.5l7-7 7 7-6.3 6.3a1 1 0 0 1-1.4 0z" /><path d="M4.5 11.5h14" /><path d="M20 15.5s1.5 1.8 1.5 2.9a1.5 1.5 0 0 1-3 0c0-1.1 1.5-2.9 1.5-2.9z" /></>,
  picker: <><path d="M14.5 5.5l4 4" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3l-2 2-3-3z" /><path d="M14.5 7.5L6 16v3h3l8.5-8.5" /></>,
  line: <path d="M5 19L19 5" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="0.5" />,
  ellipse: <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />,
  gradient: <><rect x="4" y="4" width="16" height="16" /><path d="M4 4h4v16H4z" fill="currentColor" /><path d="M8 4h4v16" fill="currentColor" fillOpacity=".55" stroke="none" /><path d="M12 4h4v16" fill="currentColor" fillOpacity=".2" stroke="none" /></>,
  shade: <><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /></>,
  dither: <g fill="currentColor" stroke="none">{[0, 1, 2, 3].flatMap((y) => [0, 1, 2, 3].filter((x) => (x + y) % 2 === 0).map((x) => <rect key={`${x}${y}`} x={4 + x * 4} y={4 + y * 4} width="4" height="4" />))}<rect x="4" y="4" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" /></g>,
  replace: <><path d="M4 8h14l-3-3" /><path d="M20 16H6l3 3" /></>,
  select: <rect x="4" y="5" width="16" height="14" strokeDasharray="3 2.4" />,
  lasso: <><path d="M7.5 17C4.6 15.9 3 14 3 11.5 3 7.4 7 4.5 12 4.5s9 2.9 9 7-4 7-9 7c-1.2 0-2.3-.2-3.3-.5" strokeDasharray="3 2.4" /><path d="M8 16.5c-.8 1.4-.6 2.8 1 3.5" /></>,
  wand: <><path d="M4 20L14.5 9.5" /><path d="M12.5 7.5l4 4" /><path d="M17 3v3M20.5 6.5h-3M15.5 4.5l-1-1M19.5 10.5l1 1M20 3l-1.5 1.5" /></>,
  move: <><path d="M12 3v18M3 12h18" /><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M4 4l16 16" /><path d="M9.9 5.8A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.3 7.3A16.4 16.4 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.5 9.5 0 0 0 4.4-1.1" /></>,
  lock: <><rect x="5" y="11" width="14" height="9" rx="1.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  unlock: <><rect x="5" y="11" width="14" height="9" rx="1.5" /><path d="M8 11V8a4 4 0 0 1 7.6-1.7" /></>,
  undo: <><path d="M9 14L4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>,
  redo: <><path d="M15 14l5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>,
  swap: <><path d="M7 4L3 8l4 4" /><path d="M3 8h13" /><path d="M17 12l4 4-4 4" /><path d="M21 16H8" /></>,
  flipH: <><path d="M12 3v18" strokeDasharray="2 2" /><path d="M9 6L3 18h6zM15 6l6 12h-6z" /></>,
  flipV: <><path d="M3 12h18" strokeDasharray="2 2" /><path d="M6 9L18 3v6zM6 15l12 6v-6z" /></>,
  rotate: <><path d="M20 11a8 8 0 1 1-2.3-5.7" /><path d="M20 4v5h-5" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  unlink: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /><path d="M4 4l16 16" /></>,
  download: <><path d="M12 4v11M7 10l5 5 5-5" /><path d="M5 20h14" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l3 3M14 9l2 2" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></>,
  shield: <><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /></>,
  cloud: <><path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9z" /></>,
  cloudOff: <><path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9z" /><path d="M4 4l16 16" /></>,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  device: <><rect x="6" y="3" width="12" height="18" rx="2" /><path d="M11 18h2" /></>,
  comment: <><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9h8M8 12h5" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2 20c0-3.5 3-5.5 7-5.5s7 2 7 5.5" /><path d="M15 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2.4.7 4 2.4 4 5.2" /></>,
  share: <><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6" /></>,
  heat: <><path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-3.5 2-5.5 1.5 1.5 1.5 3 1.5 3S13 8 12 3z" /></>,
  play: <><path d="M7 5l12 7-12 7z" fill="currentColor" /></>,
  pause: <><path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor" /></>,
  check: <><path d="M5 12l5 5 9-10" /></>,
  film: <><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  copy: <><rect x="8" y="8" width="12" height="12" rx="1.5" /><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" /></>,
  trash: <><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13" /><path d="M10 11v5M14 11v5" /></>,
  left: <path d="M15 5l-7 7 7 7" />,
  right: <path d="M9 5l7 7-7 7" />,
  prevFrame: <><path d="M6 5v14" /><path d="M18 5l-9 7 9 7z" /></>,
  nextFrame: <><path d="M18 5v14" /><path d="M6 5l9 7-9 7z" /></>,
  onion: <><circle cx="9" cy="12" r="6" strokeOpacity=".45" /><circle cx="15" cy="12" r="6" /></>,
  cube: <><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></>,
  hand: <path d="M8 12V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v6M17 12V9a1.5 1.5 0 0 1 3 0v5a7 7 0 0 1-7 7h-1a7 7 0 0 1-5.6-2.8L3.5 14.3a1.6 1.6 0 0 1 2.5-2L8 14.5" />,
  expand: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  isobox: <><path d="M12 7l9 4.5-9 4.5-9-4.5z" /><path d="M3 11.5v4L12 20l9-4.5v-4M12 16v4" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><circle cx="9" cy="10" r="1.8" /><path d="M20.5 16l-5-5-9 8.5" /></>,
  box: <><path d="M3.5 8l8.5-4.5L20.5 8v8L12 20.5 3.5 16z" /><path d="M3.5 8L12 12.5 20.5 8M12 12.5v8" /></>,
  template: <><rect x="4" y="4" width="16" height="16" rx="1.5" strokeDasharray="3 2.2" /><path d="M8 9h8M8 13h5" /></>,
} satisfies Record<string, ReactElement>;

export type IconName = keyof typeof P;

export function Icon({ name, size = 18, title }: { name: IconName; size?: number; title?: string }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}
      className="icon"
    >
      {title && <title>{title}</title>}
      {P[name]}
    </svg>
  );
}
