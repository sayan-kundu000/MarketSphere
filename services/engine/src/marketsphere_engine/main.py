from __future__ import annotations

import logging
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from marketsphere_engine.feeds import normalize_catalog_feed
from marketsphere_engine.models import (
    CatalogProductFeatures,
    FeedNormalizeRequest,
    FeedNormalizeResponse,
    InteractionEvent,
    PricingQuoteRequest,
    PricingQuoteResponse,
    RecommendationForUserRequest,
    RecommendationResponse,
)
from marketsphere_engine.pricing import compute_pricing_quote
from marketsphere_engine.recommendations import (
    recommend_for_user,
    recommend_similar_products,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("marketsphere.engine")

app = FastAPI(
    title="MarketSphere Pricing, Feed & Recommendation Engine",
    version="1.0.0",
    description="Deterministic pricing/commission rules, catalog feed normalization, and explainable recommendations.",
)

METRICS = {
    "requests_total": 0,
    "pricing_quotes_total": 0,
    "feeds_normalized_total": 0,
    "recommendations_total": 0,
}


@app.middleware("http")
async def request_id_and_metrics_middleware(request: Request, call_next):
    req_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    start = time.perf_counter()
    METRICS["requests_total"] += 1
    try:
        response = await call_next(request)
    except ValueError as exc:
        return JSONResponse(
            status_code=400,
            content={"ok": False, "requestId": req_id, "error": {"code": "VALIDATION_ERROR", "message": str(exc)}},
        )
    except Exception:
        logger.exception("Unhandled engine error req_id=%s", req_id)
        return JSONResponse(
            status_code=500,
            content={
                "ok": False,
                "requestId": req_id,
                "error": {"code": "INTERNAL_ERROR", "message": "Internal engine processing error"},
            },
        )
    elapsed_ms = round((time.perf_counter() - start) * 1000, 2)
    response.headers["X-Request-Id"] = req_id
    response.headers["X-Process-Time-Ms"] = str(elapsed_ms)
    return response


@app.get("/health")
def health():
    return {"ok": True, "service": "marketsphere-engine", "status": "healthy"}


@app.get("/ready")
def ready():
    return {"ok": True, "service": "marketsphere-engine", "ready": True}


@app.get("/metrics")
def metrics():
    return {"ok": True, "metrics": METRICS}


@app.post("/pricing/quote", response_model=PricingQuoteResponse)
def pricing_quote(payload: PricingQuoteRequest):
    METRICS["pricing_quotes_total"] += 1
    return compute_pricing_quote(payload)


@app.post("/feeds/normalize", response_model=FeedNormalizeResponse)
def feeds_normalize(payload: FeedNormalizeRequest):
    METRICS["feeds_normalized_total"] += 1
    return normalize_catalog_feed(payload)


@app.post("/recommendations/for-user", response_model=RecommendationResponse)
def recommendations_for_user(payload: RecommendationForUserRequest):
    METRICS["recommendations_total"] += 1
    return recommend_for_user(payload)


@app.post("/recommendations/similar/{product_id}", response_model=RecommendationResponse)
def recommendations_similar(
    product_id: str,
    limit: int = 4,
    catalog: list[CatalogProductFeatures] | None = None,
    events: list[InteractionEvent] | None = None,
):
    METRICS["recommendations_total"] += 1
    return recommend_similar_products(product_id, catalog=catalog, events=events, limit=limit)


@app.get("/recommendations/trending", response_model=RecommendationResponse)
def recommendations_trending(limit: int = 6):
    METRICS["recommendations_total"] += 1
    return recommend_for_user(RecommendationForUserRequest(customer_id=None, limit=limit))
