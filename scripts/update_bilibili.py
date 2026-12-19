#!/usr/bin/env python3
"""Sync recent Bilibili flight videos into a small static snapshot.

The Bilibili space page itself is protected by a slider/captcha and the usual
WBI-signed space endpoints are frequently rate-limited. The public archive
listing endpoint used here has been stable without login, but it is unofficial:
if it is temporarily unavailable this script keeps the previous snapshot and
exits successfully so the VATSIM update is never blocked by Bilibili.

Only Python's standard library is required.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


DEFAULT_MID = "530957345"
MAX_VIDEOS = 12
PAGE_SIZE = 50
MAX_PAGES = 3
ENDPOINT = "https://api.bilibili.com/x/series/recArchivesByKeywords"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36"
)
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "vatsim" / "videos.json"
FLIGHT_MARKERS = (
    "vatsim",
    "x-plane",
    "xplane",
    "x plane",
    "msfs",
    "flight simulator",
    "flight sim",
    "模拟飞行",
    "模拟器",
    "机模",
    "volanta",
    "toliss",
    "pmdg",
)
NON_FLIGHT_MARKERS = (
    "minecraft",
    "我的世界",
    "counter-strike",
    "counter strike",
    "csgo",
    "cs:go",
    "cs2",
)


class BilibiliError(RuntimeError):
    pass


def fetch_json(url: str) -> Any:
    request = Request(
        url,
        headers={
            "Accept": "application/json, text/plain, */*",
            "User-Agent": USER_AGENT,
            "Referer": f"https://space.bilibili.com/{DEFAULT_MID}/video",
        },
    )
    try:
        with urlopen(request, timeout=25) as response:
            payload = response.read().decode("utf-8")
    except (HTTPError, URLError, TimeoutError) as exc:
        raise BilibiliError(f"request failed: {exc}") from exc
    try:
        data = json.loads(payload)
    except json.JSONDecodeError as exc:
        raise BilibiliError("Bilibili returned a non-JSON response (risk control?)") from exc
    if not isinstance(data, dict) or data.get("code") != 0:
        message = data.get("message") if isinstance(data, dict) else "unexpected response"
        raise BilibiliError(f"Bilibili API error: {message}")
    return data.get("data")


def fetch_archives(mid: str) -> list[dict[str, Any]]:
    archives: list[dict[str, Any]] = []
    seen: set[str] = set()
    for page in range(1, MAX_PAGES + 1):
        query = urlencode(
            {
                "mid": mid,
                "keywords": "",
                "ps": PAGE_SIZE,
                "pn": page,
            }
        )
        data = fetch_json(f"{ENDPOINT}?{query}")
        if not isinstance(data, dict) or not isinstance(data.get("archives"), list):
            raise BilibiliError("Unexpected archive list response")
        items = data["archives"]
        for video in items:
            if not isinstance(video, dict):
                continue
            bvid = str(video.get("bvid") or "").strip()
            if bvid and bvid not in seen:
                seen.add(bvid)
                archives.append(video)
        page_info = data.get("page") if isinstance(data.get("page"), dict) else {}
        total = int(page_info.get("total") or len(archives))
        if not items or page * PAGE_SIZE >= total:
            break
    return archives


def is_flight_video(video: dict[str, Any]) -> bool:
    text = f"{video.get('title', '')} {video.get('desc', '')}".lower()
    if any(marker in text for marker in NON_FLIGHT_MARKERS):
        return False
    return any(marker in text for marker in FLIGHT_MARKERS)


def normalize_text(value: Any) -> str:
    return " ".join(str(value or "").split())


def build_snapshot(
    archives: list[dict[str, Any]],
    mid: str,
    generated_at: datetime,
    limit: int = MAX_VIDEOS,
) -> dict[str, Any]:
    videos: list[dict[str, Any]] = []
    for item in archives:
        if not is_flight_video(item):
            continue
        bvid = str(item.get("bvid") or "").strip()
        if not re.fullmatch(r"BV[0-9A-Za-z]{6,20}", bvid):
            continue
        try:
            published_epoch = int(item.get("pubdate") or 0)
            duration = max(0, int(item.get("duration") or 0))
        except (TypeError, ValueError):
            continue
        published_at = (
            datetime.fromtimestamp(published_epoch, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            if published_epoch > 0
            else ""
        )
        videos.append(
            {
                "bvid": bvid,
                "title": normalize_text(item.get("title")) or bvid,
                "description": normalize_text(item.get("desc"))[:800],
                "url": f"https://www.bilibili.com/video/{bvid}/",
                "publishedAt": published_at,
                "durationSeconds": duration,
            }
        )
    videos.sort(key=lambda video: (video["publishedAt"], video["bvid"]), reverse=True)
    videos = videos[:limit]
    return {
        "schemaVersion": 1,
        "memberId": str(mid),
        "generatedAt": generated_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Bilibili public archive list",
        "sourceUrl": f"https://space.bilibili.com/{mid}/video",
        "videos": videos,
    }


def data_signature(snapshot: dict[str, Any]) -> str:
    comparable = {
        "schemaVersion": snapshot.get("schemaVersion"),
        "memberId": snapshot.get("memberId"),
        "videos": snapshot.get("videos"),
    }
    return json.dumps(comparable, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def write_atomic(path: Path, snapshot: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n")
        os.replace(temporary_name, path)
    finally:
        if os.path.exists(temporary_name):
            os.unlink(temporary_name)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--member-id", default=os.environ.get("BILIBILI_MID", DEFAULT_MID))
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--max-videos", type=int, default=MAX_VIDEOS)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--strict",
        action="store_true",
        help="return a non-zero exit code if Bilibili is unavailable",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.max_videos < 1:
        raise ValueError("--max-videos must be at least 1")

    print(f"Syncing Bilibili flight videos for member {args.member_id}...")
    try:
        archives = fetch_archives(str(args.member_id).strip())
    except BilibiliError as error:
        print(
            f"warning: {error}. Keeping the previous videos.json snapshot.",
            file=sys.stderr,
        )
        return 1 if args.strict else 0

    snapshot = build_snapshot(archives, str(args.member_id).strip(), datetime.now(timezone.utc), args.max_videos)
    if args.dry_run:
        print(json.dumps(snapshot, ensure_ascii=False, indent=2))
        return 0

    output: Path = args.output
    previous: dict[str, Any] | None = None
    if output.exists():
        try:
            with output.open("r", encoding="utf-8") as stream:
                previous = json.load(stream)
        except (OSError, json.JSONDecodeError):
            previous = None

    if isinstance(previous, dict) and data_signature(previous) == data_signature(snapshot):
        print(f"No video changes; keeping {output.name} as it is.")
        return 0

    write_atomic(output, snapshot)
    print(f"Wrote {len(snapshot['videos'])} flight videos to {output}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1)
