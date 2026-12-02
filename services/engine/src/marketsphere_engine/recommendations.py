from __future__ import annotations

import math
from collections import defaultdict

from marketsphere_engine.models import (
    CatalogProductFeatures,
    InteractionEvent,
    RecommendationFactor,
    RecommendationForUserRequest,
    RecommendationResponse,
    RecommendedProduct,
)

EVENT_WEIGHTS = {"view": 1.0, "add_to_cart": 3.0, "purchase": 6.0}

# Built-in synthetic catalog & behavioral baseline so standalone queries always work
SYNTHETIC_CATALOG: list[CatalogProductFeatures] = [
    CatalogProductFeatures(
        product_id="prod-anc-headphones",
        title="AeroPulse ANC Wireless Headphones",
        slug="aeropulse-anc-wireless-headphones",
        category_slug="electronics",
        brand="AeroPulse",
        price_cents=19900,
        avg_rating=4.8,
        review_count=142,
        in_stock=True,
        tags=["audio", "wireless", "bluetooth", "noise-cancelling"],
    ),
    CatalogProductFeatures(
        product_id="prod-mech-keyboard",
        title="KeyCraft Pro 75% Mechanical Keyboard",
        slug="keycraft-pro-75-mechanical-keyboard",
        category_slug="electronics",
        brand="KeyCraft",
        price_cents=12900,
        avg_rating=4.7,
        review_count=98,
        in_stock=True,
        tags=["keyboard", "desk", "wireless", "ergonomic"],
    ),
    CatalogProductFeatures(
        product_id="prod-ergo-chair",
        title="LumbarFlow Mesh Ergonomic Chair",
        slug="lumbarflow-mesh-ergonomic-chair",
        category_slug="home-office",
        brand="LumbarFlow",
        price_cents=34900,
        avg_rating=4.6,
        review_count=64,
        in_stock=True,
        tags=["chair", "desk", "ergonomic", "office"],
    ),
    CatalogProductFeatures(
        product_id="prod-usb-dock",
        title="VoltHub 11-in-1 Thunderbolt Desk Dock",
        slug="volthub-11-in-1-thunderbolt-desk-dock",
        category_slug="electronics",
        brand="VoltHub",
        price_cents=8900,
        avg_rating=4.5,
        review_count=76,
        in_stock=True,
        tags=["usb-c", "desk", "charging", "laptop"],
    ),
    CatalogProductFeatures(
        product_id="prod-smart-watch",
        title="StrideCore GPS Fitness Watch",
        slug="stridecore-gps-fitness-watch",
        category_slug="sports",
        brand="StrideCore",
        price_cents=17900,
        avg_rating=4.4,
        review_count=51,
        in_stock=True,
        tags=["fitness", "watch", "wireless", "gps"],
    ),
    CatalogProductFeatures(
        product_id="prod-espresso-maker",
        title="BaristaMini Compact Espresso Brewer",
        slug="baristamini-compact-espresso-brewer",
        category_slug="home-office",
        brand="BaristaMini",
        price_cents=24900,
        avg_rating=4.9,
        review_count=115,
        in_stock=True,
        tags=["kitchen", "coffee", "appliance"],
    ),
]

SYNTHETIC_EVENTS: list[InteractionEvent] = [
    InteractionEvent(customer_id="synth-u1", product_id="prod-anc-headphones", event_type="purchase", weight=6.0),
    InteractionEvent(customer_id="synth-u1", product_id="prod-mech-keyboard", event_type="purchase", weight=6.0),
    InteractionEvent(customer_id="synth-u1", product_id="prod-usb-dock", event_type="add_to_cart", weight=3.0),
    InteractionEvent(customer_id="synth-u2", product_id="prod-mech-keyboard", event_type="purchase", weight=6.0),
    InteractionEvent(customer_id="synth-u2", product_id="prod-ergo-chair", event_type="purchase", weight=6.0),
    InteractionEvent(customer_id="synth-u2", product_id="prod-usb-dock", event_type="view", weight=1.0),
    InteractionEvent(customer_id="synth-u3", product_id="prod-anc-headphones", event_type="purchase", weight=6.0),
    InteractionEvent(customer_id="synth-u3", product_id="prod-smart-watch", event_type="add_to_cart", weight=3.0),
    InteractionEvent(customer_id="synth-u4", product_id="prod-espresso-maker", event_type="purchase", weight=6.0),
    InteractionEvent(customer_id="synth-u4", product_id="prod-ergo-chair", event_type="view", weight=1.0),
]


def _cold_start_score(product: CatalogProductFeatures, popularity_map: dict[str, float]) -> tuple[float, list[RecommendationFactor], str]:
    pop = popularity_map.get(product.product_id, 0.0)
    # Bayesian damped rating score: pulls low-review items smoothly toward 4.0 prior
    prior_mean = 4.0
    m = 10.0
    bayesian_rating = ((product.review_count * product.avg_rating) + (m * prior_mean)) / (product.review_count + m)
    pop_norm = math.log1p(pop) * 0.65
    stock_bonus = 1.0 if product.in_stock else -5.0
    score = round(bayesian_rating + pop_norm + stock_bonus, 4)

    factors = [
        RecommendationFactor(
            signal="bayesian_rating",
            weight=round(bayesian_rating, 3),
            detail=f"{product.avg_rating:.1f} stars across {product.review_count} verified reviews",
        ),
        RecommendationFactor(
            signal="marketplace_popularity",
            weight=round(pop_norm, 3),
            detail=f"Interaction velocity score {pop:.1f} across catalog views and orders",
        ),
        RecommendationFactor(
            signal="availability",
            weight=stock_bonus,
            detail="Ready to ship from active warehouse stock" if product.in_stock else "Currently out of stock",
        ),
    ]
    badge = f"Top-rated in {product.category_slug.replace('-', ' ').title()}" if product.avg_rating >= 4.6 else "Trending across verified buyers"
    return score, factors, badge


def recommend_for_user(req: RecommendationForUserRequest) -> RecommendationResponse:
    catalog = req.catalog or SYNTHETIC_CATALOG
    events = req.events or SYNTHETIC_EVENTS
    excluded = set(req.exclude_product_ids)
    catalog_by_id = {p.product_id: p for p in catalog}

    popularity: dict[str, float] = defaultdict(float)
    user_products: dict[str, float] = defaultdict(float)
    product_users: dict[str, dict[str, float]] = defaultdict(dict)

    for ev in events:
        score_w = ev.weight * EVENT_WEIGHTS.get(ev.event_type, 1.0)
        popularity[ev.product_id] += score_w
        product_users[ev.product_id][ev.customer_id] = max(
            product_users[ev.product_id].get(ev.customer_id, 0.0), score_w
        )
        if req.customer_id and ev.customer_id == req.customer_id:
            user_products[ev.product_id] += score_w

    candidates = [p for p in catalog if p.product_id not in excluded and p.in_stock]
    if not candidates:
        candidates = [p for p in catalog if p.product_id not in excluded]

    # Cold-start fallback when customer_id is absent or has no browsing/purchase history
    if not req.customer_id or not user_products:
        scored_cold: list[RecommendedProduct] = []
        for prod in candidates:
            sc, factors, badge = _cold_start_score(prod, popularity)
            scored_cold.append(
                RecommendedProduct(
                    product_id=prod.product_id,
                    title=prod.title,
                    slug=prod.slug,
                    category_slug=prod.category_slug,
                    score=sc,
                    strategy="explainable_cold_start",
                    reason_badge=badge,
                    factors=factors,
                )
            )
        scored_cold.sort(key=lambda r: (-r.score, r.product_id))
        return RecommendationResponse(
            customer_id=req.customer_id,
            strategy_used="explainable_cold_start",
            cold_start=True,
            recommendations=scored_cold[: req.limit],
        )

    # Collaborative co-occurrence + category/tag affinity
    user_categories = {
        catalog_by_id[pid].category_slug
        for pid in user_products
        if pid in catalog_by_id
    }
    user_tags = {
        tag
        for pid in user_products
        if pid in catalog_by_id
        for tag in catalog_by_id[pid].tags
    }

    scored_personal: list[RecommendedProduct] = []
    for prod in candidates:
        if prod.product_id in user_products:
            # Down-rank already strongly interacted items unless catalog is tiny
            already_penalty = -1.5
        else:
            already_penalty = 0.0

        # Co-occurrence cosine similarity against user's interacted products
        cooccur_score = 0.0
        best_anchor_title = ""
        best_anchor_sim = 0.0
        cand_users = product_users.get(prod.product_id, {})
        for anchor_pid, anchor_w in user_products.items():
            if anchor_pid == prod.product_id:
                continue
            anchor_users = product_users.get(anchor_pid, {})
            overlap = set(cand_users.keys()) & set(anchor_users.keys())
            if overlap:
                dot = sum(cand_users[u] * anchor_users[u] for u in overlap)
                norm = math.sqrt(sum(v * v for v in cand_users.values())) * math.sqrt(
                    sum(v * v for v in anchor_users.values())
                )
                sim = (dot / norm) if norm > 0 else 0.0
                contrib = sim * math.log1p(anchor_w)
                cooccur_score += contrib
                if contrib > best_anchor_sim and anchor_pid in catalog_by_id:
                    best_anchor_sim = contrib
                    best_anchor_title = catalog_by_id[anchor_pid].title

        cat_match = 1.4 if prod.category_slug in user_categories else 0.0
        tag_overlap = len(set(prod.tags) & user_tags) * 0.45
        cold_base, cold_factors, _ = _cold_start_score(prod, popularity)
        total = round((cooccur_score * 3.0) + cat_match + tag_overlap + (cold_base * 0.25) + already_penalty, 4)

        if cooccur_score > 0.1 and best_anchor_title:
            strategy = "collaborative_cooccurrence"
            badge = f"Frequently bought with {best_anchor_title[:36]}"
        else:
            strategy = "content_similarity"
            badge = f"Matches your interest in {prod.category_slug.replace('-', ' ').title()}"

        factors = [
            RecommendationFactor(
                signal="cooccurrence_similarity",
                weight=round(cooccur_score * 3.0, 3),
                detail=f"Co-viewed/purchased alongside {best_anchor_title or 'your active items'}",
            ),
            RecommendationFactor(
                signal="category_and_tag_affinity",
                weight=round(cat_match + tag_overlap, 3),
                detail=f"Category '{prod.category_slug}' and {len(set(prod.tags) & user_tags)} matching attributes",
            ),
            cold_factors[0],
        ]
        scored_personal.append(
            RecommendedProduct(
                product_id=prod.product_id,
                title=prod.title,
                slug=prod.slug,
                category_slug=prod.category_slug,
                score=total,
                strategy=strategy,
                reason_badge=badge,
                factors=factors,
            )
        )

    scored_personal.sort(key=lambda r: (-r.score, r.product_id))
    return RecommendationResponse(
        customer_id=req.customer_id,
        strategy_used="personalized_hybrid",
        cold_start=False,
        recommendations=scored_personal[: req.limit],
    )


def recommend_similar_products(
    target_product_id: str,
    catalog: list[CatalogProductFeatures] | None = None,
    events: list[InteractionEvent] | None = None,
    limit: int = 4,
) -> RecommendationResponse:
    items = catalog or SYNTHETIC_CATALOG
    ev_list = events or SYNTHETIC_EVENTS
    by_id = {p.product_id: p for p in items}
    target = by_id.get(target_product_id)
    if target is None:
        return RecommendationResponse(
            customer_id=None,
            strategy_used="explainable_cold_start",
            cold_start=True,
            recommendations=[],
        )

    popularity: dict[str, float] = defaultdict(float)
    for ev in ev_list:
        popularity[ev.product_id] += ev.weight * EVENT_WEIGHTS.get(ev.event_type, 1.0)

    target_tags = set(target.tags)
    results: list[RecommendedProduct] = []
    for cand in items:
        if cand.product_id == target_product_id:
            continue
        same_cat = 2.5 if cand.category_slug == target.category_slug else 0.0
        shared_tags = target_tags & set(cand.tags)
        tag_score = len(shared_tags) * 0.9
        price_ratio = 1.0 - min(
            1.0, abs(cand.price_cents - target.price_cents) / max(target.price_cents, 1)
        )
        cold_score, _, _ = _cold_start_score(cand, popularity)
        score = round(same_cat + tag_score + (price_ratio * 0.8) + (cold_score * 0.2), 4)
        badge = (
            f"Similar in {target.category_slug.replace('-', ' ').title()}"
            if same_cat > 0
            else "Complementary pick"
        )
        results.append(
            RecommendedProduct(
                product_id=cand.product_id,
                title=cand.title,
                slug=cand.slug,
                category_slug=cand.category_slug,
                score=score,
                strategy="content_similarity" if (same_cat > 0 or shared_tags) else "explainable_cold_start",
                reason_badge=badge,
                factors=[
                    RecommendationFactor(
                        signal="category_match",
                        weight=same_cat,
                        detail=f"Same category ({cand.category_slug})" if same_cat else "Cross-category complementary",
                    ),
                    RecommendationFactor(
                        signal="shared_attributes",
                        weight=round(tag_score, 3),
                        detail=f"Shared tags: {', '.join(sorted(shared_tags)) or 'none'}",
                    ),
                ],
            )
        )

    results.sort(key=lambda r: (-r.score, r.product_id))
    return RecommendationResponse(
        customer_id=None,
        strategy_used="item_similarity",
        cold_start=False,
        recommendations=results[:limit],
    )
