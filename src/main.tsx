import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import LandingPage from './LandingPage';
import './beui.css';
import './dialog-layout.css';

const workspace = window.location.pathname === '/app' || window.location.pathname.startsWith('/app/');
const UniversalWorkspace = lazy(() => import('./UniversalWorkspace'));
// Keep previously shared links usable without mounting a second application.
if (window.location.pathname === '/app/gmtrade') {
  window.history.replaceState(null, '', `/app${window.location.search}${window.location.hash}`);
}
const Workspace = UniversalWorkspace;
document.title = workspace ? 'ExitGuard — Universal perp management.' : 'ExitGuard — Your perps. One workspace.';
document.querySelector('meta[name="theme-color"]')?.setAttribute('content', workspace ? '#0d0d11' : '#181819');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{workspace ? <Suspense fallback={<div className="workspace-loading" role="status">Opening your workspace…</div>}><Workspace /></Suspense> : <LandingPage />}</React.StrictMode>,
);
