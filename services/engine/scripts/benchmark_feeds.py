"""Benchmark script for Assessment 05: deterministic pricing & bulk feed normalization."""

from __future__ import annotations

import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src"))

from marketsphere_engine.feeds import normalize_catalog_feed
from marketsphere_engine.models import FeedNormalizeRequest


def run_benchmark(row_count: int = 5000) -> dict[str, float | int | str]:
    rows = [
        {
            "raw_sku": f"ms_bench_{i:05d}",
            "title": f"  Ergonomic  Workspace Item {i}  ",
            "brand": "MarketCraft",
            "category": "tech" if i % 2 == 0 else "home",
            "price": f"${(19.99 + (i % 50)):.2f}",
            "currency": "USD" if i % 3 != 0 else "EUR",
            "stock": (i * 7) % 250,
            "attributes": {"color": "slate" if i % 2 == 0 else "silver"},
        }
        for i in range(row_count)
    ]
    req_forward = FeedNormalizeRequest(seller_id="seller-bench-01", format="json", rows=rows)
    req_reversed = FeedNormalizeRequest(seller_id="seller-bench-01", format="json", rows=list(reversed(rows)))

    t0 = time.perf_counter()
    res1 = normalize_catalog_feed(req_forward)
    elapsed_ms = (time.perf_counter() - t0) * 1000

    res2 = normalize_catalog_feed(req_reversed)
    assert res1.deterministic_digest == res2.deterministic_digest, "Feed normalization must be order-independent!"

    rows_per_sec = round(row_count / (elapsed_ms / 1000.0), 2)
    return {
        "rows_processed": res1.accepted_count,
        "elapsed_ms": round(elapsed_ms, 2),
        "rows_per_second": rows_per_sec,
        "digest": res1.deterministic_digest,
    }


if __name__ == "__main__":
    report = run_benchmark()
    print(f"Benchmark completed: {report}")
