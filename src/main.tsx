import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ContextMenuProvider } from './components/contextMenu';
import './index.css';

if (import.meta.env.DEV) {
  document.title = '声裁（开发版）';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ContextMenuProvider silentBlankFallback>
      <App />
    </ContextMenuProvider>
  </React.StrictMode>
);
