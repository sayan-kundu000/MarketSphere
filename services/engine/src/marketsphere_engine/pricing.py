from __future__ import annotations

from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal

from marketsphere_engine.models import (
    PricedLineItem,
    PricingLineItem,
    PricingQuoteRequest,
    PricingQuoteResponse,
    PromotionRuleInput,
    SellerCommissionSummary,
)


def _bps_amount(base_cents: int, bps: int) -> int:
    """Deterministic integer-cent rounding for basis points (10000 bps = 100%)."""
    if base_cents <= 0 or bps <= 0:
        return 0
    val = (Decimal(base_cents) * Decimal(bps)) / Decimal(10_000)
    return int(val.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def _allocate_discount_proportionally(
    eligible_gross: list[tuple[int, int]], total_discount: int
) -> dict[int, int]:
    """Allocate integer-cent discounts proportionally using largest-remainder method."""
    allocated: dict[int, int] = {idx: 0 for idx, _ in eligible_gross}
    total_base = sum(gross for _, gross in eligible_gross)
    if total_discount <= 0 or total_base <= 0:
        return allocated

    remainders: list[tuple[Decimal, int]] = []
    running_sum = 0
    for idx, gross in eligible_gross:
        exact = (Decimal(total_discount) * Decimal(gross)) / Decimal(total_base)
        floored = int(exact)
        allocated[idx] = floored
        running_sum += floored
        remainders.append((exact - Decimal(floored), idx))

    leftover = total_discount - running_sum
    remainders.sort(key=lambda pair: (-pair[0], pair[1]))
    for _, idx in remainders[:leftover]:
        allocated[idx] += 1
    return allocated


def evaluate_promotion(
    items: list[PricingLineItem], promo: PromotionRuleInput | None
) -> tuple[int, bool, str | None, dict[int, int]]:
    subtotal = sum(item.unit_price_cents * item.quantity for item in items)
    zero_map = {idx: 0 for idx in range(len(items))}
    if promo is None:
        return 0, False, None, zero_map

    if subtotal < promo.min_order_cents:
        return (
            0,
            False,
            f"Minimum order of {promo.min_order_cents} cents required for {promo.code}",
            zero_map,
        )

    if promo.rule_type == "category_percentage":
        if not promo.category_slug:
            return 0, False, "Promotion category_slug missing", zero_map
        eligible = [
            (idx, item.unit_price_cents * item.quantity)
            for idx, item in enumerate(items)
            if item.category_slug.lower() == promo.category_slug.lower()
        ]
        if not eligible:
            return (
                0,
                False,
                f"No items in category '{promo.category_slug}' for {promo.code}",
                zero_map,
            )
        eligible_sum = sum(g for _, g in eligible)
        raw_discount = _bps_amount(eligible_sum, promo.value * 100)
    elif promo.rule_type == "percentage":
        if promo.value > 90:
            return 0, False, "Percentage discount exceeds 90% safety ceiling", zero_map
        eligible = [(idx, item.unit_price_cents * item.quantity) for idx, item in enumerate(items)]
        raw_discount = _bps_amount(subtotal, promo.value * 100)
    else:  # fixed_cents
        eligible = [(idx, item.unit_price_cents * item.quantity) for idx, item in enumerate(items)]
        raw_discount = min(promo.value, subtotal)

    if promo.max_discount_cents is not None:
        raw_discount = min(raw_discount, promo.max_discount_cents)

    raw_discount = min(raw_discount, subtotal)
    allocations = _allocate_discount_proportionally(eligible, raw_discount)
    full_map = {idx: allocations.get(idx, 0) for idx in range(len(items))}
    return raw_discount, raw_discount > 0, None, full_map


def compute_pricing_quote(req: PricingQuoteRequest) -> PricingQuoteResponse:
    subtotal = sum(item.unit_price_cents * item.quantity for item in req.items)
    total_discount, applied, reason, item_discounts = evaluate_promotion(req.items, req.promotion)

    priced_items: list[PricedLineItem] = []
    seller_totals: dict[str, dict[str, int]] = defaultdict(
        lambda: {"gross": 0, "discount": 0, "commission": 0, "net": 0}
    )

    for idx, item in enumerate(req.items):
        gross = item.unit_price_cents * item.quantity
        disc = item_discounts.get(idx, 0)
        taxable = max(0, gross - disc)
        # Category override takes precedence if set higher/lower explicitly; otherwise seller rate
        eff_bps = (
            item.category_commission_bps
            if item.category_commission_bps is not None
            else item.seller_commission_bps
        )
        commission = _bps_amount(taxable, eff_bps)
        net_seller = taxable - commission

        priced_items.append(
            PricedLineItem(
                sku_code=item.sku_code,
                product_id=item.product_id,
                seller_id=item.seller_id,
                quantity=item.quantity,
                unit_price_cents=item.unit_price_cents,
                gross_cents=gross,
                discount_cents=disc,
                taxable_cents=taxable,
                commission_bps=eff_bps,
                commission_cents=commission,
                net_seller_cents=net_seller,
            )
        )

        st = seller_totals[item.seller_id]
        st["gross"] += gross
        st["discount"] += disc
        st["commission"] += commission
        st["net"] += net_seller

    taxable_subtotal = max(0, subtotal - total_discount)
    tax_cents = _bps_amount(taxable_subtotal, req.tax_rate_bps)
    total_cents = taxable_subtotal + req.shipping_cents + tax_cents
    total_commission = sum(p.commission_cents for p in priced_items)

    seller_breakdown = [
        SellerCommissionSummary(
            seller_id=sid,
            gross_cents=vals["gross"],
            discount_cents=vals["discount"],
            commission_cents=vals["commission"],
            net_seller_cents=vals["net"],
        )
        for sid, vals in sorted(seller_totals.items())
    ]

    return PricingQuoteResponse(
        subtotal_cents=subtotal,
        discount_cents=total_discount,
        promo_applied=applied,
        promo_reason=reason,
        shipping_cents=req.shipping_cents,
        tax_cents=tax_cents,
        total_cents=total_cents,
        total_commission_cents=total_commission,
        items=priced_items,
        seller_breakdown=seller_breakdown,
    )
