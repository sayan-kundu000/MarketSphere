from __future__ import annotations

from fastapi.testclient import TestClient

from marketsphere_engine.main import app

client = TestClient(app)


def test_recommendations_cold_start_explainable_fallback():
    res = client.post("/recommendations/for-user", json={"customer_id": "brand-new-user", "limit": 4})
    assert res.status_code == 200
    data = res.json()
    assert data["cold_start"] is True
    assert data["strategy_used"] == "explainable_cold_start"
    assert len(data["recommendations"]) == 4
    first = data["recommendations"][0]
    assert first["reason_badge"]
    assert len(first["factors"]) >= 2


def test_recommendations_personalized_cooccurrence():
    # synth-u3 bought prod-anc-headphones; co-occurrence should lift prod-mech-keyboard / prod-usb-dock
    res = client.post("/recommendations/for-user", json={"customer_id": "synth-u3", "limit": 4})
    assert res.status_code == 200
    data = res.json()
    assert data["cold_start"] is False
    assert data["strategy_used"] == "personalized_hybrid"
    assert len(data["recommendations"]) == 4


def test_recommendations_similar_product_and_missing_product():
    res = client.post("/recommendations/similar/prod-anc-headphones?limit=3")
    assert res.status_code == 200
    data = res.json()
    assert len(data["recommendations"]) == 3
    assert all(item["product_id"] != "prod-anc-headphones" for item in data["recommendations"])

    # Unknown product returns clean empty explainable fallback rather than 500
    res_missing = client.post("/recommendations/similar/does-not-exist?limit=3")
    assert res_missing.status_code == 200
    assert res_missing.json()["recommendations"] == []


def test_engine_health_ready_metrics():
    assert client.get("/health").status_code == 200
    assert client.get("/ready").status_code == 200
    m = client.get("/metrics")
    assert m.status_code == 200
    assert "requests_total" in m.json()["metrics"]
