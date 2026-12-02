import rateLimit from 'express-rate-limit';
import { config } from '../config.js';

const skipInTest = () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_TEST !== 'true';

export const globalRateLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
  message: {
    ok: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many requests; please wait a moment before retrying.',
    },
  },
});

export const authRateLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
  message: {
    ok: false,
    error: {
      code: 'AUTH_RATE_LIMIT',
      message: 'Too many authentication attempts; please retry shortly.',
    },
  },
});

export const checkoutRateLimiter = rateLimit({
  windowMs: 60_000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTest,
  message: {
    ok: false,
    error: {
      code: 'CHECKOUT_RATE_LIMIT',
      message: 'Too many checkout requests; please wait a moment.',
    },
  },
});
