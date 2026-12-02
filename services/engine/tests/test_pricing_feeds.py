from __future__ import annotations

from fastapi.testclient import TestClient

from marketsphere_engine.main import app

client = TestClient(app)


def test_pricing_quote_main_success_and_penny_allocation():
    payload = {
        "items": [
            {
                "sku_code": "SKU-A",
                "product_id": "p1",
                "seller_id": "s1",
                "category_slug": "electronics",
                "unit_price_cents": 1000,
                "quantity": 1,
                "seller_commission_bps": 1000,
            },
            {
                "sku_code": "SKU-B",
                "product_id": "p2",
                "seller_id": "s2",
                "category_slug": "home-office",
                "unit_price_cents": 1000,
                "quantity": 1,
                "seller_commission_bps": 1500,
            },
            {
                "sku_code": "SKU-C",
                "product_id": "p3",
                "seller_id": "s2",
                "category_slug": "home-office",
                "unit_price_cents": 1000,
                "quantity": 1,
                "seller_commission_bps": 1500,
            },
        ],
        "promotion": {
            "code": "SAVE100",
            "rule_type": "fixed_cents",
            "value": 100,
            "min_order_cents": 2000,
        },
        "shipping_cents": 500,
        "tax_rate_bps": 1000,
    }
    res = client.post("/pricing/quote", json=payload)
    assert res.status_code == 200
    data = res.json()
    assert data["subtotal_cents"] == 3000
    assert data["discount_cents"] == 100
    assert data["promo_applied"] is True
    # Sum of item discounts must equal exact order discount (34 + 33 + 33 = 100)
    assert sum(item["discount_cents"] for item in data["items"]) == 100
    assert data["total_cents"] == (3000 - 100) + 500 + 290
    assert len(data["seller_breakdown"]) == 2


def test_pricing_quote_min_order_boundary_not_met():
    payload = {
        "items": [
            {
                "sku_code": "SKU-A",
                "product_id": "p1",
                "seller_id": "s1",
                "category_slug": "electronics",
                "unit_price_cents": 1500,
                "quantity": 1,
            }
        ],
        "promotion": {
            "code": "BIG500",
            "rule_type": "fixed_cents",
            "value": 500,
            "min_order_cents": 2000,
        },
    }
    res = client.post("/pricing/quote", json=payload)
    assert res.status_code == 200
    data = res.json()
    assert data["promo_applied"] is False
    assert data["discount_cents"] == 0
    assert "Minimum order" in data["promo_reason"]


def test_pricing_quote_invalid_input_returns_422():
    res = client.post("/pricing/quote", json={"items": []})
    assert res.status_code == 422


def test_feed_normalize_deterministic_and_partial_errors():
    csv_text = (
        "raw_sku,title,brand,category,price,currency,stock,variant_name\n"
        " sku-02 , Wireless Mouse Pro , KeyCraft , tech , $49.99 , USD , 15 , Black \n"
        " sku-01 , Desk Lamp Ultra , Lumina , home , 100.00 , EUR , 8 , Warm White \n"
        " bad_row , X , BadBrand , tech , -5 , ZZZ , -2 , Broken "
    )
    res1 = client.post(
        "/feeds/normalize",
        json={"seller_id": "seller-1", "format": "csv", "csv_text": csv_text},
    )
    assert res1.status_code == 200
    d1 = res1.json()
    assert d1["total_rows"] == 3
    assert d1["accepted_count"] == 2
    assert d1["rejected_count"] == 1
    assert d1["items"][0]["sku_code"] == "SKU-01"
    assert d1["items"][0]["price_cents"] == 10800
    assert d1["items"][1]["category_slug"] == "electronics"

    # Reversed valid rows must yield identical SHA-256 deterministic digest
    csv_reversed = (
        "raw_sku,title,brand,category,price,currency,stock,variant_name\n"
        " sku-01 , Desk Lamp Ultra , Lumina , home , 100.00 , EUR , 8 , Warm White \n"
        " sku-02 , Wireless Mouse Pro , KeyCraft , tech , $49.99 , USD , 15 , Black "
    )
    res2 = client.post(
        "/feeds/normalize",
        json={"seller_id": "seller-1", "format": "csv", "csv_text": csv_reversed},
    )
    assert res2.status_code == 200
    assert res2.json()["deterministic_digest"] == d1["deterministic_digest"]


def test_feed_normalize_missing_csv_failure_path():
    res = client.post("/feeds/normalize", json={"seller_id": "seller-1", "format": "csv"})
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"
