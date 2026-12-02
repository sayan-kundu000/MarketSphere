import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { logger } from './logger.js';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const requestId = req.requestId ?? 'unknown';

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      ok: false,
      requestId,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      ok: false,
      requestId,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request input',
        details: err.flatten(),
      },
    });
    return;
  }

  // Handle Multer errors cleanly without exposing stack traces
  if (typeof err === 'object' && err !== null && 'code' in err && (err as { name?: string }).name === 'MulterError') {
    const mErr = err as { code: string; message: string };
    res.status(400).json({
      ok: false,
      requestId,
      error: {
        code: `UPLOAD_${mErr.code}`,
        message: mErr.message,
      },
    });
    return;
  }

  logger.error({ err, requestId, path: req.originalUrl }, 'Unhandled API error');
  res.status(500).json({
    ok: false,
    requestId,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred while processing the request',
    },
  });
}
