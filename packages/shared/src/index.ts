import { z } from 'zod';

export const USER_ROLES = [
  'customer',
  'seller',
  'warehouse_operator',
  'support_agent',
  'admin',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const SELLER_STATUSES = ['pending', 'under_review', 'approved', 'suspended'] as const;
export type SellerStatus = (typeof SELLER_STATUSES)[number];

export const ORDER_STATUSES = [
  'pending_payment',
  'confirmed',
  'processing',
  'partially_shipped',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const SUBORDER_STATUSES = [
  'pending_payment',
  'confirmed',
  'packing',
  'shipped',
  'delivered',
  'cancelled',
  'refunded',
] as const;
export type SuborderStatus = (typeof SUBORDER_STATUSES)[number];

export const RETURN_STATUSES = ['requested', 'approved', 'rejected', 'received', 'refunded'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending_payment: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'partially_shipped', 'shipped', 'cancelled', 'refunded'],
  processing: ['partially_shipped', 'shipped', 'cancelled', 'refunded'],
  partially_shipped: ['shipped', 'delivered', 'refunded'],
  shipped: ['delivered', 'refunded'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
};

export const ALLOWED_SUBORDER_TRANSITIONS: Record<SuborderStatus, readonly SuborderStatus[]> = {
  pending_payment: ['confirmed', 'cancelled'],
  confirmed: ['packing', 'shipped', 'cancelled', 'refunded'],
  packing: ['shipped', 'cancelled', 'refunded'],
  shipped: ['delivered', 'refunded'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
};

export const ALLOWED_RETURN_TRANSITIONS: Record<ReturnStatus, readonly ReturnStatus[]> = {
  requested: ['approved', 'rejected'],
  approved: ['received', 'refunded'],
  rejected: [],
  received: ['refunded'],
  refunded: [],
};

export function canTransition<T extends string>(
  table: Record<T, readonly T[]>,
  from: T,
  to: T
): boolean {
  return table[from]?.includes(to) ?? false;
}

export const registerSchema = z.object({
  email: z.string().email().max(255).transform((v) => v.trim().toLowerCase()),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(120).trim(),
  role: z.enum(['customer', 'seller']).default('customer'),
  storeName: z.string().min(2).max(120).trim().optional(),
  businessEmail: z.string().email().optional(),
});

export const loginSchema = z.object({
  email: z.string().email().transform((v) => v.trim().toLowerCase()),
  password: z.string().min(1),
});

export const addressSchema = z.object({
  recipientName: z.string().min(2).max(120).trim(),
  line1: z.string().min(3).max(200).trim(),
  line2: z.string().max(200).trim().optional(),
  city: z.string().min(2).max(100).trim(),
  state: z.string().min(2).max(100).trim(),
  postalCode: z.string().min(3).max(20).trim(),
  country: z.string().min(2).max(2).toUpperCase().default('US'),
  phone: z.string().min(7).max(25).trim(),
});

export const checkoutSchema = z.object({
  shippingAddress: addressSchema,
  promoCode: z.string().max(40).trim().toUpperCase().optional().nullable(),
  paymentSimulationMode: z
    .enum(['auto_approve', 'require_webhook', 'decline', 'duplicate_webhook_test'])
    .default('auto_approve'),
});

export const createProductSchema = z.object({
  categoryId: z.string().uuid(),
  title: z.string().min(3).max(180).trim(),
  slug: z.string().min(3).max(180).regex(/^[a-z0-9-]+$/).optional(),
  description: z.string().min(10).max(5000).trim(),
  brand: z.string().min(1).max(100).trim(),
  status: z.enum(['draft', 'active', 'archived']).default('active'),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  skus: z
    .array(
      z.object({
        skuCode: z.string().min(3).max(64).trim().toUpperCase(),
        variantName: z.string().min(1).max(120).trim(),
        variantAttributes: z.record(z.string(), z.string()).default({}),
        priceCents: z.number().int().positive().max(100_000_000),
        compareAtCents: z.number().int().positive().max(100_000_000).optional().nullable(),
        weightGrams: z.number().int().positive().max(500_000).default(500),
        imageUrl: z.string().max(500).optional().nullable(),
        initialStock: z.number().int().min(0).max(100_000).default(0),
        warehouseId: z.string().uuid().optional(),
      })
    )
    .min(1)
    .max(50),
});

export const cartItemSchema = z.object({
  skuId: z.string().uuid(),
  quantity: z.number().int().min(1).max(50),
});

export const stockAdjustmentSchema = z.object({
  skuId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  deltaOnHand: z.number().int().min(-50000).max(50000),
  movementType: z.enum(['restock', 'adjustment', 'damaged_writeoff']).default('adjustment'),
  notes: z.string().min(3).max(500).trim(),
  idempotencyKey: z.string().min(6).max(128).optional(),
});

export const createReturnSchema = z.object({
  orderItemId: z.string().uuid(),
  quantity: z.number().int().positive().max(100),
  reason: z.string().min(5).max(500).trim(),
});

export const reviewSchema = z.object({
  orderItemId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  title: z.string().min(3).max(150).trim(),
  body: z.string().min(10).max(2000).trim(),
});

export function formatMoney(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
  }).format(cents / 100);
}

export interface ApiSuccess<T> {
  ok: true;
  requestId: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiError {
  ok: false;
  requestId: string;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
