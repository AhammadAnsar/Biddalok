import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import { MobileQrScannerPage } from './pages/attendance/MobileQrScannerPage';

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
