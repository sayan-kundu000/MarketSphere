import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { authenticate } from '../middleware/auth.js';

export const storageRouter = Router();

const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.csv']);
const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'text/csv', 'application/csv', 'text/plain']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

function hasValidMagicBytes(ext: string, buf: Buffer): boolean {
  if (ext === '.png') {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.webp') {
    return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (ext === '.csv') {
    // Reject binary executables/scripts masquerading as CSV
    const sample = buf.subarray(0, Math.min(buf.length, 512));
    return !sample.includes(0x00);
  }
  return false;
}

storageRouter.post(
  '/upload',
  authenticate,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const file = req.file;
    if (!file) {
      throw new AppError(400, 'FILE_REQUIRED', 'No file provided in multipart field "file"');
    }

    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MIMES.has(file.mimetype)) {
      throw new AppError(
        400,
        'UNSUPPORTED_FILE_TYPE',
        'Only PNG, JPEG, WEBP images and CSV feeds are permitted (SVG/HTML/executable uploads blocked)'
      );
    }

    if (!hasValidMagicBytes(ext, file.buffer)) {
      throw new AppError(400, 'INVALID_FILE_SIGNATURE', 'Uploaded file content does not match declared file type');
    }

    const safeName = `${uuidv4()}${ext}`;
    await fs.mkdir(config.storageLocalDir, { recursive: true });
    const dest = path.join(config.storageLocalDir, safeName);
    await fs.writeFile(dest, file.buffer);

    res.status(201).json({
      ok: true,
      requestId: req.requestId,
      data: {
        fileName: safeName,
        originalName: path.basename(file.originalname),
        sizeBytes: file.size,
        mimeType: file.mimetype,
        url: `/uploads/${safeName}`,
      },
    });
  })
);
