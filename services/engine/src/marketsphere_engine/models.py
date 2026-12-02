from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class PricingLineItem(BaseModel):
    sku_code: str = Field(min_length=2, max_length=64)
    product_id: str = Field(min_length=1, max_length=64)
    seller_id: str = Field(min_length=1, max_length=64)
    category_slug: str = Field(min_length=1, max_length=64)
    unit_price_cents: int = Field(gt=0, le=100_000_000)
    quantity: int = Field(gt=0, le=1000)
    seller_commission_bps: int = Field(default=1000, ge=0, le=5000)
    category_commission_bps: int | None = Field(default=None, ge=0, le=5000)


class PromotionRuleInput(BaseModel):
    code: str = Field(min_length=2, max_length=40)
    rule_type: Literal["percentage", "fixed_cents", "category_percentage"]
    value: int = Field(gt=0)
    min_order_cents: int = Field(default=0, ge=0)
    max_discount_cents: int | None = Field(default=None, gt=0)
    category_slug: str | None = None

    @field_validator("code")
    @classmethod
    def normalize_code(cls, v: str) -> str:
        return v.strip().upper()


class PricingQuoteRequest(BaseModel):
    items: list[PricingLineItem] = Field(min_length=1, max_length=100)
    promotion: PromotionRuleInput | None = None
    shipping_cents: int = Field(default=0, ge=0, le=10_000_000)
    tax_rate_bps: int = Field(default=800, ge=0, le=3000)


class PricedLineItem(BaseModel):
    sku_code: str
    product_id: str
    seller_id: str
    quantity: int
    unit_price_cents: int
    gross_cents: int
    discount_cents: int
    taxable_cents: int
    commission_bps: int
    commission_cents: int
    net_seller_cents: int


class SellerCommissionSummary(BaseModel):
    seller_id: str
    gross_cents: int
    discount_cents: int
    commission_cents: int
    net_seller_cents: int


class PricingQuoteResponse(BaseModel):
    subtotal_cents: int
    discount_cents: int
    promo_applied: bool
    promo_reason: str | None
    shipping_cents: int
    tax_cents: int
    total_cents: int
    total_commission_cents: int
    items: list[PricedLineItem]
    seller_breakdown: list[SellerCommissionSummary]


class FeedRowInput(BaseModel):
    raw_sku: str
    title: str
    brand: str = "Generic"
    category: str = "general"
    price: str | float | int
    currency: str = "USD"
    stock: int = 0
    variant_name: str = "Standard"
    attributes: dict[str, Any] = Field(default_factory=dict)


class FeedNormalizeRequest(BaseModel):
    seller_id: str = Field(min_length=1, max_length=64)
    format: Literal["json", "csv"] = "json"
    rows: list[dict[str, Any]] | None = None
    csv_text: str | None = None


class NormalizedFeedItem(BaseModel):
    row_number: int
    sku_code: str
    title: str
    slug: str
    brand: str
    category_slug: str
    variant_name: str
    price_cents: int
    original_currency: str
    normalized_currency: str = "USD"
    stock: int
    attributes: dict[str, str]


class FeedRowError(BaseModel):
    row_number: int
    raw_sku: str | None = None
    error: str


class FeedNormalizeResponse(BaseModel):
    seller_id: str
    total_rows: int
    accepted_count: int
    rejected_count: int
    deterministic_digest: str
    items: list[NormalizedFeedItem]
    errors: list[FeedRowError]


class CatalogProductFeatures(BaseModel):
    product_id: str
    title: str
    slug: str
    category_slug: str
    brand: str
    price_cents: int = Field(ge=0)
    avg_rating: float = Field(default=4.0, ge=0.0, le=5.0)
    review_count: int = Field(default=0, ge=0)
    in_stock: bool = True
    tags: list[str] = Field(default_factory=list)


class InteractionEvent(BaseModel):
    customer_id: str
    product_id: str
    event_type: Literal["view", "add_to_cart", "purchase"]
    weight: float = Field(default=1.0, gt=0.0, le=20.0)


class RecommendationForUserRequest(BaseModel):
    customer_id: str | None = None
    limit: int = Field(default=6, ge=1, le=24)
    catalog: list[CatalogProductFeatures] = Field(default_factory=list)
    events: list[InteractionEvent] = Field(default_factory=list)
    exclude_product_ids: list[str] = Field(default_factory=list)


class RecommendationFactor(BaseModel):
    signal: str
    weight: float
    detail: str


class RecommendedProduct(BaseModel):
    product_id: str
    title: str
    slug: str
    category_slug: str
    score: float
    strategy: Literal["collaborative_cooccurrence", "content_similarity", "explainable_cold_start"]
    reason_badge: str
    factors: list[RecommendationFactor]


class RecommendationResponse(BaseModel):
    customer_id: str | None
    strategy_used: str
    cold_start: bool
    recommendations: list[RecommendedProduct]
