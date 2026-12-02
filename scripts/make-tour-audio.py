"""Generate male-voice narration audio clips for the MarketSphere website tour video."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

import edge_tts
import imageio_ffmpeg

ROOT = Path(__file__).resolve().parents[1]
TOUR_DIR = ROOT / ".runtime" / "tour"
TOUR_DIR.mkdir(parents=True, exist_ok=True)

MALE_VOICE = "en-US-AndrewNeural"

CHAPTERS = [
    {
        "id": "01_intro",
        "title": "01. Welcome to MarketSphere (Project Overview)",
        "text": (
            "Hello and welcome to this complete guided tour of MarketSphere, Project 04, hosted under GitHub account sayan-kundu000. "
            "In super simple words, MarketSphere is a full multi-vendor online marketplace where many independent brands sell their products together in one shared store. "
            "Unlike a simple single-shop website, MarketSphere handles five distinct user roles: Customer, Seller, Warehouse Operator, Support Agent, and Marketplace Admin. "
            "It delivers all thirteen core commerce modules from product catalog and variants, to seller onboarding, multi-warehouse inventory, carts, atomic checkout, orders, promo codes, sandbox payments, shipping labels, returns, verified reviews, and seller settlements."
        ),
    },
    {
        "id": "02_techstack",
        "title": "02. Full Technology Stack & Architecture",
        "text": (
            "Let us understand the technology stack powering what you see on localhost port 3000. "
            "The user interface is built with React, Next.js App Router, TypeScript, and Tailwind CSS, using TanStack Query for fast server caching and Zod for form validation. "
            "Behind Next.js sits our core commerce API built with Node.js, Express, and TypeScript, which acts as the secure gatekeeper for authentication, role permissions, and database transactions. "
            "Our single source of truth is PostgreSQL, holding twenty-three tables across six numbered SQL migrations with strict row locks and check rules so stock never goes negative. "
            "Next to Express runs a separate Python FastAPI engine using Pydantic for deterministic penny-exact discount and commission math, bulk spreadsheet cleaning, and smart product recommendations. "
            "Finally, Redis and BullMQ run background workers for freeing expired unpaid carts, delivering sandbox emails, and recovering failed shipping callbacks, all packaged with Docker Compose and automated GitHub Actions CI/CD."
        ),
    },
    {
        "id": "03_storefront",
        "title": "03. Storefront Discovery & FastAPI Recommendations",
        "text": (
            "Right here on the storefront home page, shoppers can search using PostgreSQL full-text indexes, filter by Electronics, Home and Office, Sports, or Accessories, filter by in-stock items, and sort by price or buyer rating. "
            "Notice how fast and clean the layout responds while loading real available inventory counts summed across our Newark and Oakland warehouses. "
            "Scrolling down to the Recommended For You shelf, you see our Python FastAPI discovery service in action. "
            "Every single recommended item displays a clear reason badge explaining why it appeared, such as Top-rated in Electronics, powered by Bayesian rating smoothing and collaborative co-occurrence weights when user history exists."
        ),
    },
    {
        "id": "04_product_detail",
        "title": "04. Product Variants, Live Stock & Last-Unit Lock Protection",
        "text": (
            "Let us open AeroPulse ANC Wireless Headphones to see how variants and inventory locks work. "
            "Every product separates its main description from individual variant SKUs like Matte Black and Arctic Silver. "
            "When we switch to Arctic Silver, notice the clear amber alert: only one unit remains available! "
            "If two shoppers try buying this exact last unit at the exact same millisecond, PostgreSQL row-level locking via SELECT FOR UPDATE guarantees only one buyer wins while the second buyer receives a polite conflict message with zero overselling."
        ),
    },
    {
        "id": "05_cart_checkout",
        "title": "05. Role Switcher, Promo Math & Atomic Checkout",
        "text": (
            "In the header, our one-click demo role switcher logs in with real encrypted JWT access tokens and rotating refresh token families. "
            "Let us sign in as Customer Aarav Patel, add VoltHub Thunderbolt Desk Dock to the cart, and open the Shopping Cart page. "
            "Applying coupon WELCOME10 calls our Python pricing engine, which calculates the exact ten percent discount and eight percent tax down to the single penny using largest-remainder integer math. "
            "At Checkout, every request sends an Idempotency-Key header so accidental double clicks never create duplicate orders, and you can even test instant approval, fifteen-minute pending reservations, duplicate webhook testing, or card declines."
        ),
    },
    {
        "id": "06_orders_tracking",
        "title": "06. Multi-Seller Order Splitting & Return Requests",
        "text": (
            "Once placed, the Order Detail screen shows how MarketSphere splits a multi-vendor checkout automatically into separate seller suborders with distinct platform commissions and net seller earnings. "
            "Customers see their payment intent status, carrier tracking numbers, and an unbroken audit timeline tracking every step from creation to delivery. "
            "After delivery, verified buyers can post product reviews or open partial line-item return requests directly from this page."
        ),
    },
    {
        "id": "07_seller_portal",
        "title": "07. Seller Portal & Python Bulk CSV Normalization",
        "text": (
            "Now let us switch roles to Seller AeroPulse and open the Seller Portal. "
            "Strict seller isolation middleware ensures AeroPulse sees only their own products, suborders, returns, and payouts, never touching LumbarFlow data. "
            "Sellers can publish new multi-variant products directly, or paste messy multi-currency CSV spreadsheets into the Bulk Feed Normalizer. "
            "Clicking Normalize and Import sends raw rows straight to Python FastAPI, which cleans SKU codes, converts Euros into USD cents deterministically, isolates bad rows, and returns a verifiable SHA-256 digest."
        ),
    },
    {
        "id": "08_warehouse",
        "title": "08. Warehouse Console, Stock Ledger & Carrier Sandbox",
        "text": (
            "Switching to the Warehouse Operator Console lets staff monitor physical on-hand stock, active checkout reservations, and net sellable quantities across regional hubs. "
            "Warehouse supervisors can restock units safely with idempotency protection, sweep overdue abandoned reservations back onto shelves, create sandbox carrier shipping labels, and trigger carrier delivery callbacks—or even simulate a transient 502 callback outage."
        ),
    },
    {
        "id": "09_support_refunds",
        "title": "09. Support Desk, Webhook Deduplication & Idempotent Refunds",
        "text": (
            "Next is the Support Agent Console, where Clara handles customer return tickets, inspects HMAC-verified webhook deduplication logs, and reviews the transactional email outbox. "
            "When issuing a refund, agents choose whether returned units go back onto sellable shelves or into damaged write-offs, while PostgreSQL unique return constraints guarantee clicking refund twice never pays out double money."
        ),
    },
    {
        "id": "10_admin_api",
        "title": "10. Admin Governance, DLQ Recovery & Interactive Swagger API Docs",
        "text": (
            "Switching to Marketplace Admin opens executive KPIs, seller onboarding approvals for pending vendors like NordicGear, automated seller settlement batch generation, and BullMQ dead-letter job recovery. "
            "And opening slash api-docs right on localhost port 3000 reveals our complete interactive OpenAPI Swagger documentation covering every endpoint alongside our Postman collection."
        ),
    },
    {
        "id": "11_usecases_closing",
        "title": "11. Real-World Use Cases, Resilience & Summary",
        "text": (
            "Across real-world retail use cases—from viral limited flash drops and multi-brand office bundles to international Euro vendor feeds, carrier outage healing, and accurate seller payouts—MarketSphere keeps data safe, fast, and auditable. "
            "Backed by automated Python pytest suites, real PostgreSQL race tests, Playwright browser checks, six Assessment 15 incident simulations, verified backups, Docker isolation, and our thirty-seven-page guide, MarketSphere is ready for evaluation. "
            "Thank you for watching this complete MarketSphere website tour."
        ),
    },
]


def get_duration(ffprobe_or_ffmpeg: str, media_path: Path) -> float:
    res = subprocess.run(
        [ffprobe_or_ffmpeg, "-i", str(media_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    for line in res.stderr.splitlines():
        if "Duration:" in line:
            part = line.split("Duration:")[1].split(",")[0].strip()
            h, m, s = part.split(":")
            return int(h) * 3600 + int(m) * 60 + float(s)
    return 10.0


async def synthesize_all():
    ffmpeg_bin = imageio_ffmpeg.get_ffmpeg_exe()
    manifest = []
    for ch in CHAPTERS:
        out_mp3 = TOUR_DIR / f"{ch['id']}.mp3"
        try:
            comm = edge_tts.Communicate(ch["text"], voice=MALE_VOICE, rate="+2%")
            await comm.save(str(out_mp3))
        except Exception as exc:  # noqa: BLE001
            print(f"edge-tts failed ({exc}); falling back to Windows SAPI Microsoft David Desktop", file=sys.stderr)
            out_wav = TOUR_DIR / f"{ch['id']}.wav"
            ps_script = (
                "Add-Type -AssemblyName System.Speech; "
                "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                "$s.SelectVoice('Microsoft David Desktop'); "
                f"$s.SetOutputToWaveFile('{out_wav}'); "
                f"$s.Speak(@'\n{ch['text']}\n'@); $s.Dispose()"
            )
            subprocess.run(["powershell", "-NoProfile", "-Command", ps_script], check=True)
            subprocess.run(
                [ffmpeg_bin, "-y", "-i", str(out_wav), "-c:a", "libmp3lame", "-q:a", "3", str(out_mp3)],
                check=True,
                capture_output=True,
            )

        dur = get_duration(ffmpeg_bin, out_mp3)
        print(f"Synthesized {ch['id']} ({dur:.2f}s) -> {out_mp3.name}")
        manifest.append({**ch, "audio": str(out_mp3), "duration": dur})

    manifest_path = TOUR_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    total_sec = sum(item["duration"] for item in manifest)
    print(f"Total narration duration: {total_sec:.2f}s ({total_sec/60:.2f} min)")


if __name__ == "__main__":
    asyncio.run(synthesize_all())
