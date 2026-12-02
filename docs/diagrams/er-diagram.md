# MarketSphere PostgreSQL ER Diagram

```mermaid
erDiagram
  users ||--o| sellers : owns
  users ||--o{ refresh_tokens : issues
  users ||--o| carts : has
  users ||--o{ orders : places
  sellers ||--o{ products : lists
  sellers ||--o{ seller_suborders : fulfills
  sellers ||--o{ seller_settlements : receives
  categories ||--o{ products : classifies
  products ||--o{ product_skus : has_variants
  product_skus ||--o{ stock_levels : stocked_at
  warehouses ||--o{ stock_levels : stores
  product_skus ||--o{ stock_ledger : audits
  product_skus ||--o{ stock_reservations : reserves
  carts ||--o{ cart_items : contains
  orders ||--o{ seller_suborders : splits_into
  orders ||--o{ order_items : includes
  orders ||--|| payment_intents : pays_with
  orders ||--o{ order_events : logs
  seller_suborders ||--o| shipments : ships_via
  order_items ||--o{ returns : returned_in
  returns ||--o| refunds : refunded_by
  order_items ||--o| reviews : reviewed_by
  promotions ||--o{ promotion_redemptions : claimed_in
```
