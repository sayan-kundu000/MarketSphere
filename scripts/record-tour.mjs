import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = process.cwd();
const TOUR_DIR = path.join(ROOT, '.runtime', 'tour');
const CLIPS_DIR = path.join(TOUR_DIR, 'clips');
fs.mkdirSync(CLIPS_DIR, { recursive: true });

const manifest = JSON.parse(fs.readFileSync(path.join(TOUR_DIR, 'manifest.json'), 'utf8'));

async function injectCaption(page, title, subtitle) {
  await page.evaluate(
    ({ t, s }) => {
      let bar = document.getElementById('ms-tour-caption');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'ms-tour-caption';
        Object.assign(bar.style, {
          position: 'fixed',
          left: '24px',
          right: '24px',
          bottom: '18px',
          zIndex: '999999',
          background: 'rgba(15, 23, 42, 0.92)',
          color: '#f8fafc',
          padding: '12px 18px',
          borderRadius: '14px',
          border: '1px solid rgba(129, 140, 248, 0.45)',
          boxShadow: '0 10px 25px rgba(0,0,0,0.35)',
          fontFamily: 'system-ui, sans-serif',
        });
        document.body.appendChild(bar);
      }
      bar.innerHTML = `<div style="font-size:12px;font-weight:700;color:#818cf8;text-transform:uppercase;letter-spacing:0.6px;margin-bottom:3px;">${t}</div><div style="font-size:14px;line-height:1.35;color:#f1f5f9;">${s}</div>`;
    },
    { t: title, s: subtitle }
  );
}

async function showTechStackOverlay(page) {
  await page.evaluate(() => {
    let ov = document.getElementById('ms-tech-overlay');
    if (ov) return;
    ov = document.createElement('div');
    ov.id = 'ms-tech-overlay';
    Object.assign(ov.style, {
      position: 'fixed',
      inset: '70px 48px 115px 48px',
      zIndex: '999998',
      background: 'rgba(15, 23, 42, 0.96)',
      color: '#f8fafc',
      padding: '28px 34px',
      borderRadius: '20px',
      border: '1px solid rgba(99, 102, 241, 0.5)',
      boxShadow: '0 24px 60px rgba(0,0,0,0.5)',
      fontFamily: 'system-ui, sans-serif',
      display: 'grid',
      gridTemplateColumns: 'repeat(3, 1fr)',
      gap: '16px',
    });
    const cards = [
      ['Frontend (Port 3000)', 'Next.js 15 App Router, React 19, TypeScript, Tailwind CSS, TanStack Query, Zod'],
      ['Core API (Port 4000)', 'Node.js 22, Express.js REST, JWT + Refresh Family Rotation, RBAC, Swagger UI'],
      ['Python Engine (Port 8000)', 'Python 3, FastAPI, Pydantic v2 — Pricing/Commissions, Feed Normalization, Recommendations'],
      ['Database (Port 5432)', 'PostgreSQL (23 tables, 6 migrations) — Pessimistic SELECT FOR UPDATE locks & CHECK constraints'],
      ['Queues & Cache (Port 6379)', 'Redis + BullMQ Workers — Reservation Expiry Sweeps, Email Outbox, Webhook Retry DLQ'],
      ['DevOps, Testing & Ops', 'Docker Compose (internal backend_net), Nginx TLS, GitHub Actions CI/CD, Vitest, Pytest, Playwright'],
    ];
    ov.innerHTML =
      '<div style="grid-column:span 3;font-size:22px;font-weight:800;color:#fff;margin-bottom:4px;">MarketSphere Technology Stack & Service Architecture</div>' +
      cards
        .map(
          ([h, b]) =>
            `<div style="background:rgba(30,41,59,0.9);border:1px solid rgba(148,163,184,0.2);border-radius:14px;padding:16px;"><div style="font-size:14px;font-weight:700;color:#818cf8;margin-bottom:6px;">${h}</div><div style="font-size:13px;line-height:1.45;color:#cbd5e1;">${b}</div></div>`
        )
        .join('');
    document.body.appendChild(ov);
  });
}

async function runScene(ch, actionFn) {
  const finalPath = path.join(CLIPS_DIR, `${ch.id}.webm`);
  if (fs.existsSync(finalPath) && fs.statSync(finalPath).size > 500_000) {
    console.log(`Skipping already-recorded scene ${ch.id} (${(fs.statSync(finalPath).size / 1e6).toFixed(2)} MB)`);
    return;
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    console.log(`Starting scene ${ch.id} (${ch.duration.toFixed(1)}s, attempt ${attempt})...`);
    const browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--disable-gpu', '--disable-dev-shm-usage', '--no-sandbox'],
    });
    try {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        recordVideo: { dir: CLIPS_DIR, size: { width: 1280, height: 720 } },
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(12_000);
      const startMs = Date.now();
      const targetMs = Math.ceil(ch.duration * 1000) + 400;

      try {
        await actionFn(page, ch);
      } catch (err) {
        console.warn(`Scene ${ch.id} action note:`, err.message);
      }

      const elapsed = Date.now() - startMs;
      if (elapsed < targetMs) {
        await page.waitForTimeout(targetMs - elapsed);
      }
      const vid = page.video();
      await ctx.close();
      const rawPath = await vid.path();
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
      fs.renameSync(rawPath, finalPath);
      console.log(`Recorded scene ${ch.id} -> ${finalPath}`);
      return;
    } catch (err) {
      console.warn(`Scene ${ch.id} attempt ${attempt} failed: ${err.message}`);
      if (attempt === 2) throw err;
    } finally {
      await browser.close().catch(() => {});
    }
  }
}

async function gotoReady(page, url) {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
}

async function signInAs(page, buttonLabelRegex) {
  await page.getByRole('button', { name: /Sign In \/ Switch Role/i }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: buttonLabelRegex }).click();
  await page.waitForTimeout(1200);
}

async function main() {
  const base = 'http://localhost:3000';

  // 01 Intro
  await runScene(manifest[0], async (page, ch) => {
    await gotoReady(page, base);
    await injectCaption(page, ch.title, 'Multi-vendor marketplace with 5 user roles & 13 commerce modules on localhost:3000');
    await page.waitForTimeout(3000);
    await page.evaluate(() => window.scrollBy({ top: 320, behavior: 'smooth' }));
  });

  // 02 Tech Stack
  await runScene(manifest[1], async (page, ch) => {
    await gotoReady(page, base);
    await showTechStackOverlay(page);
    await injectCaption(page, ch.title, 'Next.js 15 + Express.js + Python FastAPI + PostgreSQL + Redis BullMQ + Docker CI/CD');
  });

  // 03 Storefront & Recommendations
  await runScene(manifest[2], async (page, ch) => {
    await gotoReady(page, base);
    await injectCaption(page, ch.title, 'Full-text search, category filters, live warehouse stock & Python FastAPI explainable recommendations');
    await page.waitForTimeout(2500);
    await page.getByRole('button', { name: 'Electronics' }).click();
    await page.waitForTimeout(2500);
    await page.getByRole('button', { name: 'All Categories' }).click();
    await page.waitForTimeout(2000);
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));
  });

  // 04 Product Details & Last-Unit Lock
  await runScene(manifest[3], async (page, ch) => {
    await gotoReady(page, `${base}/products/aeropulse-anc-wireless-headphones`);
    await injectCaption(page, ch.title, 'SKU variant switching & last-unit concurrency lock alert (SELECT FOR UPDATE)');
    await page.waitForTimeout(3500);
    await page.getByRole('button', { name: /Arctic Silver/i }).click();
  });

  // 05 Role Switcher, Cart & Checkout
  await runScene(manifest[4], async (page, ch) => {
    await gotoReady(page, base);
    await injectCaption(page, ch.title, 'Signing in as Customer Aarav -> Add to Cart -> Coupon WELCOME10 -> Atomic Checkout');
    await signInAs(page, /Customer \(Aarav\)/i);
    await gotoReady(page, `${base}/products/volthub-11-in-1-thunderbolt-desk-dock`);
    await injectCaption(page, ch.title, 'Adding VoltHub Thunderbolt Desk Dock to persistent PostgreSQL cart');
    await page.getByRole('button', { name: /Add to Cart/i }).click();
    await page.waitForTimeout(1500);
    await gotoReady(page, `${base}/cart`);
    await injectCaption(page, ch.title, 'Applying WELCOME10 via Python FastAPI Pricing Engine & proceeding to Checkout');
    await page.getByRole('button', { name: /WELCOME10/i }).click();
    await page.waitForTimeout(2000);
    await gotoReady(page, `${base}/checkout`);
    await injectCaption(page, ch.title, 'Idempotency-Key protected atomic checkout with sandbox payment modes');
    await page.waitForTimeout(1800);
    await page.getByRole('button', { name: /Place Order/i }).click();
    await page.waitForTimeout(2500);
  });

  // 06 Orders Tracking
  await runScene(manifest[5], async (page, ch) => {
    await gotoReady(page, base);
    await signInAs(page, /Customer \(Aarav\)/i);
    await gotoReady(page, `${base}/orders/88888888-8888-4888-8888-888888888801`);
    await injectCaption(page, ch.title, 'Multi-seller suborder splitting, tracking numbers, audit timeline & partial returns');
    await page.waitForTimeout(3000);
    await page.evaluate(() => window.scrollBy({ top: 380, behavior: 'smooth' }));
  });

  // 07 Seller Portal & FastAPI CSV Import
  await runScene(manifest[6], async (page, ch) => {
    await gotoReady(page, `${base}/seller`);
    await signInAs(page, /Seller \(AeroPulse\)/i);
    await injectCaption(page, ch.title, 'Isolated Seller Portal & Python FastAPI CSV Feed Normalizer (USD conversion + SHA-256 digest)');
    await page.waitForTimeout(2500);
    await page.getByRole('button', { name: /Normalize & Import Feed/i }).click();
    await page.waitForTimeout(3000);
    await page.evaluate(() => window.scrollBy({ top: 350, behavior: 'smooth' }));
  });

  // 08 Warehouse Console
  await runScene(manifest[7], async (page, ch) => {
    await gotoReady(page, `${base}/warehouse`);
    await signInAs(page, /Warehouse Operator/i);
    await injectCaption(page, ch.title, 'Multi-warehouse stock balances, active/expired reservation sweeps & carrier shipping labels');
    await page.waitForTimeout(3000);
    await page.evaluate(() => window.scrollBy({ top: 380, behavior: 'smooth' }));
  });

  // 09 Support Desk
  await runScene(manifest[8], async (page, ch) => {
    await gotoReady(page, `${base}/support`);
    await signInAs(page, /Support Agent/i);
    await injectCaption(page, ch.title, 'Return ticket queue, idempotent refund guard, HMAC webhook logs & sandbox email outbox');
    await page.waitForTimeout(3000);
    await page.evaluate(() => window.scrollBy({ top: 340, behavior: 'smooth' }));
  });

  // 10 Admin Console & Swagger API Docs
  await runScene(manifest[9], async (page, ch) => {
    await gotoReady(page, `${base}/admin`);
    await signInAs(page, /Marketplace Admin/i);
    await injectCaption(page, ch.title, 'Admin KPIs, seller onboarding governance, batch settlements & BullMQ DLQ recovery');
    await page.waitForTimeout(4000);
    await gotoReady(page, `${base}/api-docs`);
    await injectCaption(page, ch.title, 'Interactive OpenAPI 3 Swagger UI hosted directly via /api-docs on localhost:3000');
    await page.waitForTimeout(3000);
    await page.evaluate(() => window.scrollBy({ top: 350, behavior: 'smooth' }));
  });

  // 11 Use Cases & Closing
  await runScene(manifest[10], async (page, ch) => {
    await gotoReady(page, base);
    await injectCaption(page, ch.title, 'Flash drops, multi-vendor office setups, Euro CSV feeds, carrier recovery & verified payouts');
    await page.waitForTimeout(4000);
    await page.evaluate(() => window.scrollBy({ top: 450, behavior: 'smooth' }));
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
