import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import { MobileQrScannerPage } from './pages/attendance/MobileQrScannerPage';

if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  (window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1')
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/mobile-scanner-sw.js', { scope: '/' })
      .catch(() => {
        // Non-fatal: scanner continues to work with IndexedDB even if SW cannot register on plain HTTP LAN
      });
  });
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <BrowserRouter>
        <MobileQrScannerPage />
      </BrowserRouter>
    </React.StrictMode>
  );
}
