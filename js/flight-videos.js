/*
 * Shared Bilibili-video helpers for the recent-flight board and the archive.
 * A video is assigned to at most one flight, preferring the flight closest to
 * its publication time. This avoids showing one video on every repeated flight.
 */

(function () {
    "use strict";

    function cleanText(value) {
        return value == null ? "" : String(value).replace(/\s+/g, " ").trim();
    }

    function normalizeVideos(entries) {
        if (!Array.isArray(entries)) {
            return [];
        }
        return entries.map(function (entry) {
            if (!entry || typeof entry !== "object" || typeof entry.bvid !== "string") {
                return null;
            }
            const bvid = entry.bvid.trim();
            if (!/^BV[0-9A-Za-z]{6,20}$/.test(bvid)) {
                return null;
            }
            const published = Date.parse(entry.publishedAt);
            return {
                bvid: bvid,
                title: cleanText(entry.title) || bvid,
                description: cleanText(entry.description).slice(0, 800),
                url: "https://www.bilibili.com/video/" + bvid + "/",
                publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : "",
                durationSeconds: Math.max(0, Math.round(Number(entry.durationSeconds) || 0))
            };
        }).filter(Boolean).sort(function (a, b) {
            return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
        });
    }

    function escapeRegex(value) {
        return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function mapVideosToFlights(flights, videos) {
        const result = new Map();
        if (!Array.isArray(flights) || !Array.isArray(videos) || !flights.length || !videos.length) {
            return result;
        }

        videos.forEach(function (video) {
            const title = cleanText(video.title);
            const description = cleanText(video.description);
            const upperTitle = title.toUpperCase();
            const upperDescription = description.toUpperCase();
            const text = upperTitle + " " + upperDescription;
            const published = Date.parse(video.publishedAt);
            if (!Number.isFinite(published)) {
                return;
            }

            let best = null;
            flights.forEach(function (flight) {
                const start = Date.parse(flight.startedAt);
                const end = Date.parse(flight.endedAt);
                if (!Number.isFinite(start) || !Number.isFinite(end)) {
                    return;
                }
                // Uploads normally happen on the same day or shortly afterwards.
                // Keep a wider margin for a later retrospective video, but not so
                // wide that a weekly repeated flight steals another flight's video.
                if (published < start - 12 * 3600 * 1000 || published > end + 7 * 86400 * 1000) {
                    return;
                }

                const callsign = String(flight.callsign || "").toUpperCase();
                const departure = String(flight.departure || "").toUpperCase();
                const arrival = String(flight.arrival || "").toUpperCase();
                let strength = -1;

                if (callsign && callsign !== "----") {
                    const callsignPattern = new RegExp("(^|[^A-Z0-9])" + escapeRegex(callsign) + "([^A-Z0-9]|$)");
                    if (callsignPattern.test(text)) {
                        strength = 0;
                    }
                }
                if (strength < 0 && departure && arrival && departure !== "----" && arrival !== "----") {
                    const routePattern = new RegExp(
                        "(^|[^A-Z0-9])" + escapeRegex(departure)
                        + "\\s*(?:->|→|–|—|-|至|到|飞往)\\s*"
                        + escapeRegex(arrival) + "([^A-Z0-9]|$)"
                    );
                    if (routePattern.test(text)) {
                        strength = 1;
                    }
                }
                if (
                    strength < 0
                    && arrival
                    && arrival !== "----"
                    && published >= start - 2 * 3600 * 1000
                    && published <= end + 48 * 3600 * 1000
                    && /VATSIM/i.test(description)
                    && !/Minecraft/i.test(title)
                    && new RegExp("(^|[^A-Z])" + escapeRegex(arrival) + "([^A-Z]|$)").test(text)
                ) {
                    strength = 2;
                }
                if (strength < 0) {
                    return;
                }

                const delay = published >= end ? published - end : 0;
                const score = delay + strength * 3600 * 1000;
                if (!best || score < best.score) {
                    best = { flightId: flight.id, score: score, video: video };
                }
            });

            if (best) {
                if (!result.has(best.flightId)) {
                    result.set(best.flightId, []);
                }
                result.get(best.flightId).push(best.video);
            }
        });

        result.forEach(function (list) {
            list.sort(function (a, b) {
                return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
            });
        });
        return result;
    }

    window.FlightVideos = {
        normalizeVideos: normalizeVideos,
        mapVideosToFlights: mapVideosToFlights
    };
})();
