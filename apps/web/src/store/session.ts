import { create } from 'zustand';
import { api, ApiError, User } from '../net/api';
import { setNamespace, useLibrary } from './library';

export type SessionStatus = 'loading' | 'anon' | 'guest' | 'user';

interface SessionState {
  status: SessionStatus;
  user: User | null;
  /** True while the server is reachable (best effort; the sync layer updates it). */
  online: boolean;
  init: () => Promise<void>;
  signedIn: (user: User) => void;
  continueAsGuest: () => void;
  signOut: () => Promise<void>;
  setOnline: (online: boolean) => void;
  /** Called when the server says our session is gone (e.g. revoked elsewhere). */
  sessionLost: () => void;
}

const CACHED_USER = 'pp-user';
const MODE = 'pp-mode';

function enter(status: SessionStatus, user: User | null) {
  setNamespace(user ? `u-${user.id}` : 'guest');
  useLibrary.setState({ loaded: false, pulled: false, projects: [], folders: [], drawings: [] });
  void useLibrary.getState().refresh();
  return { status, user };
}

export const useSession = create<SessionState>((set, get) => ({
  status: 'loading',
  user: null,
  online: navigator.onLine,

  init: async () => {
    if (localStorage.getItem(MODE) === 'guest') return set(enter('guest', null));
    try {
      const { user } = await api<{ user: User }>('GET', '/api/auth/me');
      if (!user?.id) throw new ApiError(0, 'Unexpected answer from the server.');
      localStorage.setItem(CACHED_USER, JSON.stringify(user));
      set({ ...enter('user', user), online: true });
    } catch (e) {
      const cached = localStorage.getItem(CACHED_USER);
      if ((e as ApiError).offline && cached) {
        // offline start: keep working with this account's local data; sync resumes when back online
        set({ ...enter('user', JSON.parse(cached) as User), online: false });
      } else {
        if (!(e as ApiError).offline) localStorage.removeItem(CACHED_USER);
        set({ ...enter('anon', null), online: !(e as ApiError).offline });
      }
    }
  },

  signedIn: (user) => {
    localStorage.removeItem(MODE);
    localStorage.setItem(CACHED_USER, JSON.stringify(user));
    set({ ...enter('user', user), online: true });
  },

  continueAsGuest: () => {
    localStorage.setItem(MODE, 'guest');
    set(enter('guest', null));
  },

  signOut: async () => {
    if (get().status === 'user') await api('POST', '/api/auth/logout').catch(() => undefined);
    localStorage.removeItem(MODE);
    localStorage.removeItem(CACHED_USER);
    set(enter('anon', null));
  },

  setOnline: (online) => { if (get().online !== online) set({ online }); },

  sessionLost: () => {
    localStorage.removeItem(CACHED_USER);
    set(enter('anon', null));
  },
}));
