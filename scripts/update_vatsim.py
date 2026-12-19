#!/usr/bin/env python3
"""Build the static flight-board data from the public VATSIM Core API.

GitHub Pages cannot read the VATSIM Core API directly because it does not send
Cross-Origin Resource Sharing (CORS) headers. A scheduled GitHub Actions job
runs this script and commits ``vatsim/flights.json`` when a new flight appears.

Only Python's standard library is required.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen


# Change this if you want the board to follow another VATSIM member.
DEFAULT_MEMBER_ID = "1958356"
DEFAULT_MAX_FLIGHTS = 6

API_ROOT = "https://api.vatsim.net/v2"
USER_AGENT = "itsz1shu-vatsim-flight-board/1.0 (+https://itsz1shu.github.io/vatsim/)"
TIMEOUT_SECONDS = 25
MAX_ATTEMPTS = 3

# Short reconnects (a few seconds, occasionally a couple of minutes) are still
# the same VATSIM flight. A longer gap starts a new flight.
SESSION_GAP = timedelta(minutes=5)
MIN_FLIGHT_DURATION = timedelta(minutes=5)

# Used only to attach "unbound" flight plans (connection_id = 0) to a session.
UNBOUND_PLAN_WINDOW = timedelta(hours=6)

TIMEZONE_NAME = "Asia/Shanghai"
TIMEZONE_OFFSET_MINUTES = 480

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "vatsim" / "flights.json"


def fetch_json(url: str) -> Any:
    """Fetch JSON with a few retries for transient VATSIM/network failures."""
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
                if response.status != 200:
                    raise RuntimeError(f"Unexpected HTTP status {response.status} for {url}")
                payload = response.read().decode("utf-8")
            return json.loads(payload)
        except HTTPError as exc:
            last_error = exc
            # A bad member id or URL will not fix itself; fail quickly.
            if 400 <= exc.code < 500 and exc.code != 429:
                raise RuntimeError(f"VATSIM returned HTTP {exc.code} for {url}") from exc
        except (URLError, TimeoutError, json.JSONDecodeError, RuntimeError) as exc:
            last_error = exc

        if attempt < MAX_ATTEMPTS:
            wait_seconds = attempt * 2
            print(
                f"VATSIM request failed (attempt {attempt}/{MAX_ATTEMPTS}): {last_error}. "
                f"Retrying in {wait_seconds}s...",
                file=sys.stderr,
            )
            time.sleep(wait_seconds)

    raise RuntimeError(f"Unable to fetch {url}: {last_error}")


def parse_instant(value: Any) -> datetime | None:
    """Parse an ISO-8601 timestamp and return it in UTC."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def format_utc(value: datetime) -> str:
    return value.astimezone(timezone.utc).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def clean_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())


def plan_id(plan: dict[str, Any]) -> int:
    try:
        return int(plan.get("id") or 0)
    except (TypeError, ValueError):
        return 0


def connection_id(plan: dict[str, Any]) -> int:
    try:
        return int(plan.get("connection_id") or 0)
    except (TypeError, ValueError):
        return 0


def merge_pilot_sessions(items: list[Any]) -> list[dict[str, Any]]:
    """Turn fragmented VATSIM pilot connections into completed flights."""
    by_callsign: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for item in items:
        if not isinstance(item, dict) or item.get("type") != 1:
            continue  # type 1 is a pilot session; type 0 is an ATC session
        started = parse_instant(item.get("start"))
        ended = parse_instant(item.get("end"))
        if started is None or ended is None or ended < started:
            continue
        callsign = clean_text(item.get("callsign")).upper()
        if not callsign:
            continue
        session_id = item.get("id")
        if session_id is None:
            continue
        by_callsign[callsign].append(
            {
                "callsign": callsign,
                "started": started,
                "ended": ended,
                "session_ids": [session_id],
            }
        )

    flights: list[dict[str, Any]] = []
    for callsign, sessions in by_callsign.items():
        sessions.sort(key=lambda session: (session["started"], session["ended"]))
        current: dict[str, Any] | None = None
        for session in sessions:
            if (
                current is not None
                and session["started"] - current["ended"] <= SESSION_GAP
                and session["started"] >= current["started"]
            ):
                current["ended"] = max(current["ended"], session["ended"])
                current["session_ids"].append(session["session_ids"][0])
                continue

            if current is not None:
                flights.append(current)
            current = {
                "callsign": callsign,
                "started": session["started"],
                "ended": session["ended"],
                "session_ids": list(session["session_ids"]),
            }
        if current is not None:
            flights.append(current)

    completed = [
        flight
        for flight in flights
        if flight["ended"] - flight["started"] >= MIN_FLIGHT_DURATION
    ]
    completed.sort(key=lambda flight: (flight["started"], flight["ended"]), reverse=True)
    return completed


def find_flight_plan(
    flight: dict[str, Any],
    plans: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Match a flight with its flight plan, preferring the session id link."""
    session_ids = set(flight["session_ids"])
    linked = [plan for plan in plans if connection_id(plan) in session_ids]
    if linked:
        return max(
            linked,
            key=lambda plan: (parse_instant(plan.get("filed")) or datetime.min.replace(tzinfo=timezone.utc), plan_id(plan)),
        )

    # Pre-filed plans have connection_id 0. Match those by callsign and the
    # filing time closest to the session start. Plans explicitly linked to a
    # different session are never borrowed.
    candidates: list[tuple[timedelta, int, dict[str, Any]]] = []
    for plan in plans:
        if connection_id(plan) != 0:
            continue
        if clean_text(plan.get("callsign")).upper() != flight["callsign"]:
            continue
        if not clean_text(plan.get("dep")) or not clean_text(plan.get("arr")):
            continue
        filed = parse_instant(plan.get("filed"))
        if filed is None:
            continue
        distance = abs(filed - flight["started"])
        if distance <= UNBOUND_PLAN_WINDOW:
            candidates.append((distance, -plan_id(plan), plan))

    if not candidates:
        return None
    candidates.sort(key=lambda candidate: (candidate[0], candidate[1]))
    return candidates[0][2]


def build_board(
    history: Any,
    plans: Any,
    member_id: str,
    max_flights: int,
    generated_at: datetime,
) -> dict[str, Any]:
    if not isinstance(history, dict) or not isinstance(history.get("items"), list):
        raise ValueError("Unexpected history response from VATSIM")
    if not isinstance(plans, list):
        raise ValueError("Unexpected flight plan response from VATSIM")

    merged = merge_pilot_sessions(history["items"])
    flights: list[dict[str, Any]] = []

    for flight in merged:
        plan = find_flight_plan(flight, plans)
        if plan is None:
            continue

        departure = clean_text(plan.get("dep")).upper()
        arrival = clean_text(plan.get("arr")).upper()
        if not departure or not arrival:
            continue

        aircraft = clean_text(plan.get("aircraft")).split("/", 1)[0].strip().upper()
        duration_seconds = (flight["ended"] - flight["started"]).total_seconds()
        filed_at = parse_instant(plan.get("filed"))

        record: dict[str, Any] = {
            "id": str(flight["session_ids"][0]),
            "callsign": flight["callsign"],
            "departure": departure,
            "arrival": arrival,
            "aircraft": aircraft or "----",
            "startedAt": format_utc(flight["started"]),
            "endedAt": format_utc(flight["ended"]),
            "durationMinutes": int(round(duration_seconds / 60)),
            "route": clean_text(plan.get("route")),
            "flightRules": clean_text(plan.get("flight_type")).upper(),
            "cruiseAltitude": clean_text(plan.get("altitude")),
            "cruiseSpeed": clean_text(plan.get("cruisespeed")),
        }
        if filed_at is not None:
            record["filedAt"] = format_utc(filed_at)
        flights.append(record)
        if len(flights) >= max_flights:
            break

    return {
        "schemaVersion": 1,
        "memberId": str(member_id),
        "generatedAt": format_utc(generated_at),
        "timezone": TIMEZONE_NAME,
        "timezoneOffsetMinutes": TIMEZONE_OFFSET_MINUTES,
        "source": "VATSIM Core API",
        "sourceUrl": f"{API_ROOT}/members/{quote(str(member_id))}/history",
        "flights": flights,
    }


def data_signature(board: dict[str, Any]) -> str:
    """Compare the meaningful content, ignoring the timestamp of unchanged runs."""
    comparable = {
        "schemaVersion": board.get("schemaVersion"),
        "memberId": board.get("memberId"),
        "timezone": board.get("timezone"),
        "timezoneOffsetMinutes": board.get("timezoneOffsetMinutes"),
        "flights": board.get("flights"),
    }
    return json.dumps(comparable, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def write_atomic(path: Path, board: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(board, ensure_ascii=False, indent=2) + "\n"
    handle, temporary_name = tempfile.mkstemp(
        prefix=path.name + ".",
        suffix=".tmp",
        dir=str(path.parent),
    )
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
        os.replace(temporary_name, path)
    finally:
        if os.path.exists(temporary_name):
            os.unlink(temporary_name)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--member-id",
        default=os.environ.get("VATSIM_CID", DEFAULT_MEMBER_ID),
        help=f"VATSIM member id (default: {DEFAULT_MEMBER_ID})",
    )
    parser.add_argument(
        "--max-flights",
        type=int,
        default=int(os.environ.get("VATSIM_MAX_FLIGHTS", DEFAULT_MAX_FLIGHTS)),
        help=f"number of recent flights on the board (default: {DEFAULT_MAX_FLIGHTS})",
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="output JSON path")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="print the generated JSON without changing the output file",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.max_flights < 1:
        raise ValueError("--max-flights must be at least 1")

    member = quote(str(args.member_id).strip(), safe="")
    if not member:
        raise ValueError("VATSIM member id must not be empty")

    print(f"Fetching VATSIM pilot history and flight plans for member {member}...")
    history = fetch_json(f"{API_ROOT}/members/{member}/history?limit=1000")
    plans = fetch_json(f"{API_ROOT}/members/{member}/flightplans")

    now = datetime.now(timezone.utc)
    board = build_board(history, plans, str(args.member_id).strip(), args.max_flights, now)
    output: Path = args.output

    if args.dry_run:
        print(json.dumps(board, ensure_ascii=False, indent=2))
        return 0

    previous: dict[str, Any] | None = None
    if output.exists():
        try:
            with output.open("r", encoding="utf-8") as stream:
                previous = json.load(stream)
        except (OSError, json.JSONDecodeError):
            previous = None

    if isinstance(previous, dict) and data_signature(previous) == data_signature(board):
        print(f"No flight changes; keeping {output.name} as it is.")
        return 0

    write_atomic(output, board)
    print(f"Wrote {len(board['flights'])} flights to {output}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1)
