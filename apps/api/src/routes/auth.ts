import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { registerSchema, loginSchema, type UserRole } from '@marketsphere/shared';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { AppError, asyncHandler } from '../lib/errors.js';
import { generateOpaqueToken, sha256, signAccessToken } from '../lib/crypto.js';
import { authenticate } from '../middleware/auth.js';
import { authRateLimiter } from '../middleware/rateLimit.js';

export const authRouter = Router();

async function issueTokens(
  userId: string,
  email: string,
  role: UserRole,
  fullName: string,
  familyId?: string
) {
  const accessToken = signAccessToken({ sub: userId, email, role, fullName });
  const rawRefresh = generateOpaqueToken();
  const refreshHash = sha256(rawRefresh);
  const fam = familyId ?? uuidv4();
  const expiresAt = new Date(Date.now() + config.jwtRefreshTtlDays * 86_400_000);

  await query(
    `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [userId, refreshHash, fam, expiresAt]
  );

  return { accessToken, refreshToken: rawRefresh, expiresAt: expiresAt.toISOString() };
}

authRouter.post(
  '/register',
  authRateLimiter,
  asyncHandler(async (req, res) => {
    const body = registerSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(body.password, 10);

    const created = await withTransaction(async (client) => {
      const exists = await client.query('SELECT id FROM users WHERE email = $1', [body.email]);
      if (exists.rowCount && exists.rowCount > 0) {
        throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
      }

      const userId = uuidv4();
      await client.query(
        `INSERT INTO users (id, email, password_hash, full_name, role)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, body.email, passwordHash, body.fullName, body.role]
      );

      let sellerId: string | null = null;
      if (body.role === 'seller') {
        const storeName = body.storeName ?? `${body.fullName}'s Store`;
        const slugBase = storeName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '');
        const slug = `${slugBase}-${userId.slice(0, 6)}`;
        sellerId = uuidv4();
        await client.query(
          `INSERT INTO sellers (id, user_id, store_name, slug, business_email, onboarding_status)
           VALUES ($1, $2, $3, $4, $5, 'pending')`,
          [sellerId, userId, storeName, slug, body.businessEmail ?? body.email]
        );
      }

      await client.query(
        `INSERT INTO audit_logs (actor_id, actor_role, action, entity_type, entity_id, request_id)
         VALUES ($1, $2, 'user.registered', 'user', $1, $3)`,
        [userId, body.role, req.requestId]
      );

      return { userId, sellerId };
    });

    const tokens = await issueTokens(created.userId, body.email, body.role, body.fullName);
    res.status(201).json({
      ok: true,
      requestId: req.requestId,
      data: {
        user: {
          id: created.userId,
          email: body.email,
          fullName: body.fullName,
          role: body.role,
          sellerId: created.sellerId,
        },
        ...tokens,
      },
    });
  })
);

authRouter.post(
  '/login',
  authRateLimiter,
  asyncHandler(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const userRes = await query<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
    }>('SELECT id, email, password_hash, full_name, role, is_active FROM users WHERE email = $1', [
      body.email,
    ]);

    const user = userRes.rows[0];
    if (!user || !(await bcrypt.compare(body.password, user.password_hash))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    if (!user.is_active) {
      throw new AppError(403, 'ACCOUNT_DISABLED', 'User account is disabled');
    }

    const sellerRes =
      user.role === 'seller'
        ? await query<{ id: string; store_name: string; onboarding_status: string }>(
            'SELECT id, store_name, onboarding_status FROM sellers WHERE user_id = $1',
            [user.id]
          )
        : null;

    const tokens = await issueTokens(user.id, user.email, user.role, user.full_name);

    res.json({
      ok: true,
      requestId: req.requestId,
      data: {
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          role: user.role,
          seller: sellerRes?.rows[0] ?? null,
        },
        ...tokens,
      },
    });
  })
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const rawRefresh = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    if (!rawRefresh) {
      throw new AppError(400, 'REFRESH_TOKEN_REQUIRED', 'refreshToken is required');
    }
    const tokenHash = sha256(rawRefresh);
    const rowRes = await query<{
      id: string;
      user_id: string;
      family_id: string;
      expires_at: Date;
      revoked_at: Date | null;
      email: string;
      full_name: string;
      role: UserRole;
      is_active: boolean;
    }>(
      `SELECT rt.id, rt.user_id, rt.family_id, rt.expires_at, rt.revoked_at,
              u.email, u.full_name, u.role, u.is_active
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1`,
      [tokenHash]
    );

    const tokenRow = rowRes.rows[0];
    if (!tokenRow) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid');
    }
    if (tokenRow.revoked_at) {
      // Reuse of a revoked token invalidates the entire family!
      await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL', [
        tokenRow.family_id,
      ]);
      throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Revoked refresh token reused; token family invalidated');
    }
    if (new Date(tokenRow.expires_at) <= new Date() || !tokenRow.is_active) {
      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh token expired');
    }

    await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1', [tokenRow.id]);
    const nextTokens = await issueTokens(
      tokenRow.user_id,
      tokenRow.email,
      tokenRow.role,
      tokenRow.full_name,
      tokenRow.family_id
    );

    res.json({
      ok: true,
      requestId: req.requestId,
      data: nextTokens,
    });
  })
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const rawRefresh = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    if (rawRefresh) {
      await query(
        `UPDATE refresh_tokens SET revoked_at = NOW()
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [sha256(rawRefresh)]
      );
    }
    res.json({ ok: true, requestId: req.requestId, data: { loggedOut: true } });
  })
);

authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    const uRes = await query<{
      id: string;
      email: string;
      full_name: string;
      role: UserRole;
      created_at: Date;
    }>('SELECT id, email, full_name, role, created_at FROM users WHERE id = $1', [req.user!.sub]);
    const user = uRes.rows[0];
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }
    let seller = null;
    if (user.role === 'seller') {
      const sRes = await query(
        'SELECT id, store_name, slug, business_email, commission_rate_bps, onboarding_status FROM sellers WHERE user_id = $1',
        [user.id]
      );
      seller = sRes.rows[0] ?? null;
    }
    res.json({
      ok: true,
      requestId: req.requestId,
      data: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        createdAt: user.created_at,
        seller,
      },
    });
  })
);
