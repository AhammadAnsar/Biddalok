import { BengaliFontFamily, EnglishFontFamily } from '../types';

interface GoogleFontConfig {
  family: string;
  weights: string;
}

const GOOGLE_FONT_MAP: Record<string, GoogleFontConfig> = {
  'Hind Siliguri': { family: 'Hind+Siliguri', weights: ':wght@400;500;600;700' },
  'Noto Sans Bengali': { family: 'Noto+Sans+Bengali', weights: ':wght@400;600;700' },
  'Noto Serif Bengali': { family: 'Noto+Serif+Bengali', weights: ':wght@400;600;700' },
  'Tiro Bangla': { family: 'Tiro+Bangla', weights: ':ital@0;1' },
  'Inter': { family: 'Inter', weights: ':wght@400;500;600;700' },
  'Roboto': { family: 'Roboto', weights: ':wght@400;500;700' },
  'Plus Jakarta Sans': { family: 'Plus+Jakarta+Sans', weights: ':wght@400;500;600;700' },
  'Merriweather': { family: 'Merriweather', weights: ':wght@400;700' },
  'Playfair Display': { family: 'Playfair+Display', weights: ':wght@400;600;700' }
};

/**
 * Universal System Font Orchestrator
 * Applies user-selected Bengali and English fonts to :root CSS variables,
 * sets font-smoothing, and dynamically loads Google WebFonts if needed.
 */
export function applySystemFonts(
  bengaliFont: BengaliFontFamily,
  englishFont: EnglishFontFamily,
  enableFontSmooth: boolean = true
): void {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;

  // 1. Set CSS Custom Properties for immediate typography inheritance
  const bnStack = `"${bengaliFont}", 'Kalpurush', 'SolaimanLipi', sans-serif`;
  const enStack = `"${englishFont}", 'Inter', sans-serif`;

  root.style.setProperty('--font-bengali', bnStack);
  root.style.setProperty('--font-english', enStack);

  // 2. Set font smoothing
  if (enableFontSmooth) {
    root.style.setProperty('-webkit-font-smoothing', 'antialiased');
    root.style.setProperty('-moz-osx-font-smoothing', 'grayscale');
  } else {
    root.style.removeProperty('-webkit-font-smoothing');
    root.style.removeProperty('-moz-osx-font-smoothing');
  }

  // 3. Dynamically load Google Webfonts if online and needed
  const requiredGoogleFonts: string[] = [];
  if (GOOGLE_FONT_MAP[bengaliFont]) {
    const cfg = GOOGLE_FONT_MAP[bengaliFont];
    requiredGoogleFonts.push(`family=${cfg.family}${cfg.weights}`);
  }
  if (GOOGLE_FONT_MAP[englishFont]) {
    const cfg = GOOGLE_FONT_MAP[englishFont];
    requiredGoogleFonts.push(`family=${cfg.family}${cfg.weights}`);
  }

  const existingLink = document.getElementById('biddalok-dynamic-google-fonts') as HTMLLinkElement | null;

  if (requiredGoogleFonts.length > 0) {
    const fontQuery = requiredGoogleFonts.join('&');
    const href = `https://fonts.googleapis.com/css2?${fontQuery}&display=swap`;

    if (existingLink) {
      if (existingLink.href !== href) {
        existingLink.href = href;
      }
    } else {
      const link = document.createElement('link');
      link.id = 'biddalok-dynamic-google-fonts';
      link.rel = 'stylesheet';
      link.href = href;
      document.head.appendChild(link);
    }
  } else if (existingLink) {
    existingLink.remove();
  }
}
