import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installTerminalAuthFetch } from './utils/terminalAuth';
import './index.css';

installTerminalAuthFetch();

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Missing #root element. Check index.html before starting the application.');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
