import type { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../lib/logger.js';

interface MetricsState {
  startedAt: string;
  requestsTotal: number;
  errorsTotal: number;
  checkoutConflictsTotal: number;
  webhookDuplicatesIgnoredTotal: number;
  refundDuplicatesBlockedTotal: number;
  latenciesMs: number[];
}

export const metricsState: MetricsState = {
  startedAt: new Date().toISOString(),
  requestsTotal: 0,
  errorsTotal: 0,
  checkoutConflictsTotal: 0,
  webhookDuplicatesIgnoredTotal: 0,
  refundDuplicatesBlockedTotal: 0,
  latenciesMs: [],
};

export function recordLatency(ms: number): void {
  metricsState.latenciesMs.push(ms);
  if (metricsState.latenciesMs.length > 500) {
    metricsState.latenciesMs.shift();
  }
}

export function getMetricsSnapshot() {
  const sorted = [...metricsState.latenciesMs].sort((a, b) => a - b);
  const p95Idx = sorted.length > 0 ? Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95)) : 0;
  return {
    startedAt: metricsState.startedAt,
    requestsTotal: metricsState.requestsTotal,
    errorsTotal: metricsState.errorsTotal,
    checkoutConflictsTotal: metricsState.checkoutConflictsTotal,
    webhookDuplicatesIgnoredTotal: metricsState.webhookDuplicatesIgnoredTotal,
    refundDuplicatesBlockedTotal: metricsState.refundDuplicatesBlockedTotal,
    p95LatencyMs: sorted[p95Idx] ?? 0,
  };
}

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const reqId = (req.headers['x-request-id'] as string | undefined)?.trim() || uuidv4();
  req.requestId = reqId;
  res.setHeader('X-Request-Id', reqId);

  const start = performance.now();
  metricsState.requestsTotal += 1;

  res.on('finish', () => {
    const durationMs = Number((performance.now() - start).toFixed(2));
    recordLatency(durationMs);
    if (res.statusCode >= 500) {
      metricsState.errorsTotal += 1;
    }
    if (req.path !== '/health' && req.path !== '/ready') {
      logger.info({
        requestId: reqId,
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        durationMs,
        userId: req.user?.sub ?? null,
      }, 'HTTP request completed');
    }
  });

  next();
}
