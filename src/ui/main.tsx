import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, loadTheme } from './themes';
import './style.css';
import './assets.css';
import './ps-layers-list.css';
import './timeline.css';
import './timeline-window.css';
import './page-frame.css';
import './effects.css';
import './page-canvas.css';
import './page-tools.css';
import './shortcut-settings.css';
import './audio-mixer.css';
import './page-flow-nav.css';
import './page-text-style.css';
import './page-transition.css';

applyTheme(loadTheme());
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
