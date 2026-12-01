import 'dotenv/config';
import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { createServer as createViteServer, ViteDevServer } from 'vite';
import {
  validateOriginAndCsrf,
  applyRateLimit,
  requireApiPermission,
} from './src/security/serverSecurity';
import {
  validateFilename,
  validateMimeType,
  validateMagicBytes,
  isPathContained,
  sanitizeEntityId,
  scanForMaliciousPayloads,
  MAX_UPLOAD_SIZE_BYTES,
} from './src/security/uploadGuard';
import { recordSecurityEvent } from './src/security/auditLog';
import apiRouter from './src/server/routes/api';

const isProd = process.env.NODE_ENV === 'production';
const projectRoot = process.cwd();

// Environment & Network Configuration
// Loopback (127.0.0.1) is enforced by default. LAN exposure (0.0.0.0) is only enabled if explicitly configured.
const isLanExplicitlyEnabled = process.env.BIDDALOK_ENABLE_LAN === 'true';
const isCloudContainer = Boolean(process.env.K_SERVICE || process.env.AIS_ENV);
const HOST = process.env.BIDDALOK_HOST || process.env.HOST || ((isLanExplicitlyEnabled || isCloudContainer) ? '0.0.0.0' : '127.0.0.1');
const PORT = parseInt(process.env.BIDDALOK_PORT || process.env.PORT || '3000');

if (isLanExplicitlyEnabled) {
  console.warn('[SECURITY NOTICE] LAN Access is ENABLED. Ensure firewall and strict password policy are configured.');
}

export const app = express();
app.set('trust proxy', 1);
let serverInstance: any = null;
let viteServer: ViteDevServer | null = null;

// Basic body parser with reasonable limits
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Global Security Middleware
// Mount rate limiting specifically on /api routes (with /api/health exempted inside or via path)
app.use('/api', (req, res, next) => {
  if (req.path === '/health') {
    return next();
  }
  return applyRateLimit(req, res, next);
});
app.use('/api', validateOriginAndCsrf);
const isPgSyncEnabled = process.env.BIDDALOK_ENABLE_PG_SYNC === 'true';
if (isPgSyncEnabled) {
  app.use('/api/pg', apiRouter);
} else {
  app.use('/api/pg', (_req: Request, res: Response) => {
    res.status(503).json({
      success: false,
      error: 'PostgreSQL sync API is disabled by default. Set BIDDALOK_ENABLE_PG_SYNC=true only for hardened self-hosted deployments.',
    });
  });
}
app.use('/Media', validateOriginAndCsrf);

// Media Storage Directories
const mediaDir = path.join(projectRoot, 'Media');
const studentsMediaDir = path.join(mediaDir, 'Students');
const staffMediaDir = path.join(mediaDir, 'Staff');
const committeeMediaDir = path.join(mediaDir, 'Committee');
const instMediaDir = path.join(mediaDir, 'Institution');

[studentsMediaDir, staffMediaDir, committeeMediaDir, instMediaDir].forEach(dir => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
});

// Use in-memory buffer storage so files are thoroughly scanned before writing to disk
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES, // 10MB
    files: 1,
  },
});

// 1. Health Status API
app.get('/api/health', (req: Request, res: Response) => {
  res.json({
    status: 'ok',
    host: HOST,
    port: PORT,
    lanEnabled: isLanExplicitlyEnabled,
    version: '1.1.0',
    timestamp: new Date().toISOString(),
  });
});

// 2. Scan for orphaned files (Super Admin / Reset Permission)
app.post(
  '/api/scan-orphaned-files',
  requireApiPermission('database:reset'),
  (req: Request, res: Response) => {
    try {
      const { validStudentIds } = req.body;
      if (!Array.isArray(validStudentIds)) {
        return res.status(400).json({ success: false, message: 'validStudentIds array is required' });
      }

      if (!fs.existsSync(studentsMediaDir)) {
        return res.json({ success: true, orphanedFolders: [], totalSize: 0 });
      }

      const orphanedFolders: { id: string; size: number; count: number }[] = [];
      let totalSize = 0;

      const folders = fs.readdirSync(studentsMediaDir);
      for (const folder of folders) {
        const folderPath = path.join(studentsMediaDir, folder);
        if (!isPathContained(folderPath, studentsMediaDir)) continue;

        const stat = fs.statSync(folderPath);
        if (stat.isDirectory()) {
          if (!validStudentIds.includes(folder)) {
            let size = 0;
            let count = 0;
            const files = fs.readdirSync(folderPath);
            for (const file of files) {
              const filePath = path.join(folderPath, file);
              if (isPathContained(filePath, folderPath)) {
                const fileStat = fs.statSync(filePath);
                if (fileStat.isFile()) {
                  size += fileStat.size;
                  count++;
                }
              }
            }
            orphanedFolders.push({ id: folder, size, count });
            totalSize += size;
          }
        }
      }

      recordSecurityEvent({
        eventType: 'ORPHAN_SCAN',
        severity: 'LOW',
        details: { orphanedCount: orphanedFolders.length, totalSize },
      });

      res.json({ success: true, orphanedFolders, totalSize });
    } catch (error: any) {
      console.error('Scan Error:', error);
      res.status(500).json({ success: false, message: 'Server error during scan' });
    }
  }
);

// 3. Delete orphaned files (Super Admin / Reset Permission)
app.post(
  '/api/delete-orphaned-files',
  requireApiPermission('database:reset'),
  (req: Request, res: Response) => {
    try {
      const { orphanedIds } = req.body;
      if (!Array.isArray(orphanedIds)) {
        return res.status(400).json({ success: false, message: 'orphanedIds array is required' });
      }

      let deletedFoldersCount = 0;
      let deletedFilesCount = 0;

      for (const id of orphanedIds) {
        const safeId = sanitizeEntityId(id);
        if (!safeId) continue;

        const folderPath = path.join(studentsMediaDir, safeId);
        if (!isPathContained(folderPath, studentsMediaDir)) {
          recordSecurityEvent({
            eventType: 'PATH_TRAVERSAL_BLOCKED',
            severity: 'HIGH',
            details: { action: 'delete-orphaned-files', folderPath },
          });
          continue;
        }

        if (fs.existsSync(folderPath)) {
          const files = fs.readdirSync(folderPath);
          for (const file of files) {
            const filePath = path.join(folderPath, file);
            if (isPathContained(filePath, folderPath)) {
              fs.unlinkSync(filePath);
              deletedFilesCount++;
            }
          }
          fs.rmdirSync(folderPath);
          deletedFoldersCount++;
        }
      }

      recordSecurityEvent({
        eventType: 'ORPHAN_DELETE',
        severity: 'MEDIUM',
        details: { deletedFoldersCount, deletedFilesCount },
      });

      res.json({
        success: true,
        message: `Deleted ${deletedFoldersCount} folders and ${deletedFilesCount} files.`,
      });
    } catch (error: any) {
      console.error('Delete Error:', error);
      res.status(500).json({ success: false, message: 'Server error during deletion' });
    }
  }
);

// 4. File Upload API with Defense-in-Depth Validation (Requires media:upload permission)
app.post(
  '/api/upload-document',
  requireApiPermission('media:upload'),
  upload.single('file'),
  (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    const type = (req.body.type || 'student').toLowerCase();
    const rawDocType = req.body.docType || 'Document';
    const rawEntityId = req.body.id || req.body.studentId || req.body.staffId || req.body.memberId || '';

    // Filename validation & extension check
    const filenameValidation = validateFilename(req.file.originalname);
    if (!filenameValidation.valid || !filenameValidation.sanitizedFilename) {
      recordSecurityEvent({
        eventType: 'MALICIOUS_UPLOAD_BLOCKED',
        severity: 'HIGH',
        details: { error: filenameValidation.error, originalname: req.file.originalname },
      });
      return res.status(400).json({ success: false, message: filenameValidation.error });
    }

    const ext = path.extname(filenameValidation.sanitizedFilename).toLowerCase();

    // MIME type allowlist check
    if (!validateMimeType(req.file.mimetype, ext)) {
      recordSecurityEvent({
        eventType: 'MALICIOUS_UPLOAD_BLOCKED',
        severity: 'HIGH',
        details: { error: 'MIME type mismatch or disallowed', mimetype: req.file.mimetype, ext },
      });
      return res.status(400).json({ success: false, message: 'MIME type does not match file extension or is not allowed.' });
    }

    // Magic bytes verification (file signature)
    if (!validateMagicBytes(req.file.buffer, ext)) {
      recordSecurityEvent({
        eventType: 'MALICIOUS_UPLOAD_BLOCKED',
        severity: 'HIGH',
        details: { error: 'Magic bytes mismatch (file spoofing detected)', ext },
      });
      return res.status(400).json({ success: false, message: 'File contents do not match the expected file signature.' });
    }

    // Malware heuristic scan
    const scanResult = scanForMaliciousPayloads(req.file.buffer);
    if (!scanResult.clean) {
      recordSecurityEvent({
        eventType: 'MALWARE_DETECTED',
        severity: 'CRITICAL',
        details: { reason: scanResult.reason },
      });
      return res.status(400).json({ success: false, message: 'Upload rejected: Security heuristic scan failed.' });
    }

    const safeDocType = sanitizeEntityId(rawDocType) || 'Doc';
    const safeEntityId = sanitizeEntityId(rawEntityId);

    let targetDir = studentsMediaDir;
    let folderCategory = 'Students';
    let safeFilename = '';

    if (type === 'institution') {
      targetDir = instMediaDir;
      folderCategory = 'Institution';
      safeFilename = `${safeDocType}${ext}`;
    } else {
      if (type === 'staff' || type === 'teacher') {
        targetDir = staffMediaDir;
        folderCategory = 'Staff';
      } else if (type === 'committee' || type === 'managing_committee') {
        targetDir = committeeMediaDir;
        folderCategory = 'Committee';
      } else {
        targetDir = studentsMediaDir;
        folderCategory = 'Students';
      }

      if (!safeEntityId) {
        return res.status(400).json({ success: false, message: 'Valid entity ID is required for non-institution uploads.' });
      }

      targetDir = path.join(targetDir, safeEntityId);
      safeFilename = `${safeEntityId}_${safeDocType}${ext}`;
    }

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const finalFilePath = path.join(targetDir, safeFilename);

    // Path containment assertion
    if (!isPathContained(finalFilePath, mediaDir)) {
      recordSecurityEvent({
        eventType: 'PATH_TRAVERSAL_BLOCKED',
        severity: 'CRITICAL',
        details: { finalFilePath, mediaDir },
      });
      return res.status(403).json({ success: false, message: 'Path traversal detected.' });
    }

    // Write file securely to disk
    fs.writeFileSync(finalFilePath, req.file.buffer);

    const relativeUrl = type === 'institution'
      ? `/Media/Institution/${safeFilename}`
      : `/Media/${folderCategory}/${safeEntityId}/${safeFilename}`;

    recordSecurityEvent({
      eventType: 'FILE_UPLOADED',
      severity: 'LOW',
      details: { relativeUrl, size: req.file.buffer.length },
    });

    res.json({
      success: true,
      message: 'File uploaded successfully',
      filepath: relativeUrl,
    });
  } catch (error: any) {
    console.error('Upload Error:', error);
    res.status(500).json({ success: false, message: 'Server error during upload' });
  }
});

// 5. Path-Contained Media Serving (Guarded against Traversal)
app.get('/Media/Institution/:filename', (req: Request, res: Response) => {
  const filename = req.params.filename;
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return res.status(403).json({ success: false, message: 'Invalid media path' });
  }

  const filePath = path.join(instMediaDir, filename);
  if (!isPathContained(filePath, instMediaDir) || !fs.existsSync(filePath)) {
    return res.status(404).json({ success: false, message: 'Media file not found' });
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(filePath);
});

app.get('/Media/:category/:entityId/:filename', requireApiPermission('media:read'), (req: Request, res: Response) => {
  const { category, entityId, filename } = req.params;

  if (
    !category || !entityId || !filename ||
    category.includes('..') || entityId.includes('..') || filename.includes('..')
  ) {
    return res.status(403).json({ success: false, message: 'Invalid media path' });
  }

  const safeCategory = sanitizeEntityId(category);
  const safeEntityId = sanitizeEntityId(entityId);
  const safeFilename = path.basename(filename);

  const filePath = path.join(mediaDir, safeCategory, safeEntityId, safeFilename);
  if (!isPathContained(filePath, mediaDir) || !fs.existsSync(filePath)) {
    return res.status(404).json({ success: false, message: 'Media file not found' });
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(filePath);
});

// 6. Vite / Static Frontend Handling
export async function setupFrontendMiddleware() {
  if (!isProd) {
    viteServer = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(viteServer.middlewares);
  } else {
    const distPath = path.join(projectRoot, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }
}

// 7. Deterministic Server Lifecycle Management
export async function startServer(port = PORT, host = '127.0.0.1'): Promise<any> {
  await setupFrontendMiddleware();

  return new Promise((resolve, reject) => {
    serverInstance = app.listen(port, host, () => {
      console.log(`[Biddalok Server] Running on http://${host}:${port}`);
      resolve(serverInstance);
    });

    serverInstance.on('error', (err: any) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[Biddalok Server] Port ${port} is already in use by another process.`);
      } else {
        console.error('[Biddalok Server] Startup error:', err);
      }
      reject(err);
    });
  });
}

export async function stopServer(): Promise<void> {
  if (viteServer) {
    await viteServer.close();
    viteServer = null;
  }
  if (serverInstance) {
    await new Promise<void>((resolve) => {
      serverInstance.close(() => resolve());
    });
    serverInstance = null;
  }
}

// Graceful process termination hooks
process.on('SIGTERM', async () => {
  await stopServer();
  process.exit(0);
});

process.on('SIGINT', async () => {
  await stopServer();
  process.exit(0);
});

// Self-start if invoked directly
if (process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    console.error('Server failed to start:', err);
  });
}
