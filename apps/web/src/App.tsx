import { useEffect } from 'react';
import { usePath, navigate } from './router';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { SetupPage } from './pages/SetupPage';
import { ResetPage } from './pages/ResetPage';
import { PublicPage } from './pages/PublicPage';
import { AdminPage } from './pages/AdminPage';
import { ProjectBrowser } from './pages/ProjectBrowser';
import { EditorPage } from './editor/Editor';
import { PwaStatus, Toasts } from './components/Install';
import { useSettings } from './store/settings';
import { useSession } from './store/session';
import { onLaunchFiles, baseName } from './io/files';
import { useLibrary, createProject, importPxpAsDrawing, isDrawingFile, setFileHandle, pendingDocDrawings } from './store/library';
import { startMetaSync } from './sync/metaSync';
import { flushAllOutboxes } from './sync/docSync';

function useTheme() {
  const theme = useSettings((s) => s.theme);
  useEffect(() => {
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

export function App() {
  useTheme();
  const path = usePath();
  const status = useSession((s) => s.status);
  const userId = useSession((s) => s.user?.id);

  useEffect(() => { void useSession.getState().init(); }, []);

  // signed in: keep the local library in step with the server, and upload edits queued offline
  useEffect(() => {
    if (status !== 'user') return;
    return startMetaSync(() => void flushAllOutboxes(pendingDocDrawings));
  }, [status, userId]);

  // the installed PWA can be opened with .pxp and Aseprite files from the OS
  useEffect(() => {
    onLaunchFiles(async (files) => {
      const f = files.find((x) => isDrawingFile(x.name));
      if (!f) return;
      const session = useSession.getState();
      if (session.status === 'anon' || session.status === 'loading') session.continueAsGuest();
      await useLibrary.getState().refresh();
      const lib = useLibrary.getState();
      const last = localStorage.getItem('pp-last-project');
      const project = lib.projects.find((p) => p.id === last && p.role !== 'viewer') ?? lib.projects.find((p) => p.role !== 'viewer') ?? (await createProject('My first project'));
      const rec = await importPxpAsDrawing(project.id, null, new Uint8Array(await f.file.arrayBuffer()), baseName(f.name));
      if (f.handle && f.name.endsWith('.pxp')) await setFileHandle(rec.id, f.handle);
      navigate(`/app/d/${rec.id}`);
    });
  }, []);

  const inside = status === 'guest' || status === 'user';
  useEffect(() => {
    if (status === 'loading') return;
    if ((path.startsWith('/app') || path === '/admin') && !inside) navigate('/', true);
    else if (path === '/' && status === 'user') navigate('/app', true);
  }, [path, status, inside]);

  let page;
  const m = path.match(/^\/app\/d\/([\w-]+)$/);
  const share = path.match(/^\/s\/([\w-]+)$/);
  if (share) page = <PublicPage token={share[1]} />;
  else if (path === '/reset') page = <ResetPage />;
  else if (path === '/register') page = <RegisterPage />;
  else if (path === '/setup') page = <SetupPage />;
  else if ((path.startsWith('/app') || path === '/admin') && !inside) page = <div className="center-page muted">Loading…</div>;
  else if (path === '/admin') page = <AdminPage />;
  else if (m) page = <EditorPage id={m[1]} />;
  else if (path.startsWith('/app')) page = <ProjectBrowser />;
  else page = <LoginPage />;

  return (
    <>
      {page}
      <Toasts />
      <PwaStatus />
    </>
  );
}
