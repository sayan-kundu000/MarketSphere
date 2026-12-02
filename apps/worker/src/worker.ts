import { Worker, Queue } from 'bullmq';
import { Pool } from 'pg';
import pino from 'pino';

const logger = pino({ base: { service: 'marketsphere-worker' } });

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/marketsphere';
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const sweepMs = Number(process.env.RESERVATION_SWEEP_INTERVAL_MS ?? 15_000);

const pool = new Pool({ connectionString: databaseUrl, max: 10 });
const connection = { url: redisUrl, maxRetriesPerRequest: null as null };

async function releaseExpiredReservationsWorker(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const expired = await client.query<{
      id: string;
      sku_id: string;
      warehouse_id: string;
      order_id: string;
      quantity: number;
    }>(
      `SELECT id, sku_id, warehouse_id, order_id, quantity
       FROM stock_reservations
       WHERE status = 'active' AND expires_at <= NOW()
       ORDER BY sku_id ASC
       FOR UPDATE SKIP LOCKED`
    );

    const touchedOrders = new Set<string>();
    for (const r of expired.rows) {
      await client.query(
        `UPDATE stock_levels
         SET reserved = GREATEST(0, reserved - $1), updated_at = NOW()
         WHERE sku_id = $2 AND warehouse_id = $3`,
        [r.quantity, r.sku_id, r.warehouse_id]
      );
      await client.query(
        `UPDATE stock_reservations SET status = 'expired', updated_at = NOW() WHERE id = $1`,
        [r.id]
      );
      await client.query(
        `INSERT INTO stock_ledger
           (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, notes)
         VALUES ($1, $2, 0, $3, 'release', 'reservation', $4, $5, 'Worker expired unpaid stock reservation')
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [r.sku_id, r.warehouse_id, -r.quantity, r.id, `worker-expire-${r.id}`]
      );
      touchedOrders.add(r.order_id);
    }

    for (const orderId of touchedOrders) {
      const upd = await client.query(
        `UPDATE orders SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND status = 'pending_payment' RETURNING id`,
        [orderId]
      );
      if (upd.rowCount) {
        await client.query(
          `UPDATE seller_suborders SET status = 'cancelled', updated_at = NOW()
           WHERE order_id = $1 AND status = 'pending_payment'`,
          [orderId]
        );
        await client.query(
          `INSERT INTO order_events (order_id, event_type, from_status, to_status, notes)
           VALUES ($1, 'reservation_expired', 'pending_payment', 'cancelled', 'Worker released expired checkout reservation')`,
          [orderId]
        );
      }
    }
    await client.query('COMMIT');
    if (expired.rowCount && expired.rowCount > 0) {
      logger.info({ releasedCount: expired.rowCount, ordersCancelled: touchedOrders.size }, 'Expired reservations swept');
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logger.error({ err }, 'Reservation sweep error');
  } finally {
    client.release();
  }
}

async function main() {
  const maintenanceQueue = new Queue('marketsphere-maintenance', { connection });

  const emailWorker = new Worker(
    'marketsphere-email',
    async (job) => {
      const { outboxId, recipient, subject } = job.data as {
        outboxId: string;
        recipient: string;
        subject: string;
      };
      await pool.query(
        `UPDATE email_outbox
         SET status = 'sent', attempts = attempts + 1, sent_at = NOW()
         WHERE id = $1 AND status <> 'sent'`,
        [outboxId]
      );
      logger.info({ outboxId, recipient, subject }, 'Sandbox email delivered');
    },
    { connection }
  );

  const webhookWorker = new Worker(
    'marketsphere-webhook',
    async (job) => {
      const { webhookEventId, eventId, data } = job.data as {
        webhookEventId: string;
        eventId: string;
        data?: { trackingNumber?: string; status?: string };
      };
      // Retry recovery for failed shipping callbacks
      if (data?.trackingNumber && data?.status) {
        await pool.query(
          `UPDATE shipments SET status = $2, last_callback_at = NOW(), updated_at = NOW()
           WHERE tracking_number = $1`,
          [data.trackingNumber, data.status]
        );
      }
      await pool.query(
        `UPDATE webhook_events SET status = 'processed', processed_at = NOW()
         WHERE id = $1 OR event_id = $2`,
        [webhookEventId, eventId]
      );
      await pool.query(
        `UPDATE failed_jobs SET status = 'resolved', resolved_at = NOW()
         WHERE job_id = $1 OR id::text = $2`,
        [eventId, webhookEventId]
      );
      logger.info({ eventId }, 'Webhook retry recovered cleanly');
    },
    { connection }
  );

  const maintenanceWorker = new Worker(
    'marketsphere-maintenance',
    async (job) => {
      if (job.name === 'sweep-expired-reservations') {
        await releaseExpiredReservationsWorker();
      }
    },
    { connection }
  );

  for (const w of [emailWorker, webhookWorker, maintenanceWorker]) {
    w.on('failed', async (job, err) => {
      logger.error({ queue: w.name, jobId: job?.id, err: err.message }, 'BullMQ job failed');
      if (job) {
        await pool.query(
          `INSERT INTO failed_jobs (queue_name, job_id, job_name, payload, error_message, attempts, status)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'failed')`,
          [w.name, String(job.id), job.name, JSON.stringify(job.data ?? {}), err.message, job.attemptsMade]
        ).catch(() => {});
      }
    });
  }

  // Schedule repeatable reservation sweep
  await maintenanceQueue.upsertJobScheduler(
    'sweep-reservations-scheduler',
    { every: sweepMs },
    { name: 'sweep-expired-reservations', data: {} }
  );

  logger.info({ sweepMs }, 'MarketSphere BullMQ workers started');

  const shutdown = async () => {
    logger.info('Shutting down BullMQ workers...');
    await Promise.allSettled([
      emailWorker.close(),
      webhookWorker.close(),
      maintenanceWorker.close(),
      maintenanceQueue.close(),
      pool.end(),
    ]);
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.error({ err }, 'Worker startup error');
  process.exit(1);
});
