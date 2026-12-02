import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { checkoutSchema } from '@marketsphere/shared';
import { asyncHandler } from '../lib/errors.js';
import { authenticate, requireRoles } from '../middleware/auth.js';
import { checkoutRateLimiter } from '../middleware/rateLimit.js';
import { executeCheckout } from '../services/checkoutService.js';

export const checkoutRouter = Router();

checkoutRouter.post(
  '/',
  authenticate,
  requireRoles('customer', 'admin'),
  checkoutRateLimiter,
  asyncHandler(async (req, res) => {
    const body = checkoutSchema.parse(req.body);
    const headerKey = (req.headers['idempotency-key'] as string | undefined)?.trim();
    const idempotencyKey = headerKey && headerKey.length >= 6 ? headerKey : `auto-${uuidv4()}`;

    const result = await executeCheckout({
      customerId: req.user!.sub,
      idempotencyKey,
      shippingAddress: body.shippingAddress,
      promoCode: body.promoCode ?? null,
      paymentSimulationMode: body.paymentSimulationMode,
    });

    res.status(result.statusCode).json({
      ok: true,
      requestId: req.requestId,
      replayed: result.replayed,
      data: result.body,
    });
  })
);
