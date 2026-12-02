import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { config } from '../config.js';
import { logger } from './logger.js';

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: true,
});

redis.on('error', (err) => {
  logger.warn({ err: err.message }, 'Redis connection error');
});

export const bullConnection = {
  url: config.redisUrl,
  maxRetriesPerRequest: null as null,
};

let queuesInitialized = false;
export let emailQueue: Queue | null = null;
export let webhookQueue: Queue | null = null;
export let maintenanceQueue: Queue | null = null;

export function getQueues() {
  if (!queuesInitialized) {
    emailQueue = new Queue('marketsphere-email', { connection: bullConnection });
    webhookQueue = new Queue('marketsphere-webhook', { connection: bullConnection });
    maintenanceQueue = new Queue('marketsphere-maintenance', { connection: bullConnection });
    queuesInitialized = true;
  }
  return { emailQueue: emailQueue!, webhookQueue: webhookQueue!, maintenanceQueue: maintenanceQueue! };
}

export async function enqueueEmail(payload: {
  outboxId: string;
  recipient: string;
  subject: string;
  template: string;
  data: Record<string, unknown>;
}): Promise<void> {
  try {
    const { emailQueue: q } = getQueues();
    await q.add('send-email', payload, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: false,
    });
  } catch (err) {
    logger.warn({ err }, 'Could not enqueue email job to BullMQ; left in outbox for worker poll');
  }
}

export async function enqueueWebhookRetry(payload: {
  webhookEventId: string;
  provider: string;
  eventId: string;
  eventType: string;
  data: Record<string, unknown>;
}): Promise<void> {
  try {
    const { webhookQueue: q } = getQueues();
    await q.add('process-webhook', payload, {
      attempts: 4,
      backoff: { type: 'exponential', delay: 1500 },
      removeOnComplete: 100,
      removeOnFail: false,
    });
  } catch (err) {
    logger.warn({ err }, 'Could not enqueue webhook retry job');
  }
}

export async function closeRedisAndQueues(): Promise<void> {
  await Promise.allSettled([
    emailQueue?.close(),
    webhookQueue?.close(),
    maintenanceQueue?.close(),
    redis.quit(),
  ]);
}
