import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

// Skip PWA Service Worker registration inside Tauri desktop EXE (WebView2)
const isTauri =
  typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

if (typeof window !== 'undefined' && !isTauri) {
  registerSW({immediate: true});
}

createRoot(document.getElementById('root')!).render(<App />);
