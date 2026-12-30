import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';

// Fork (docs/web-app.md, Theme): apply the saved theme before the first render, so a
// light-theme user never sees a dark flash. The colours come from theme/vite-plugin-theme.mjs.
try {
  if (localStorage.getItem('pfm.theme') === 'light') document.documentElement.dataset.theme = 'light';
} catch (_) { /* storage blocked: dark theme */ }

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
