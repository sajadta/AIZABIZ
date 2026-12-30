import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installTerminalAuthFetch } from './utils/terminalAuth';
import './index.css';

installTerminalAuthFetch();

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      const key = 'aizabiz_preload_reload_at';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 10000) {
        window.sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });
}

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Missing #root element. Check index.html before starting the application.');
}

try {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
} catch (err) {
  console.error('Fatal mount error:', err);
  const message = err instanceof Error ? err.message : 'Unexpected startup error';
  const wrap = document.createElement('div');
  wrap.style.cssText =
    'min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#070a12;color:#f8fafc;padding:24px;text-align:center;font-family:system-ui,-apple-system,sans-serif;';
  const title = document.createElement('h2');
  title.textContent = 'AIZABIZ PRO — Startup Error';
  title.style.cssText = 'font-size:18px;font-weight:800;margin:0 0 8px;';
  const desc = document.createElement('p');
  desc.textContent = message;
  desc.style.cssText = 'font-size:13px;color:#94a3b8;max-width:380px;margin:0 0 16px;';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Reload App';
  btn.style.cssText =
    'padding:10px 18px;border-radius:12px;border:none;background:#10b981;color:#052e16;font-weight:800;cursor:pointer;';
  btn.onclick = () => window.location.reload();
  wrap.appendChild(title);
  wrap.appendChild(desc);
  wrap.appendChild(btn);
  rootElement.replaceChildren(wrap);
}
