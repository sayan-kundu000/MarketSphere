import pg from 'pg';

const c = new pg.Client({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/marketsphere',
});
await c.connect();
await c.query(
  `UPDATE stock_levels SET on_hand = 1, reserved = 0
   WHERE sku_id = '66666666-6666-4666-8666-666666666602'
     AND warehouse_id = '44444444-4444-4444-8444-444444444401'`
);
await c.end();
console.log('Reset AP-ANC-SLV-02 stock to 1 available unit in WH-EAST-01');
