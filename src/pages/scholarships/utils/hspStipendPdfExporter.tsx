import React from 'react';
import { createRoot } from 'react-dom/client';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { toPng } from 'html-to-image';
import { Institution, Student } from '../../../types';
import { HspStipendApplication } from '../hsp/hspTypes';
import { HspStipendFormDocument } from '../components/HspStipendFormDocument';
import { HspStipendRegisterDocument } from '../components/HspStipendRegisterDocument';
import { savePdfSafely } from './revenueScholarshipPdfExporter';

async function waitForFontsAndImages(element: HTMLElement): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore
    }
  }

  const images = Array.from(element.querySelectorAll('img'));
  if (images.length === 0) return;

  await Promise.all(
    images.map((img) => {
      if (img.complete && img.naturalHeight !== 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
        setTimeout(resolve, 2500);
      });
    })
  );
}

async function captureElementToPng(el: HTMLElement, widthPx: number, heightPx: number): Promise<string> {
  try {
    return await toPng(el, {
      pixelRatio: 2.0,
      backgroundColor: '#ffffff',
      cacheBust: true,
      width: widthPx,
      height: heightPx,
    });
  } catch {
    const canvas = await html2canvas(el, {
      scale: 2.0,
      useCORS: true,
      backgroundColor: '#ffffff',
      logging: false,
      width: widthPx,
      height: heightPx,
    });
    return canvas.toDataURL('image/png', 1.0);
  }
}

/**
 * Generates and downloads a true 5-page A4 Portrait PDF of the official PMEAT HSP application form.
 * Uses local Bengali fonts (Noto Serif Bengali / Kalpurush / SolaimanLipi) and zero external image requests.
 */
export async function downloadHspStipendFivePagePdf(
  application: HspStipendApplication,
  student?: Student,
  institution?: Institution
): Promise<boolean> {
  const container = document.createElement('div');
  container.id = 'hsp-stipend-5page-pdf-sandbox';
  container.style.position = 'fixed';
  container.style.top = '0';
  container.style.left = '-10000px';
  container.style.width = '794px';
  container.style.zIndex = '-99999';
  container.style.pointerEvents = 'none';
  container.style.backgroundColor = '#ffffff';
  document.body.appendChild(container);

  const root = createRoot(container);

  try {
    await new Promise<void>((resolve) => {
      root.render(
        <HspStipendFormDocument
          application={application}
          student={student}
          institution={institution}
        />
      );
      setTimeout(resolve, 450);
    });

    await waitForFontsAndImages(container);

    const pageElements = Array.from(
      container.querySelectorAll<HTMLElement>('[data-hsp-page]')
    );
    if (pageElements.length === 0) {
      throw new Error('আবেদন ফরমের পৃষ্ঠা রেন্ডার করা যায়নি।');
    }

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const a4W = 210;
    const a4H = 297;

    for (let i = 0; i < pageElements.length; i++) {
      const pageEl = pageElements[i];
      const measuredH = Math.max(1123, pageEl.scrollHeight);
      const pngData = await captureElementToPng(pageEl, 794, measuredH);

      if (i > 0) {
        pdf.addPage('a4', 'portrait');
      }

      // Preserve aspect ratio cleanly inside A4 so nothing crops even on long addresses/names
      const scale = Math.min(a4W / 794, a4H / measuredH);
      const drawW = 794 * scale;
      const drawH = measuredH * scale;
      const offsetX = (a4W - drawW) / 2;
      pdf.addImage(pngData, 'PNG', offsetX, 0, drawW, drawH, undefined, 'FAST');
    }

    const sInfo = application.finalizedSnapshot?.studentInfo || application.studentInfo;
    const cleanName = (sInfo.nameEn || sInfo.nameBn || 'student').replace(/[^\w\u0980-\u09FF]+/g, '_');
    const filename = `HSP_Application_5Page_${cleanName}_${application.admissionSession || '2026'}.pdf`;

    return await savePdfSafely(pdf, filename);
  } finally {
    try {
      root.unmount();
    } catch {
      // ignore
    }
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  }
}

/**
 * Downloads the Institutional HSP Stipend Master Register (A4 Landscape).
 */
export async function downloadHspStipendRegisterPdf(
  applications: HspStipendApplication[],
  institution: Institution
): Promise<boolean> {
  const container = document.createElement('div');
  container.id = 'hsp-stipend-register-pdf-sandbox';
  container.style.position = 'fixed';
  container.style.top = '0';
  container.style.left = '-10000px';
  container.style.width = '1123px';
  container.style.zIndex = '-99999';
  container.style.pointerEvents = 'none';
  container.style.backgroundColor = '#ffffff';
  document.body.appendChild(container);

  const root = createRoot(container);

  try {
    await new Promise<void>((resolve) => {
      root.render(
        <HspStipendRegisterDocument
          applications={applications}
          institution={institution}
        />
      );
      setTimeout(resolve, 450);
    });

    await waitForFontsAndImages(container);

    const targetEl = container.firstElementChild as HTMLElement;
    if (!targetEl) throw new Error('রেজিস্টার রেন্ডার করা যায়নি।');

    const measuredH = Math.max(794, targetEl.scrollHeight);
    const pngData = await captureElementToPng(targetEl, 1123, measuredH);

    const pdf = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const a4W = 297;
    const a4H = 210;
    const scale = Math.min(a4W / 1123, a4H / measuredH);
    const drawW = 1123 * scale;
    const drawH = measuredH * scale;
    pdf.addImage(pngData, 'PNG', (a4W - drawW) / 2, 0, drawW, drawH, undefined, 'FAST');

    const session = applications[0]?.admissionSession || '2026';
    return await savePdfSafely(pdf, `HSP_Stipend_Register_${session}.pdf`);
  } finally {
    try {
      root.unmount();
    } catch {
      // ignore
    }
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  }
}
