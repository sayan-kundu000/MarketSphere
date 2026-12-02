from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from marketsphere_engine.models import (
    FeedNormalizeRequest,
    FeedNormalizeResponse,
    FeedRowError,
    NormalizedFeedItem,
)

# Deterministic sandbox FX conversion rates to USD
CURRENCY_TO_USD = {
    "USD": Decimal("1.00"),
    "EUR": Decimal("1.08"),
    "GBP": Decimal("1.26"),
    "CAD": Decimal("0.73"),
    "INR": Decimal("0.012"),
}

CATEGORY_ALIASES = {
    "tech": "electronics",
    "gadgets": "electronics",
    "electronics": "electronics",
    "home": "home-office",
    "office": "home-office",
    "home-office": "home-office",
    "furniture": "home-office",
    "apparel": "fashion",
    "clothing": "fashion",
    "fashion": "fashion",
    "fitness": "sports",
    "sports": "sports",
    "audio": "electronics",
    "accessories": "accessories",
}

SKU_CLEAN_RE = re.compile(r"[^A-Z0-9-]+")
SLUG_CLEAN_RE = re.compile(r"[^a-z0-9]+")


def normalize_sku(raw: str) -> str:
    cleaned = SKU_CLEAN_RE.sub("-", raw.strip().upper()).strip("-")
    if len(cleaned) < 3 or len(cleaned) > 64:
        raise ValueError(f"Invalid SKU length after normalization: '{cleaned}'")
    return cleaned


def normalize_slug(title: str, sku: str) -> str:
    base = SLUG_CLEAN_RE.sub("-", title.strip().lower()).strip("-")
    suffix = sku.lower()
    slug = f"{base}-{suffix}" if base else suffix
    return slug[:160]


def normalize_price_to_usd_cents(raw_price: Any, currency: str) -> tuple[int, str]:
    curr = (currency or "USD").strip().upper()
    if curr not in CURRENCY_TO_USD:
        raise ValueError(f"Unsupported currency '{curr}'")
    cleaned = str(raw_price).replace("$", "").replace(",", "").strip()
    try:
        dec = Decimal(cleaned)
    except InvalidOperation as exc:
        raise ValueError(f"Non-numeric price '{raw_price}'") from exc
    if dec <= Decimal(0) or dec > Decimal(1000000):
        raise ValueError(f"Price out of bounds (0, 1000000]: {dec}")
    usd_val = dec * CURRENCY_TO_USD[curr] * Decimal(100)
    cents = int(usd_val.quantize(Decimal(1), rounding=ROUND_HALF_UP))
    if cents <= 0:
        raise ValueError("Converted USD price must be >= 1 cent")
    return cents, curr


def _parse_rows(req: FeedNormalizeRequest) -> list[dict[str, Any]]:
    if req.format == "csv":
        if not req.csv_text or not req.csv_text.strip():
            raise ValueError("csv_text is required when format='csv'")
        reader = csv.DictReader(io.StringIO(req.csv_text.strip()))
        return [dict(row) for row in reader]
    if req.rows is None:
        raise ValueError("rows is required when format='json'")
    return req.rows


def normalize_catalog_feed(req: FeedNormalizeRequest) -> FeedNormalizeResponse:
    raw_rows = _parse_rows(req)
    accepted: list[NormalizedFeedItem] = []
    errors: list[FeedRowError] = []
    seen_skus: set[str] = set()

    for idx, row in enumerate(raw_rows, start=1):
        raw_sku = str(row.get("raw_sku") or row.get("sku") or "").strip()
        try:
            if not raw_sku:
                raise ValueError("Missing sku/raw_sku")
            sku_code = normalize_sku(raw_sku)
            if sku_code in seen_skus:
                raise ValueError(f"Duplicate SKU '{sku_code}' within feed batch")

            title = " ".join(str(row.get("title") or "").split())
            if len(title) < 3 or len(title) > 180:
                raise ValueError("Title must be between 3 and 180 characters")

            brand = " ".join(str(row.get("brand") or "Generic").split())[:80] or "Generic"
            raw_cat = str(row.get("category") or "general").strip().lower()
            category_slug = CATEGORY_ALIASES.get(raw_cat, SLUG_CLEAN_RE.sub("-", raw_cat).strip("-") or "general")

            price_cents, orig_curr = normalize_price_to_usd_cents(row.get("price"), str(row.get("currency") or "USD"))

            try:
                stock = int(str(row.get("stock", 0)).strip())
            except ValueError as exc:
                raise ValueError(f"Invalid integer stock '{row.get('stock')}'") from exc
            if stock < 0 or stock > 100_000:
                raise ValueError(f"Stock out of bounds [0, 100000]: {stock}")

            variant_name = " ".join(str(row.get("variant_name") or row.get("variant") or "Standard").split())[:100]
            raw_attrs = row.get("attributes") or {}
            if isinstance(raw_attrs, str):
                raw_attrs = json.loads(raw_attrs) if raw_attrs.strip() else {}
            if not isinstance(raw_attrs, dict):
                raise TypeError("attributes must be a JSON object")
            clean_attrs = {str(k).strip().lower(): str(v).strip() for k, v in sorted(raw_attrs.items())}

            seen_skus.add(sku_code)
            accepted.append(
                NormalizedFeedItem(
                    row_number=idx,
                    sku_code=sku_code,
                    title=title,
                    slug=normalize_slug(title, sku_code),
                    brand=brand,
                    category_slug=category_slug,
                    variant_name=variant_name,
                    price_cents=price_cents,
                    original_currency=orig_curr,
                    stock=stock,
                    attributes=clean_attrs,
                )
            )
        except Exception as exc:  # noqa: BLE001
            errors.append(FeedRowError(row_number=idx, raw_sku=raw_sku or None, error=str(exc)))

    # Deterministic ordering by SKU code regardless of input shuffle
    accepted.sort(key=lambda item: item.sku_code)
    digest_payload = json.dumps(
        [item.model_dump(exclude={"row_number"}) for item in accepted],
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    digest = hashlib.sha256(digest_payload).hexdigest()

    return FeedNormalizeResponse(
        seller_id=req.seller_id,
        total_rows=len(raw_rows),
        accepted_count=len(accepted),
        rejected_count=len(errors),
        deterministic_digest=digest,
        items=accepted,
        errors=errors,
    )
