#!/usr/bin/env python3
"""Build the complete VATSIM flight archive for the "更多记录" page.

The v2 Core API only exposes the most recent 50 flight plans. The older public
Ratings API still returns all connections and all filed plans for a member, so
the archive uses those two endpoints and reuses the merging / matching logic
from update_vatsim.py. The public Ratings API is rate limited, so requests are
retried after the server-provided Retry-After delay.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


# Allow `python scripts/update_vatsim_archive.py` from the repository root.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from update_vatsim import (  # noqa: E402
    DEFAULT_MEMBER_ID,
    clean_text,
    find_flight_plan,
    format_utc,
    merge_pilot_sessions,
    parse_instant,
    write_atomic,
)


API_ROOT = "https://api.vatsim.net/api/ratings"
USER_AGENT = "itsz1shu-vatsim-flight-board/1.0 (+https://itsz1shu.github.io/vatsim/)"
TIMEOUT_SECONDS = 40
MAX_ATTEMPTS = 4
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "vatsim" / "archive.json"


def fetch_ratings_json(url: str) -> Any:
    """Fetch the rate-limited Ratings API with Retry-After support."""
    last_error: Exception | None = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        request = Request(
            url,
            headers={
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
        try:
            with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                payload = response.read().decode("utf-8")
            return json.loads(payload)
        except HTTPError as exc:
            last_error = exc
            if exc.code == 429 and attempt < MAX_ATTEMPTS:
                retry_after = exc.headers.get("Retry-After") if exc.headers else None
                try:
                    wait_seconds = int(float(retry_after)) + 2
                except (TypeError, ValueError):
                    wait_seconds = 60
                wait_seconds = min(max(wait_seconds, 5), 125)
                print(
                    f"VATSIM Ratings API is rate-limited; waiting {wait_seconds}s "
                    f"(attempt {attempt}/{MAX_ATTEMPTS})...",
                    file=sys.stderr,
                )
                time.sleep(wait_seconds)
                continue
            if 500 <= exc.code < 600 and attempt < MAX_ATTEMPTS:
                time.sleep(attempt * 3)
                continue
            raise RuntimeError(f"VATSIM Ratings API returned HTTP {exc.code} for {url}") from exc
        except (URLError, TimeoutError, json.JSONDecodeError) as exc:
            last_error = exc
            if attempt < MAX_ATTEMPTS:
                time.sleep(attempt * 3)
                continue
    raise RuntimeError(f"Unable to fetch {url}: {last_error}")


def unwrap_results(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, dict) and isinstance(payload.get("results"), list):
        return payload["results"]
    if isinstance(payload, list):
        return payload
    raise ValueError("Unexpected VATSIM Ratings API response")


def build_archive(
    connections: list[Any],
    plans: list[Any],
    member_id: str,
    generated_at: datetime,
) -> dict[str, Any]:
    merged = merge_pilot_sessions(connections)
    records: list[dict[str, Any]] = []

    for flight in merged:
        plan = find_flight_plan(flight, plans)
        record: dict[str, Any] = {
            "id": str(flight["session_ids"][0]),
            "callsign": flight["callsign"],
            "startedAt": format_utc(flight["started"]),
            "endedAt": format_utc(flight["ended"]),
            "durationMinutes": int(round((flight["ended"] - flight["started"]).total_seconds() / 60)),
            "planMatched": plan is not None,
            "departure": "----",
            "arrival": "----",
            "aircraft": "----",
            "route": "",
            "flightRules": "",
            "cruiseAltitude": "",
            "cruiseSpeed": "",
        }

        if plan is not None:
            record["departure"] = clean_text(plan.get("dep")).upper() or "----"
            record["arrival"] = clean_text(plan.get("arr")).upper() or "----"
            record["aircraft"] = clean_text(plan.get("aircraft")).split("/", 1)[0].strip().upper() or "----"
            record["route"] = clean_text(plan.get("route"))
            record["flightRules"] = clean_text(plan.get("flight_type")).upper()
            record["cruiseAltitude"] = clean_text(plan.get("altitude"))
            record["cruiseSpeed"] = clean_text(plan.get("cruisespeed"))
            filed_at = parse_instant(plan.get("filed"))
            if filed_at is not None:
                record["filedAt"] = format_utc(filed_at)
        records.append(record)

    with_plan = sum(1 for record in records if record["planMatched"])
    coverage_from = format_utc(merged[-1]["started"]) if merged else ""
    coverage_to = format_utc(merged[0]["ended"]) if merged else ""
    return {
        "schemaVersion": 1,
        "memberId": str(member_id),
        "generatedAt": format_utc(generated_at),
        "timezone": "Asia/Shanghai",
        "timezoneOffsetMinutes": 480,
        "source": "VATSIM Ratings API (v1) · connections + flight plans",
        "sourceUrl": f"{API_ROOT}/{member_id}/connections",
        "coverage": {"from": coverage_from, "to": coverage_to},
        "summary": {
            "total": len(records),
            "withPlan": with_plan,
            "withoutPlan": len(records) - with_plan,
        },
        "flights": records,
    }


def data_signature(document: dict[str, Any]) -> str:
    comparable = {
        "schemaVersion": document.get("schemaVersion"),
        "memberId": document.get("memberId"),
        "timezone": document.get("timezone"),
        "coverage": document.get("coverage"),
        "flights": document.get("flights"),
    }
    return json.dumps(comparable, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--member-id", default=os.environ.get("VATSIM_CID", DEFAULT_MEMBER_ID))
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--strict", action="store_true", help="fail if the Ratings API is unavailable")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    member = str(args.member_id).strip()
    if not member:
        raise ValueError("VATSIM member id must not be empty")

    print(f"Building the VATSIM flight archive for member {member}...")
    try:
        connections_payload = fetch_ratings_json(f"{API_ROOT}/{member}/connections")
        plans_payload = fetch_ratings_json(f"{API_ROOT}/{member}/flight_plans")
        connections = unwrap_results(connections_payload)
        plans = unwrap_results(plans_payload)
    except (RuntimeError, ValueError) as error:
        print(f"warning: {error}. Keeping the previous archive.json snapshot.", file=sys.stderr)
        return 1 if args.strict else 0

    archive = build_archive(connections, plans, member, datetime.now(timezone.utc))
    if args.dry_run:
        print(json.dumps(archive, ensure_ascii=False, indent=2))
        return 0

    output: Path = args.output
    previous: dict[str, Any] | None = None
    if output.exists():
        try:
            with output.open("r", encoding="utf-8") as stream:
                previous = json.load(stream)
        except (OSError, json.JSONDecodeError):
            previous = None

    if isinstance(previous, dict) and data_signature(previous) == data_signature(archive):
        print(f"No archive changes; keeping {output.name} as it is.")
        return 0

    write_atomic(output, archive)
    print(
        f"Wrote {archive['summary']['total']} flights "
        f"({archive['summary']['withPlan']} with a flight plan) to {output}"
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1)
