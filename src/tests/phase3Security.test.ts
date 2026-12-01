import path from 'path';
import { describe, it, expect } from 'vitest';
import {
  validateFilename,
  validateMimeType,
  validateMagicBytes,
  scanForMaliciousPayloads,
  isPathContained,
  sanitizeEntityId,
} from '../security/uploadGuard';
import { validatePassword } from '../security/passwordPolicy';
import { isOriginTrusted } from '../security/serverSecurity';

describe('Phase 03 Security Controls', () => {
  describe('uploadGuard: path containment', () => {
    const baseDir = path.resolve('Media/Students');

    it('allows files strictly inside the allowed parent directory', () => {
      const safeFile = path.join(baseDir, 'STD001', 'photo.png');
      expect(isPathContained(safeFile, baseDir)).toBe(true);
    });

    it('blocks parent directory traversal and sibling directory escape', () => {
      const parentEscape = path.resolve(baseDir, '..');
      const siblingEscape = path.resolve(baseDir, '..', 'Staff', 'secret.png');
      expect(isPathContained(parentEscape, baseDir)).toBe(false);
      expect(isPathContained(siblingEscape, baseDir)).toBe(false);
    });
  });

  describe('uploadGuard: filename, MIME, magic bytes, and payload heuristics', () => {
    it('rejects disallowed extensions and traversal filenames', () => {
      expect(validateFilename('shell.php').valid).toBe(false);
      expect(validateFilename('.hidden.png').valid).toBe(false);
      expect(validateFilename('photo.png').valid).toBe(true);
    });

    it('enforces MIME-to-extension matching', () => {
      expect(validateMimeType('image/png', '.png')).toBe(true);
      expect(validateMimeType('image/png', '.pdf')).toBe(false);
      expect(validateMimeType('text/html', '.html')).toBe(false);
    });

    it('validates real PNG, JPEG, PDF, and WebP magic bytes and rejects spoofed files', () => {
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
      const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
      const pdfBytes = Buffer.from('%PDF-1.7\n');
      const webpBytes = Buffer.from('RIFF\x24\x00\x00\x00WEBP');
      const spoofedBytes = Buffer.from('<script>alert(1)</script>');

      expect(validateMagicBytes(pngBytes, '.png')).toBe(true);
      expect(validateMagicBytes(jpegBytes, '.jpg')).toBe(true);
      expect(validateMagicBytes(pdfBytes, '.pdf')).toBe(true);
      expect(validateMagicBytes(webpBytes, '.webp')).toBe(true);
      expect(validateMagicBytes(spoofedBytes, '.png')).toBe(false);
      expect(validateMagicBytes(pngBytes, '.pdf')).toBe(false);
    });

    it('detects embedded script or PHP payloads', () => {
      const cleanPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
      const polyglotPng = Buffer.concat([cleanPng, Buffer.from('<script>alert(1)</script>')]);

      expect(scanForMaliciousPayloads(cleanPng).clean).toBe(true);
      expect(scanForMaliciousPayloads(polyglotPng).clean).toBe(false);
    });

    it('sanitizes entity IDs to prevent path injection', () => {
      expect(sanitizeEntityId('../../etc/passwd')).toBe('etcpasswd');
      expect(sanitizeEntityId('STD_2026-001')).toBe('STD_2026-001');
    });
  });

  describe('passwordPolicy & serverSecurity', () => {
    it('rejects weak/banned passwords and accepts strong passphrases', () => {
      expect(validatePassword('admin123').valid).toBe(false);
      expect(validatePassword('short').valid).toBe(false);
      expect(validatePassword('Padma-Meghna-Shikkha-2026').valid).toBe(true);
    });

    it('accepts only explicitly trusted origins', () => {
      expect(isOriginTrusted('http://localhost:3000')).toBe(true);
      expect(isOriginTrusted('http://127.0.0.1:3000')).toBe(true);
      expect(isOriginTrusted('https://evil.example.com')).toBe(false);
    });
  });
});