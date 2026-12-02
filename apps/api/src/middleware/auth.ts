import type { Request, Response, NextFunction } from 'express';
import type { UserRole } from '@marketsphere/shared';
import { verifyAccessToken, type AccessTokenPayload } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { query } from '../db/pool.js';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      user?: AccessTokenPayload & { sellerId?: string | null };
      rawBody?: string;
    }
  }
}

export function authenticateOptional(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    next();
    return;
  }
  const token = header.slice(7).trim();
  try {
    req.user = verifyAccessToken(token);
  } catch {
    // Optional auth ignores expired/invalid token for public endpoints
  }
  next();
}

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication token is required'));
    return;
  }
  const token = header.slice(7).trim();
  try {
    req.user = verifyAccessToken(token);
    next();
  } catch {
    next(new AppError(401, 'INVALID_TOKEN', 'Access token is invalid or expired'));
  }
}

export function requireRoles(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action'));
      return;
    }
    next();
  };
}

export async function attachSellerContext(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    return;
  }
  if (req.user.role !== 'seller' && req.user.role !== 'admin') {
    next(new AppError(403, 'FORBIDDEN', 'Seller or admin role required'));
    return;
  }
  if (req.user.role === 'seller') {
    const res = await query<{ id: string; onboarding_status: string }>(
      'SELECT id, onboarding_status FROM sellers WHERE user_id = $1',
      [req.user.sub]
    );
    const seller = res.rows[0];
    if (!seller) {
      next(new AppError(403, 'SELLER_PROFILE_MISSING', 'Seller onboarding profile not found'));
      return;
    }
    req.user.sellerId = seller.id;
  }
  next();
}
