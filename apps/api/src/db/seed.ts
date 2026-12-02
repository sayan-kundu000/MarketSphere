import bcrypt from 'bcryptjs';
import { pool } from './pool.js';
import { logger } from '../lib/logger.js';

export const DEMO_PASSWORD = 'MarketSphere!2026';

export const SEED_IDS = {
  customer1: '11111111-1111-4111-8111-111111111101',
  customer2: '11111111-1111-4111-8111-111111111102',
  sellerUser1: '11111111-1111-4111-8111-111111111201',
  sellerUser2: '11111111-1111-4111-8111-111111111202',
  pendingSellerUser: '11111111-1111-4111-8111-111111111203',
  warehouseUser: '11111111-1111-4111-8111-111111111301',
  supportUser: '11111111-1111-4111-8111-111111111401',
  adminUser: '11111111-1111-4111-8111-111111111501',

  seller1: '22222222-2222-4222-8222-222222222201',
  seller2: '22222222-2222-4222-8222-222222222202',
  sellerPending: '22222222-2222-4222-8222-222222222203',

  catElectronics: '33333333-3333-4333-8333-333333333301',
  catHomeOffice: '33333333-3333-4333-8333-333333333302',
  catSports: '33333333-3333-4333-8333-333333333303',
  catAccessories: '33333333-3333-4333-8333-333333333304',

  whEast: '44444444-4444-4444-8444-444444444401',
  whWest: '44444444-4444-4444-8444-444444444402',
};

export async function runSeed(force = false): Promise<void> {
  const existing = await pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM users');
  if (!force && Number(existing.rows[0]?.count ?? 0) > 0) {
    logger.info('Seed skipped: database already contains users');
    return;
  }

  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const users = [
      [SEED_IDS.customer1, 'customer@marketsphere.local', 'Aarav Patel', 'customer'],
      [SEED_IDS.customer2, 'buyer2@marketsphere.local', 'Maya Lin', 'customer'],
      [SEED_IDS.sellerUser1, 'seller@marketsphere.local', 'Elena Vance (AeroPulse)', 'seller'],
      [SEED_IDS.sellerUser2, 'seller2@marketsphere.local', 'Marcus Thorne (LumbarFlow)', 'seller'],
      [SEED_IDS.pendingSellerUser, 'newvendor@marketsphere.local', 'Priya Nair (NordicGear)', 'seller'],
      [SEED_IDS.warehouseUser, 'warehouse@marketsphere.local', 'Devon Brooks (Warehouse Ops)', 'warehouse_operator'],
      [SEED_IDS.supportUser, 'support@marketsphere.local', 'Clara Jensen (Support Lead)', 'support_agent'],
      [SEED_IDS.adminUser, 'admin@marketsphere.local', 'Sayan Kundu (Platform Admin)', 'admin'],
    ];

    for (const [id, email, fullName, role] of users) {
      await client.query(
        `INSERT INTO users (id, email, password_hash, full_name, role)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (email) DO NOTHING`,
        [id, email, hash, fullName, role]
      );
    }

    await client.query(
      `INSERT INTO sellers (id, user_id, store_name, slug, business_email, tax_id, payout_account_mask, commission_rate_bps, onboarding_status, approved_by, approved_at)
       VALUES
         ($1, $2, 'AeroPulse Audio & Tech', 'aeropulse-tech', 'ops@aeropulse.example', 'SYNTH-US-9012', '****4821', 1000, 'approved', $7, NOW()),
         ($3, $4, 'LumbarFlow Workspace Studio', 'lumbarflow-studio', 'hello@lumbarflow.example', 'SYNTH-US-4419', '****7734', 1200, 'approved', $7, NOW()),
         ($5, $6, 'NordicGear Outdoor Lab', 'nordicgear-lab', 'team@nordicgear.example', 'SYNTH-US-7701', '****1902', 1100, 'pending', NULL, NULL)
       ON CONFLICT (id) DO NOTHING`,
      [
        SEED_IDS.seller1,
        SEED_IDS.sellerUser1,
        SEED_IDS.seller2,
        SEED_IDS.sellerUser2,
        SEED_IDS.sellerPending,
        SEED_IDS.pendingSellerUser,
        SEED_IDS.adminUser,
      ]
    );

    const categories = [
      [SEED_IDS.catElectronics, 'Electronics', 'electronics', 1000, 'Headphones, keyboards, docks, and smart hardware'],
      [SEED_IDS.catHomeOffice, 'Home & Office', 'home-office', 1200, 'Ergonomic chairs, standing desks, and studio appliances'],
      [SEED_IDS.catSports, 'Sports & Fitness', 'sports', 1100, 'GPS wearables, recovery gear, and smart trackers'],
      [SEED_IDS.catAccessories, 'Accessories', 'accessories', 900, 'Cables, travel sleeves, and desk organizers'],
    ];
    for (const [id, name, slug, bps, desc] of categories) {
      await client.query(
        `INSERT INTO categories (id, name, slug, commission_rate_bps, description)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (slug) DO NOTHING`,
        [id, name, slug, bps, desc]
      );
    }

    await client.query(
      `INSERT INTO warehouses (id, code, name, city, region, country)
       VALUES
         ($1, 'WH-EAST-01', 'Newark Fulfillment Hub', 'Newark', 'NJ', 'US'),
         ($2, 'WH-WEST-01', 'Oakland Logistics Center', 'Oakland', 'CA', 'US')
       ON CONFLICT (code) DO NOTHING`,
      [SEED_IDS.whEast, SEED_IDS.whWest]
    );

    const products = [
      {
        id: '55555555-5555-4555-8555-555555555501',
        sellerId: SEED_IDS.seller1,
        categoryId: SEED_IDS.catElectronics,
        title: 'AeroPulse ANC Wireless Headphones',
        slug: 'aeropulse-anc-wireless-headphones',
        description: 'Studio-grade hybrid active noise cancelling wireless headphones with 42-hour battery life, multipoint Bluetooth 5.3, and plush memory foam earcups.',
        brand: 'AeroPulse',
        avgRating: 4.85,
        reviewCount: 2,
        attrs: { battery_hours: 42, wireless: true, tags: ['audio', 'wireless', 'bluetooth', 'noise-cancelling'] },
        skus: [
          {
            id: '66666666-6666-4666-8666-666666666601',
            code: 'AP-ANC-BLK-01',
            variant: 'Matte Black',
            price: 19900,
            compare: 24900,
            stockEast: 32,
            stockWest: 14,
            img: '/images/headphones-black.svg',
          },
          {
            id: '66666666-6666-4666-8666-666666666602',
            code: 'AP-ANC-SLV-02',
            variant: 'Arctic Silver (Limited Edition - Last Unit)',
            price: 21900,
            compare: 25900,
            stockEast: 1,
            stockWest: 0,
            img: '/images/headphones-silver.svg',
          },
        ],
      },
      {
        id: '55555555-5555-4555-8555-555555555502',
        sellerId: SEED_IDS.seller1,
        categoryId: SEED_IDS.catElectronics,
        title: 'KeyCraft Pro 75% Mechanical Keyboard',
        slug: 'keycraft-pro-75-mechanical-keyboard',
        description: 'Hot-swappable gasket-mount aluminum mechanical keyboard with tactile switches, tri-mode wireless connectivity, and PBT double-shot keycaps.',
        brand: 'KeyCraft',
        avgRating: 4.70,
        reviewCount: 1,
        attrs: { layout: '75%', wireless: true, tags: ['keyboard', 'desk', 'wireless', 'ergonomic'] },
        skus: [
          {
            id: '66666666-6666-4666-8666-666666666603',
            code: 'KC-PRO75-SLT-01',
            variant: 'Slate Tactile',
            price: 12900,
            compare: 14900,
            stockEast: 24,
            stockWest: 18,
            img: '/images/keyboard-slate.svg',
          },
        ],
      },
      {
        id: '55555555-5555-4555-8555-555555555503',
        sellerId: SEED_IDS.seller2,
        categoryId: SEED_IDS.catHomeOffice,
        title: 'LumbarFlow Mesh Ergonomic Chair',
        slug: 'lumbarflow-mesh-ergonomic-chair',
        description: 'Breathable elastomeric mesh task chair featuring dynamic lumbar tension, 4D adjustable armrests, and synchronized tilt lock for 10-hour coding sessions.',
        brand: 'LumbarFlow',
        avgRating: 4.65,
        reviewCount: 1,
        attrs: { warranty_years: 5, ergonomic: true, tags: ['chair', 'desk', 'ergonomic', 'office'] },
        skus: [
          {
            id: '66666666-6666-4666-8666-666666666604',
            code: 'LF-CHR-GRY-01',
            variant: 'Graphite Mesh',
            price: 34900,
            compare: 42900,
            stockEast: 12,
            stockWest: 9,
            img: '/images/chair-graphite.svg',
          },
        ],
      },
      {
        id: '55555555-5555-4555-8555-555555555504',
        sellerId: SEED_IDS.seller1,
        categoryId: SEED_IDS.catElectronics,
        title: 'VoltHub 11-in-1 Thunderbolt Desk Dock',
        slug: 'volthub-11-in-1-thunderbolt-desk-dock',
        description: 'Single-cable 100W PD workstation hub with dual 4K60 HDMI, 2.5Gb Ethernet, SD UHS-II reader, and 10Gbps USB-C ports.',
        brand: 'VoltHub',
        avgRating: 4.50,
        reviewCount: 1,
        attrs: { power_watts: 100, tags: ['usb-c', 'desk', 'charging', 'laptop'] },
        skus: [
          {
            id: '66666666-6666-4666-8666-666666666605',
            code: 'VH-DOCK11-ALU-01',
            variant: 'Anodized Aluminum',
            price: 8900,
            compare: 10900,
            stockEast: 45,
            stockWest: 30,
            img: '/images/dock-alu.svg',
          },
        ],
      },
      {
        id: '55555555-5555-4555-8555-555555555505',
        sellerId: SEED_IDS.seller1,
        categoryId: SEED_IDS.catSports,
        title: 'StrideCore GPS Fitness Watch',
        slug: 'stridecore-gps-fitness-watch',
        description: 'Dual-band GPS multisport watch with AMOLED sapphire display, 14-day battery, heart-rate variability tracking, and 5ATM waterproofing.',
        brand: 'StrideCore',
        avgRating: 4.45,
        reviewCount: 0,
        attrs: { water_rating: '5ATM', tags: ['fitness', 'watch', 'wireless', 'gps'] },
        skus: [
          {
            id: '66666666-6666-4666-8666-666666666606',
            code: 'SC-GPS-OBS-01',
            variant: 'Obsidian 44mm',
            price: 17900,
            compare: 20900,
            stockEast: 19,
            stockWest: 11,
            img: '/images/watch-obsidian.svg',
          },
        ],
      },
      {
        id: '55555555-5555-4555-8555-555555555506',
        sellerId: SEED_IDS.seller2,
        categoryId: SEED_IDS.catHomeOffice,
        title: 'BaristaMini Compact Espresso Brewer',
        slug: 'baristamini-compact-espresso-brewer',
        description: '15-bar PID temperature-controlled espresso machine built for compact home desks and kitchens with stainless steam wand.',
        brand: 'BaristaMini',
        avgRating: 4.90,
        reviewCount: 1,
        attrs: { pressure_bar: 15, tags: ['kitchen', 'coffee', 'appliance'] },
        skus: [
          {
            id: '66666666-6666-4666-8666-666666666607',
            code: 'BM-ESP-CRM-01',
            variant: 'Brushed Steel',
            price: 24900,
            compare: 29900,
            stockEast: 15,
            stockWest: 7,
            img: '/images/espresso-steel.svg',
          },
        ],
      },
      {
        id: '55555555-5555-4555-8555-555555555507',
        sellerId: SEED_IDS.seller2,
        categoryId: SEED_IDS.catAccessories,
        title: 'NomadShield Braided USB-C 240W Cable Pack',
        slug: 'nomadshield-braided-usbc-240w-cable-pack',
        description: 'Two-pack Kevlar-braided 240W USB-C PD fast-charging cables (2m + 1m) with reinforced alloy strain reliefs.',
        brand: 'NomadShield',
        avgRating: 4.80,
        reviewCount: 1,
        attrs: { watts: 240, tags: ['usb-c', 'charging', 'travel'] },
        skus: [
          {
            id: '66666666-6666-4666-8666-666666666608',
            code: 'NS-USBC-2PK-01',
            variant: 'Charcoal 2-Pack',
            price: 2900,
            compare: 3900,
            stockEast: 110,
            stockWest: 75,
            img: '/images/cable-pack.svg',
          },
        ],
      },
    ];

    for (const p of products) {
      await client.query(
        `INSERT INTO products (id, seller_id, category_id, title, slug, description, brand, status, avg_rating, review_count, attributes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10::jsonb)
         ON CONFLICT (slug) DO NOTHING`,
        [p.id, p.sellerId, p.categoryId, p.title, p.slug, p.description, p.brand, p.avgRating, p.reviewCount, JSON.stringify(p.attrs)]
      );
      for (const s of p.skus) {
        await client.query(
          `INSERT INTO product_skus (id, product_id, seller_id, sku_code, variant_name, variant_attributes, price_cents, compare_at_cents, weight_grams, image_url)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 650, $9)
           ON CONFLICT (sku_code) DO NOTHING`,
          [s.id, p.id, p.sellerId, s.code, s.variant, JSON.stringify({ finish: s.variant }), s.price, s.compare, s.img]
        );
        for (const [whId, qty] of [
          [SEED_IDS.whEast, s.stockEast],
          [SEED_IDS.whWest, s.stockWest],
        ] as const) {
          await client.query(
            `INSERT INTO stock_levels (sku_id, warehouse_id, on_hand, reserved)
             VALUES ($1, $2, $3, 0)
             ON CONFLICT (sku_id, warehouse_id) DO NOTHING`,
            [s.id, whId, qty]
          );
          if (qty > 0) {
            await client.query(
              `INSERT INTO stock_ledger (sku_id, warehouse_id, delta_on_hand, delta_reserved, movement_type, reference_type, reference_id, idempotency_key, actor_id, notes)
               VALUES ($1, $2, $3, 0, 'restock', 'seed', 'initial-seed', $4, $5, 'Initial synthetic warehouse inventory')
               ON CONFLICT (idempotency_key) DO NOTHING`,
              [s.id, whId, qty, `seed-${s.code}-${whId}`, SEED_IDS.warehouseUser]
            );
          }
        }
      }
    }

    // Promotions
    await client.query(
      `INSERT INTO promotions (id, code, title, rule_type, value, min_order_cents, max_discount_cents, category_id, max_redemptions, per_customer_limit)
       VALUES
         ('77777777-7777-4777-8777-777777777701', 'WELCOME10', '10% Off Orders Over $50', 'percentage', 10, 5000, 10000, NULL, 500, 2),
         ('77777777-7777-4777-8777-777777777702', 'SAVE25', '$25 Off Orders Over $150', 'fixed_cents', 2500, 15000, NULL, NULL, 200, 1),
         ('77777777-7777-4777-8777-777777777703', 'TECH15', '15% Off Electronics', 'category_percentage', 15, 3000, 7500, $1, 300, 2),
         ('77777777-7777-4777-8777-777777777704', 'LIMITED5', 'Flash 5-Claim Promo ($20 Off)', 'fixed_cents', 2000, 2500, NULL, NULL, 5, 1)
       ON CONFLICT (code) DO NOTHING`,
      [SEED_IDS.catElectronics]
    );

    // Pre-seeded delivered order so customer1 can write/see reviews & test returns immediately
    const demoOrderId = '88888888-8888-4888-8888-888888888801';
    const demoSub1 = '88888888-8888-4888-8888-888888888811';
    const demoSub2 = '88888888-8888-4888-8888-888888888812';
    const demoItem1 = '88888888-8888-4888-8888-888888888821';
    const demoItem2 = '88888888-8888-4888-8888-888888888822';

    await client.query(
      `INSERT INTO orders (id, order_number, customer_id, status, subtotal_cents, discount_cents, shipping_cents, tax_cents, total_cents, promo_code, shipping_address, idempotency_key)
       VALUES (
         $1, 'MS-2026-0001', $2, 'delivered', 54800, 5480, 0, 3946, 53266, 'WELCOME10',
         '{"recipientName":"Aarav Patel","line1":"420 Market St","city":"San Francisco","state":"CA","postalCode":"94105","country":"US","phone":"555-0192"}'::jsonb,
         'seed-order-ms-2026-0001'
       ) ON CONFLICT (order_number) DO NOTHING`,
      [demoOrderId, SEED_IDS.customer1]
    );

    await client.query(
      `INSERT INTO seller_suborders (id, order_id, seller_id, suborder_number, status, subtotal_cents, discount_cents, commission_cents, net_seller_cents)
       VALUES
         ($1, $3, $4, 'MS-2026-0001-S1', 'delivered', 19900, 1990, 1791, 16119),
         ($2, $3, $5, 'MS-2026-0001-S2', 'delivered', 34900, 3490, 3769, 27641)
       ON CONFLICT (suborder_number) DO NOTHING`,
      [demoSub1, demoSub2, demoOrderId, SEED_IDS.seller1, SEED_IDS.seller2]
    );

    await client.query(
      `INSERT INTO order_items (id, order_id, suborder_id, seller_id, sku_id, warehouse_id, product_title, variant_name, sku_code, quantity, unit_price_cents, discount_cents, commission_cents, net_seller_cents, fulfilled_quantity)
       VALUES
         ($1, $3, $4, $6, '66666666-6666-4666-8666-666666666601', $8, 'AeroPulse ANC Wireless Headphones', 'Matte Black', 'AP-ANC-BLK-01', 1, 19900, 1990, 1791, 16119, 1),
         ($2, $3, $5, $7, '66666666-6666-4666-8666-666666666604', $8, 'LumbarFlow Mesh Ergonomic Chair', 'Graphite Mesh', 'LF-CHR-GRY-01', 1, 34900, 3490, 3769, 27641, 1)
       ON CONFLICT (id) DO NOTHING`,
      [demoItem1, demoItem2, demoOrderId, demoSub1, demoSub2, SEED_IDS.seller1, SEED_IDS.seller2, SEED_IDS.whEast]
    );

    await client.query(
      `INSERT INTO payment_intents (order_id, provider, provider_intent_id, amount_cents, status, client_secret_masked, idempotency_key)
       VALUES ($1, 'sandbox_pay', 'pi_sandbox_seed_0001', 53266, 'succeeded', 'pi_sec_****seed0001', 'seed-pi-0001')
       ON CONFLICT (order_id) DO NOTHING`,
      [demoOrderId]
    );

    await client.query(
      `INSERT INTO shipments (order_id, suborder_id, warehouse_id, carrier, tracking_number, provider_shipment_id, label_url, status, last_callback_at)
       VALUES
         ($1, $2, $4, 'sandbox_ship', 'TRK-MS-90001', 'shp_seed_90001', '/api/v1/shipping/labels/TRK-MS-90001', 'delivered', NOW()),
         ($1, $3, $4, 'sandbox_ship', 'TRK-MS-90002', 'shp_seed_90002', '/api/v1/shipping/labels/TRK-MS-90002', 'delivered', NOW())
       ON CONFLICT (tracking_number) DO NOTHING`,
      [demoOrderId, demoSub1, demoSub2, SEED_IDS.whEast]
    );

    await client.query(
      `INSERT INTO reviews (product_id, order_item_id, customer_id, rating, title, body, seller_reply)
       VALUES
         ('55555555-5555-4555-8555-555555555501', $1, $3, 5, 'Crystal clear ANC for deep work', 'Blocks office chatter effortlessly and battery lasts an entire work week.', 'Thank you for choosing AeroPulse!'),
         ('55555555-5555-4555-8555-555555555503', $2, $3, 5, 'Saved my lower back during long builds', 'Assembly took 12 minutes and the dynamic lumbar tension feels great.', NULL)
       ON CONFLICT (order_item_id) DO NOTHING`,
      [demoItem1, demoItem2, SEED_IDS.customer1]
    );

    // Seed browsing events so recommendations have collaborative patterns immediately
    const browsePairs = [
      [SEED_IDS.customer1, '55555555-5555-4555-8555-555555555501', 'purchase', 6.0],
      [SEED_IDS.customer1, '55555555-5555-4555-8555-555555555503', 'purchase', 6.0],
      [SEED_IDS.customer1, '55555555-5555-4555-8555-555555555502', 'view', 1.0],
      [SEED_IDS.customer2, '55555555-5555-4555-8555-555555555501', 'purchase', 6.0],
      [SEED_IDS.customer2, '55555555-5555-4555-8555-555555555502', 'purchase', 6.0],
      [SEED_IDS.customer2, '55555555-5555-4555-8555-555555555504', 'add_to_cart', 3.0],
    ] as const;

    for (const [cid, pid, evType, weight] of browsePairs) {
      await client.query(
        `INSERT INTO browsing_events (customer_id, session_id, product_id, event_type, weight)
         VALUES ($1, 'seed-session', $2, $3, $4)`,
        [cid, pid, evType, weight]
      );
    }

    await client.query('COMMIT');
    logger.info('Seed completed successfully');
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error({ err }, 'Seed failed');
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1] && process.argv[1].endsWith('seed.ts')) {
  runSeed(process.argv.includes('--force'))
    .then(async () => {
      await pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end();
      process.exit(1);
    });
}
