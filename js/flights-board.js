/*
 * VATSIM flight board
 * Reads the small same-origin snapshot in vatsim/flights.json (built hourly by
 * GitHub Actions from the VATSIM Core API) and turns it into split-flap rows.
 */

(function () {
    "use strict";

    const DATA_URL = "flights.json";
    const MAX_FLIGHTS = 6;
    const PLACEHOLDER = "·";
    const FLIP_TOTAL_MS = 230;
    const OFFSET_MINUTES = 480; // The board is deliberately shown in Beijing time.
    const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    const OFFSET_MS = OFFSET_MINUTES * 60 * 1000;

    const FIELD_DEFS = {
        date: { cn: "日期", en: "DATE", width: 5 },
        flight: { cn: "呼号", en: "CALLSIGN", width: 7 },
        route: { cn: "航线", en: "ROUTE" },
        aircraft: { cn: "机型", en: "TYPE", width: 4 },
        start: { cn: "开始", en: "START", width: 5 },
        block: { cn: "用时", en: "BLOCK", width: 5 }
    };

    const state = {
        loading: false,
        loaded: false,
        flights: [],
        memberId: "",
        generatedAt: "",
        videos: [],
        videosLoaded: false,
        sharedHandled: false,
        shareFlight: null,
        shareUrl: ""
    };

    let els = null;
    const flipStates = new Map();

    document.addEventListener("DOMContentLoaded", init);

    function init() {
        els = {
            board: document.getElementById("flightsBoard"),
            rows: document.getElementById("flightRows"),
            refresh: document.getElementById("refreshFlights"),
            hint: document.getElementById("flightsHint"),
            message: document.getElementById("boardMessage"),
            cid: document.getElementById("boardCid"),
            status: document.getElementById("boardStatus"),
            statusText: document.getElementById("boardStatusText"),
            updated: document.getElementById("boardUpdated"),
            shareDialog: document.getElementById("shareDialog"),
            shareCanvas: document.getElementById("shareCanvas"),
            shareClose: document.getElementById("shareClose"),
            shareSummary: document.getElementById("shareSummary"),
            shareVideoLink: document.getElementById("shareVideoLink"),
            downloadShare: document.getElementById("downloadShare"),
            copyShareLink: document.getElementById("copyShareLink"),
            copyShareText: document.getElementById("copyShareText"),
            nativeShare: document.getElementById("nativeShare"),
            bilibiliMore: document.getElementById("bilibiliMore"),
            bilibiliSyncedList: document.getElementById("bilibiliSyncedList")
        };

        if (!els || !els.board || !els.rows || !els.refresh) {
            return;
        }

        els.refresh.addEventListener("click", function () {
            loadFlights(true);
            loadVideos(true);
        });
        els.rows.addEventListener("click", handleRowsClick);
        if (els.shareDialog) {
            bindShareDialog();
        }

        renderSkeleton();
        loadVideos(false);
        loadFlights(false);
    }

    /* ----------------------------- data loading ---------------------------- */

    async function loadFlights(userInitiated) {
        if (state.loading) {
            return;
        }

        state.loading = true;
        els.refresh.disabled = true;
        els.refresh.classList.add("is-loading");
        setStatus("loading", "LINKING");

        if (!state.loaded) {
            els.board.dataset.state = "loading";
            els.rows.setAttribute("aria-busy", "true");
            if (els.hint) {
                els.hint.hidden = true;
            }
        }

        try {
            const url = userInitiated ? DATA_URL + "?t=" + Date.now() : DATA_URL;
            const response = await fetch(url, {
                cache: "no-store",
                headers: { Accept: "application/json" }
            });
            if (!response.ok) {
                throw new Error("HTTP " + response.status);
            }
            const raw = await response.json();
            const data = normalizeBoard(raw);
            renderBoard(data);
        } catch (error) {
            console.warn("[VATSIM board] Unable to load flight data:", error);
            handleLoadError();
        } finally {
            state.loading = false;
            els.refresh.disabled = false;
            els.refresh.classList.remove("is-loading");
            els.rows.setAttribute("aria-busy", "false");
        }
    }

    async function loadVideos(userInitiated) {
        try {
            const url = "videos.json" + (userInitiated ? "?t=" + Date.now() : "");
            const response = await fetch(url, {
                cache: "no-store",
                headers: { Accept: "application/json" }
            });
            if (!response.ok) {
                throw new Error("HTTP " + response.status);
            }
            const raw = await response.json();
            if (!raw || !Array.isArray(raw.videos)) {
                throw new Error("Unexpected video data");
            }
            if (!window.FlightVideos) {
                throw new Error("Video helper is not loaded");
            }
            state.videos = window.FlightVideos.normalizeVideos(raw.videos);
            state.videosLoaded = true;
        } catch (error) {
            console.warn("[VATSIM board] Bilibili video list unavailable:", error);
            if (!state.videosLoaded) {
                state.videos = [];
            }
        }
        renderExtraVideos();
        updateRelatedVideoLinks();
        updateShareVideoLink();
    }

    function renderExtraVideos() {
        if (!els || !els.bilibiliMore || !els.bilibiliSyncedList) {
            return;
        }
        const curated = new Set();
        Array.from(document.querySelectorAll(".flight-replays > .flight-replays__list .replay-card")).forEach(function (card) {
            const bvid = extractBvid(card.getAttribute("href"));
            if (bvid) {
                curated.add(bvid);
            }
        });
        const extras = state.videos.filter(function (video) {
            return !curated.has(video.bvid);
        }).slice(0, 3);

        if (!extras.length) {
            els.bilibiliMore.hidden = true;
            els.bilibiliSyncedList.replaceChildren();
            return;
        }

        const fragment = document.createDocumentFragment();
        extras.forEach(function (video) {
            const card = make("a", "replay-card replay-card--video");
            card.href = video.url;
            card.target = "_blank";
            card.rel = "noopener noreferrer";
            card.dataset.bvid = video.bvid;

            const top = make("span", "replay-card__top");
            top.appendChild(make("span", "replay-card__date", formatDateDots(localDate(video.publishedAt))));
            top.appendChild(make("span", "replay-card__tag", "BILIBILI"));
            card.appendChild(top);
            card.appendChild(make("span", "replay-card__video-title", video.title));
            card.appendChild(make("span", "replay-card__meta", "飞行视频 · " + formatVideoDuration(video.durationSeconds)));

            const action = make("span", "replay-card__action");
            action.appendChild(document.createTextNode("在 Bilibili 观看 "));
            const arrow = make("span", "", "↗");
            arrow.setAttribute("aria-hidden", "true");
            action.appendChild(arrow);
            card.appendChild(action);
            fragment.appendChild(card);
        });
        els.bilibiliSyncedList.replaceChildren(fragment);
        els.bilibiliMore.hidden = false;
    }

    function extractBvid(value) {
        const match = String(value || "").match(/\/video\/(BV[0-9A-Za-z]+)/);
        return match ? match[1] : "";
    }

    function formatVideoDuration(seconds) {
        const total = Math.max(0, Math.round(Number(seconds) || 0));
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const rest = total % 60;
        return hours > 0
            ? hours + ":" + pad2(minutes) + ":" + pad2(rest)
            : pad2(minutes) + ":" + pad2(rest);
    }

    function normalizeBoard(raw) {
        if (!raw || typeof raw !== "object" || !Array.isArray(raw.flights)) {
            throw new Error("Unexpected flight data");
        }

        const flights = [];
        for (const entry of raw.flights.slice(0, MAX_FLIGHTS)) {
            const flight = normalizeFlightEntry(entry);
            if (flight) {
                flights.push(flight);
            }
        }

        const generated = Date.parse(raw.generatedAt);
        return {
            flights: flights,
            memberId: raw.memberId == null ? "" : String(raw.memberId).trim(),
            generatedAt: Number.isFinite(generated) ? new Date(generated).toISOString() : ""
        };
    }

    function cleanField(value, fallback) {
        const text = value == null ? "" : String(value).trim().toUpperCase();
        return text || fallback;
    }

    function normalizeFlightEntry(entry) {
        if (!entry || typeof entry !== "object") {
            return null;
        }
        const started = Date.parse(entry.startedAt);
        const ended = Date.parse(entry.endedAt);
        if (!Number.isFinite(started) || !Number.isFinite(ended) || ended < started) {
            return null;
        }

        let duration = Number(entry.durationMinutes);
        if (!Number.isFinite(duration) || duration < 0) {
            duration = Math.round((ended - started) / 60000);
        }

        const callsign = cleanField(entry.callsign, "----");
        return {
            id: String(entry.id == null ? callsign + "-" + started : entry.id),
            callsign: callsign,
            departure: cleanField(entry.departure, "----"),
            arrival: cleanField(entry.arrival, "----"),
            aircraft: cleanField(entry.aircraft, "----"),
            startedAt: new Date(started).toISOString(),
            endedAt: new Date(ended).toISOString(),
            durationMinutes: Math.round(duration),
            route: typeof entry.route === "string" ? entry.route.trim() : "",
            flightRules: typeof entry.flightRules === "string" ? entry.flightRules.trim().toUpperCase() : "",
            cruiseAltitude: entry.cruiseAltitude == null ? "" : String(entry.cruiseAltitude).trim(),
            cruiseSpeed: entry.cruiseSpeed == null ? "" : String(entry.cruiseSpeed).trim(),
            filedAt: Number.isFinite(Date.parse(entry.filedAt)) ? new Date(entry.filedAt).toISOString() : ""
        };
    }

    /* ------------------------------- rendering ----------------------------- */

    function renderSkeleton() {
        flushFlips();
        const fragment = document.createDocumentFragment();
        const targets = placeholderTargets();
        for (let rowIndex = 0; rowIndex < MAX_FLIGHTS; rowIndex += 1) {
            const row = make("div", "flight flight--skeleton");
            row.setAttribute("aria-hidden", "true");
            const content = make("div", "flight__row");
            appendFields(content, targets, {
                placeholder: true,
                oldChars: null,
                tasks: null,
                rowIndex: rowIndex
            });
            row.appendChild(content);
            fragment.appendChild(row);
        }
        els.rows.replaceChildren(fragment);
        els.rows.setAttribute("aria-busy", "true");
        els.board.dataset.state = "loading";
        if (els.hint) {
            els.hint.hidden = true;
        }
    }

    function renderBoard(data) {
        flushFlips();

        const previousChars = collectRowChars();
        const openIds = new Set(
            Array.from(els.rows.querySelectorAll("details.flight[open]")).map(function (item) {
                return item.dataset.flightId || "";
            })
        );

        state.flights = data.flights;
        state.memberId = data.memberId;
        state.generatedAt = data.generatedAt;
        state.loaded = true;

        updateIdentity();
        els.board.dataset.state = "ready";
        setStatus("ready", "SYNCED");
        els.rows.setAttribute("aria-busy", "false");

        if (data.flights.length === 0) {
            els.rows.replaceChildren(createBoardState({
                code: "NO FLIGHTS",
                title: "这块牌还在等下一班",
                text: "完成一次 VATSIM 连线后，下一次同步会把它翻到这里。",
                retry: false
            }));
            if (els.hint) {
                els.hint.hidden = true;
            }
            announce("暂时没有可展示的近期航班。");
            return;
        }

        const fragment = document.createDocumentFragment();
        const tasks = [];

        data.flights.forEach(function (flight, rowIndex) {
            const details = make("details", "flight");
            details.dataset.flightId = flight.id;
            if (openIds.has(flight.id)) {
                details.open = true;
            }

            const summary = make("summary", "flight__row");
            summary.setAttribute("aria-label", describeFlight(flight));

            const previous = previousChars.get(flight.id);
            appendFields(summary, buildTargets(flight), {
                placeholder: false,
                oldChars: previous && previous.length === 34 ? previous : null,
                tasks: tasks,
                rowIndex: rowIndex
            });

            details.appendChild(summary);
            details.appendChild(createDetail(flight, rowIndex));
            fragment.appendChild(details);
        });

        els.rows.replaceChildren(fragment);
        updateRelatedVideoLinks();
        if (els.hint) {
            els.hint.hidden = false;
        }

        // Let the browser paint the new rows first, then send the characters
        // through the flaps in a gentle top-to-bottom wave.
        window.requestAnimationFrame(function () {
            tasks.forEach(function (task) {
                if (task.tile.isConnected) {
                    scheduleFlip(task.tile, task.target, task.delay);
                }
            });
            announce("已载入 " + data.flights.length + " 条近期航班。选择任意一行可展开航路。");
        });
        handleSharedLink(data);
    }

    function updateIdentity() {
        if (els.cid) {
            els.cid.replaceChildren();
            els.cid.appendChild(document.createTextNode("PILOT "));
            const value = document.createElement("b");
            value.textContent = state.memberId || "······";
            els.cid.appendChild(value);
        }

        if (els.updated) {
            const stamp = formatLocalStamp(state.generatedAt);
            els.updated.textContent = stamp ? "更新 · " + stamp : "更新 · --";
        }
    }

    function createBoardState(options) {
        const box = make("div", "board-state");
        const code = make("div", "board-state__code", options.code);
        code.setAttribute("aria-hidden", "true");
        box.appendChild(code);
        box.appendChild(make("div", "board-state__title", options.title));
        box.appendChild(make("div", "board-state__text", options.text));

        if (options.retry) {
            const button = make("button", "board-state__retry", "重新连接");
            button.type = "button";
            button.addEventListener("click", function () {
                loadFlights(true);
            });
            box.appendChild(button);
        }
        return box;
    }

    function handleLoadError() {
        if (state.loaded) {
            // Keep the last good board on screen if a manual refresh fails.
            setStatus("error", "OFFLINE");
            announce("刷新失败，继续显示上一次成功获取的航班。");
            return;
        }

        els.board.dataset.state = "error";
        els.rows.replaceChildren(createBoardState({
            code: "LINK LOST",
            title: "暂时没有接通 VATSIM 数据",
            text: "可能是网络波动，或数据文件尚未生成。请稍后再试，牌面会自动翻好。",
            retry: true
        }));
        if (els.hint) {
            els.hint.hidden = true;
        }
        if (els.updated) {
            els.updated.textContent = "DATA UNAVAILABLE";
        }
        setStatus("error", "OFFLINE");
        announce("航班数据加载失败，请稍后重试。");
    }

    function setStatus(kind, text) {
        if (els.status) {
            els.status.dataset.state = kind;
            els.status.title = kind === "error" ? "刷新失败，请稍后重试" : "";
        }
        if (els.statusText) {
            els.statusText.textContent = text;
        }
    }

    function announce(text) {
        if (!els.message) {
            return;
        }
        els.message.textContent = "";
        window.setTimeout(function () {
            if (els.message) {
                els.message.textContent = text;
            }
        }, 20);
    }

    /* ------------------------------ row fields ----------------------------- */

    function placeholderTargets() {
        const dots = function (width) {
            return new Array(width).fill(PLACEHOLDER);
        };
        return {
            date: dots(FIELD_DEFS.date.width),
            flight: dots(FIELD_DEFS.flight.width),
            dep: dots(4),
            arr: dots(4),
            aircraft: dots(FIELD_DEFS.aircraft.width),
            start: dots(FIELD_DEFS.start.width),
            block: dots(FIELD_DEFS.block.width)
        };
    }

    function buildTargets(flight) {
        const start = localDate(flight.startedAt);
        const dateChars = start
            ? pad2(start.getUTCDate()) + MONTHS[start.getUTCMonth()]
            : "--------".slice(0, FIELD_DEFS.date.width);

        return {
            date: fitChars(dateChars, FIELD_DEFS.date.width),
            flight: fitChars(flight.callsign, FIELD_DEFS.flight.width),
            dep: fitChars(flight.departure, 4),
            arr: fitChars(flight.arrival, 4),
            aircraft: fitChars(flight.aircraft, FIELD_DEFS.aircraft.width),
            start: fitChars(formatTime(flight.startedAt), FIELD_DEFS.start.width),
            block: fitChars(formatBlock(flight.durationMinutes), FIELD_DEFS.block.width)
        };
    }

    function appendFields(container, targets, options) {
        const cursor = { index: 0 };
        const shared = {
            placeholder: options.placeholder,
            oldChars: options.oldChars,
            tasks: options.tasks,
            cursor: cursor,
            rowIndex: options.rowIndex
        };

        container.appendChild(createField("date", [targets.date], shared));
        container.appendChild(createField("flight", [targets.flight], shared));
        container.appendChild(createField("route", [targets.dep, "arrow", targets.arr], shared));
        container.appendChild(createField("aircraft", [targets.aircraft], shared));

        const pair = make("span", "field-pair");
        pair.appendChild(createField("start", [targets.start], shared));
        pair.appendChild(createField("block", [targets.block], shared));
        container.appendChild(pair);
    }

    function createField(name, parts, shared) {
        const definition = FIELD_DEFS[name];
        const field = make("span", "field field--" + name);
        const label = make("span", "field__label");
        label.appendChild(document.createTextNode(definition.cn));
        label.appendChild(make("small", "", definition.en));
        field.appendChild(label);

        if (name === "route") {
            const group = make("span", "tile-group tile-group--route");
            parts.forEach(function (part) {
                if (part === "arrow") {
                    const arrow = make("span", "route-arrow", "→");
                    arrow.setAttribute("aria-hidden", "true");
                    group.appendChild(arrow);
                    return;
                }
                const airport = make("span", "tile-group tile-group--airport");
                part.forEach(function (char) {
                    airport.appendChild(createTargetTile(char, shared));
                });
                group.appendChild(airport);
            });
            field.appendChild(group);
            return field;
        }

        const group = make("span", "tile-group");
        parts[0].forEach(function (char) {
            group.appendChild(createTargetTile(char, shared));
        });
        field.appendChild(group);
        return field;
    }

    function createTargetTile(target, shared) {
        const index = shared.cursor.index;
        shared.cursor.index += 1;
        let initial = PLACEHOLDER;
        if (!shared.placeholder && shared.oldChars && shared.oldChars[index] !== undefined) {
            initial = shared.oldChars[index];
        }

        const tile = createFlap(initial);
        if (shared.tasks && target !== initial) {
            shared.tasks.push({
                tile: tile,
                target: target,
                delay: shared.rowIndex * 65 + Math.min(index, 18) * 7
            });
        }
        return tile;
    }

    function createDetail(flight, rowIndex) {
        const detail = make("div", "flight__detail");
        detail.id = "flight-detail-" + rowIndex + "-" + sanitizeId(flight.id);

        const head = make("div", "detail-route-head");
        const label = make("span", "detail-label");
        label.appendChild(document.createTextNode("完整航路"));
        label.appendChild(make("small", "", "ROUTE"));
        head.appendChild(label);

        const actions = make("div", "detail-actions");
        if (flight.route) {
            const copy = make("button", "copy-route", "复制航路");
            copy.type = "button";
            copy.dataset.copy = flight.route;
            copy.dataset.originalLabel = "复制 " + flight.callsign + " 的完整航路";
            copy.setAttribute("aria-label", copy.dataset.originalLabel);
            actions.appendChild(copy);
        }
        const share = make("button", "share-flight", "分享航班");
        share.type = "button";
        share.dataset.flightId = flight.id;
        share.setAttribute("aria-label", "分享 " + flight.callsign + " 的飞行记录");
        actions.appendChild(share);
        head.appendChild(actions);
        detail.appendChild(head);

        const route = make("p", "detail-route", flight.route || "VATSIM 未提供航路信息");
        detail.appendChild(route);

        const facts = make("dl", "detail-facts");
        facts.appendChild(createFact("连线时段", formatLocalRange(flight.startedAt, flight.endedAt), "CST"));
        const planText = formatPlanSummary(flight);
        if (planText) {
            facts.appendChild(createFact("飞行计划", planText));
        }
        facts.appendChild(createFact("呼号", flight.callsign));
        detail.appendChild(facts);

        const related = make("div", "flight__related");
        related.hidden = true;
        const relatedLabel = make("span", "detail-label");
        relatedLabel.appendChild(document.createTextNode("相关视频"));
        relatedLabel.appendChild(make("small", "", "BILIBILI"));
        related.appendChild(relatedLabel);
        related.appendChild(make("div", "flight__related-list"));
        detail.appendChild(related);
        return detail;
    }

    function createFact(labelText, valueText, suffix) {
        const row = make("div");
        row.appendChild(make("dt", "", labelText));
        const value = make("dd", "", valueText);
        if (suffix) {
            value.appendChild(document.createTextNode(" "));
            value.appendChild(make("small", "", suffix));
        }
        row.appendChild(value);
        return row;
    }

    function formatPlanSummary(flight) {
        const pieces = [];
        if (flight.flightRules) {
            pieces.push(flight.flightRules);
        }
        if (flight.cruiseAltitude && /^\d+$/.test(flight.cruiseAltitude)) {
            pieces.push(Number(flight.cruiseAltitude).toLocaleString("en-US") + " ft");
        } else if (flight.cruiseAltitude) {
            pieces.push(flight.cruiseAltitude);
        }
        if (flight.cruiseSpeed && /^\d+$/.test(flight.cruiseSpeed)) {
            pieces.push(Number(flight.cruiseSpeed).toLocaleString("en-US") + " kt");
        }
        return pieces.join(" · ");
    }

    function describeFlight(flight) {
        const start = localDate(flight.startedAt);
        const end = localDate(flight.endedAt);
        const dateText = start
            ? start.getUTCFullYear() + "年" + (start.getUTCMonth() + 1) + "月" + start.getUTCDate() + "日"
            : "";
        const timeText = start && end
            ? "当地时间 " + formatTime(flight.startedAt) + " 至 " + formatTime(flight.endedAt)
            : "";
        return [
            dateText,
            flight.callsign,
            flight.departure + " 飞往 " + flight.arrival,
            "机型 " + flight.aircraft,
            timeText,
            "用时 " + formatDurationWords(flight.durationMinutes)
        ].filter(Boolean).join("，") + "。展开或收起完整航路。";
    }

    function collectRowChars() {
        const result = new Map();
        els.rows.querySelectorAll("details.flight[data-flight-id]").forEach(function (details) {
            const flaps = details.querySelectorAll(".flap");
            const chars = Array.from(flaps).map(function (tile) {
                return tile.dataset.value === undefined ? " " : tile.dataset.value;
            });
            result.set(details.dataset.flightId, chars);
        });
        return result;
    }

    /* ----------------------------- split-flap DOM -------------------------- */

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) {
            node.className = className;
        }
        if (text !== undefined) {
            node.textContent = text;
        }
        return node;
    }

    function createFlap(character) {
        const tile = make("span", "flap");
        tile.setAttribute("aria-hidden", "true");

        const top = make("span", "flap__half flap__half--top");
        const topGlyph = make("span", "flap__glyph");
        top.appendChild(topGlyph);

        const bottom = make("span", "flap__half flap__half--bottom");
        const bottomGlyph = make("span", "flap__glyph");
        bottom.appendChild(bottomGlyph);

        const seam = make("span", "flap__seam");
        tile.appendChild(top);
        tile.appendChild(bottom);
        tile.appendChild(seam);

        setTileValue(tile, character);
        return tile;
    }

    function displayChar(character) {
        return character === " " ? "\u00a0" : character;
    }

    function setTileValue(tile, character) {
        const text = displayChar(character);
        tile.dataset.value = character;
        const glyphs = tile.querySelectorAll(".flap__glyph");
        for (let index = 0; index < glyphs.length; index += 1) {
            glyphs[index].textContent = text;
        }
    }

    function scheduleFlip(tile, target, delay) {
        if (!tile.isConnected || tile.dataset.value === target) {
            return;
        }
        if (flipStates.has(tile)) {
            finishFlip(tile);
        }

        if (prefersReducedMotion()) {
            setTileValue(tile, target);
            return;
        }

        const entry = { target: target, timer: 0 };
        entry.timer = window.setTimeout(function () {
            if (!tile.isConnected || tile.dataset.value === target) {
                flipStates.delete(tile);
                return;
            }

            const oldCharacter = tile.dataset.value;
            tile.dataset.old = displayChar(oldCharacter);
            tile.dataset.new = displayChar(target);

            // The static top half already shows the incoming character. The
            // old top leaf folds down over it, then the new bottom leaf
            // unfolds; CSS takes care of both halves of the motion.
            const topGlyph = tile.querySelector(".flap__half--top .flap__glyph");
            if (topGlyph) {
                topGlyph.textContent = displayChar(target);
            }
            tile.classList.add("is-flipping");

            entry.timer = window.setTimeout(function () {
                finishFlip(tile);
            }, FLIP_TOTAL_MS);
        }, delay);

        flipStates.set(tile, entry);
    }

    function finishFlip(tile) {
        const entry = flipStates.get(tile);
        if (!entry) {
            return;
        }
        window.clearTimeout(entry.timer);
        flipStates.delete(tile);
        setTileValue(tile, entry.target);
        tile.classList.remove("is-flipping");
        delete tile.dataset.old;
        delete tile.dataset.new;
    }

    function flushFlips() {
        Array.from(flipStates.keys()).forEach(function (tile) {
            finishFlip(tile);
        });
    }

    function prefersReducedMotion() {
        return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    }

    /* --------------------------- copy route action ------------------------- */

    async function handleRowsClick(event) {
        const shareButton = event.target && event.target.closest
            ? event.target.closest(".share-flight")
            : null;
        if (shareButton && els.rows.contains(shareButton)) {
            const details = shareButton.closest("details.flight");
            const flight = details
                ? state.flights.find(function (item) { return item.id === details.dataset.flightId; })
                : null;
            if (flight) {
                openShareDialog(flight);
            }
            return;
        }

        const button = event.target && event.target.closest
            ? event.target.closest(".copy-route")
            : null;
        if (!button || !els.rows.contains(button)) {
            return;
        }

        const route = button.dataset.copy || "";
        if (!route) {
            return;
        }

        const copied = await copyText(route);
        window.clearTimeout(Number(button.dataset.resetTimer || 0));
        button.textContent = copied ? "已复制" : "复制失败";
        button.setAttribute("aria-label", copied ? "已复制航路" : "航路复制失败，请重试");
        button.classList.toggle("is-copied", copied);
        announce(copied ? "航路已复制到剪贴板。" : "航路复制失败，请手动选择航路文字复制。");
        const timer = window.setTimeout(function () {
            button.textContent = "复制航路";
            button.setAttribute("aria-label", button.dataset.originalLabel || "复制航路");
            button.classList.remove("is-copied");
        }, 1800);
        button.dataset.resetTimer = String(timer);
    }

    /* ------------------------- related Bilibili videos ---------------------- */

    function findRelatedVideos(flight) {
        if (!state.videos.length || !flight || !window.FlightVideos) {
            return [];
        }
        const pool = state.flights.slice();
        if (!pool.some(function (item) { return item.id === flight.id; })) {
            pool.push(flight);
        }
        const map = window.FlightVideos.mapVideosToFlights(pool, state.videos);
        return (map.get(flight.id) || []).slice(0, 2);
    }

    function updateRelatedVideoLinks() {
        if (!els || !els.rows) {
            return;
        }
        Array.from(els.rows.querySelectorAll("details.flight[data-flight-id]")).forEach(function (details) {
            const box = details.querySelector(".flight__related");
            const list = box ? box.querySelector(".flight__related-list") : null;
            if (!box || !list) {
                return;
            }
            const flight = state.flights.find(function (item) {
                return item.id === details.dataset.flightId;
            });
            const videos = flight ? findRelatedVideos(flight) : [];
            if (!videos.length) {
                box.hidden = true;
                list.replaceChildren();
                return;
            }
            const fragment = document.createDocumentFragment();
            videos.forEach(function (video) {
                const link = make("a", "flight__video-link");
                link.href = video.url;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                link.title = video.title;
                link.setAttribute("aria-label", "在 Bilibili 观看相关视频：" + video.title);
                link.appendChild(make("span", "", "▶"));
                link.appendChild(document.createTextNode(video.title));
                fragment.appendChild(link);
            });
            list.replaceChildren(fragment);
            box.hidden = false;
        });
    }

    /* ----------------------------- share dialog ---------------------------- */

    let shareLogoPromise = null;
    let shareFontsPromise = null;
    let shareDrawingSequence = 0;

    function bindShareDialog() {
        els.shareClose.addEventListener("click", closeShareDialog);
        els.shareDialog.addEventListener("click", function (event) {
            if (event.target === els.shareDialog) {
                closeShareDialog();
            }
        });
        els.shareDialog.addEventListener("close", function () {
            document.body.classList.remove("share-open");
            state.shareFlight = null;
        });
        els.downloadShare.addEventListener("click", downloadShareCard);
        els.copyShareLink.addEventListener("click", function () {
            copyShareAction("link", els.copyShareLink);
        });
        els.copyShareText.addEventListener("click", function () {
            copyShareAction("text", els.copyShareText);
        });
        if (navigator.share) {
            els.nativeShare.hidden = false;
            els.nativeShare.addEventListener("click", nativeShareFlight);
        }
    }

    function openShareDialog(flight) {
        if (!els || !els.shareDialog || !els.shareCanvas) {
            return;
        }
        state.shareFlight = flight;
        state.shareUrl = buildShareUrl(flight);

        const summary = flight.callsign + " · " + flight.departure + " → " + flight.arrival
            + "｜" + formatCardDate(flight.startedAt) + " · " + flight.aircraft
            + " · " + formatBlock(flight.durationMinutes)
            + "。保存分享图，或复制链接直接打开这条记录。";
        els.shareSummary.textContent = summary;
        els.shareCanvas.setAttribute(
            "aria-label",
            "航班分享卡片：" + flight.callsign + "，" + flight.departure + " 飞往 " + flight.arrival
                + "，" + formatCardDate(flight.startedAt) + "，用时 " + formatDurationWords(flight.durationMinutes)
        );
        updateShareVideoLink();

        if (typeof els.shareDialog.showModal === "function") {
            if (!els.shareDialog.open) {
                els.shareDialog.showModal();
            }
        } else {
            els.shareDialog.setAttribute("open", "");
        }
        document.body.classList.add("share-open");
        prepareShareCanvas(flight);
    }

    function closeShareDialog() {
        if (!els || !els.shareDialog) {
            return;
        }
        if (typeof els.shareDialog.close === "function" && els.shareDialog.open) {
            els.shareDialog.close();
        } else {
            els.shareDialog.removeAttribute("open");
            document.body.classList.remove("share-open");
            state.shareFlight = null;
        }
    }

    function updateShareVideoLink() {
        if (!els || !els.shareVideoLink) {
            return;
        }
        const flight = state.shareFlight;
        const videos = flight ? findRelatedVideos(flight) : [];
        if (!videos.length) {
            els.shareVideoLink.hidden = true;
            els.shareVideoLink.removeAttribute("href");
            els.shareVideoLink.textContent = "";
            return;
        }
        const video = videos[0];
        els.shareVideoLink.hidden = false;
        els.shareVideoLink.href = video.url;
        els.shareVideoLink.title = video.title;
        els.shareVideoLink.textContent = "相关视频 · " + video.title + " ↗";
    }

    async function prepareShareCanvas(flight) {
        const sequence = ++shareDrawingSequence;
        await ensureShareFonts();
        const logo = await getShareLogo();
        if (sequence !== shareDrawingSequence || !state.shareFlight || state.shareFlight.id !== flight.id) {
            return;
        }
        drawShareCard(els.shareCanvas, flight, logo);
        els.shareCanvas.dataset.ready = "true";
    }

    async function ensureShareFonts() {
        if (!shareFontsPromise) {
            if (!document.fonts || typeof document.fonts.load !== "function") {
                shareFontsPromise = Promise.resolve();
            } else {
                shareFontsPromise = Promise.all([
                    document.fonts.load('700 100px "Barlow Condensed"'),
                    document.fonts.load('600 60px "Barlow Condensed"'),
                    document.fonts.load('500 32px "Barlow Condensed"')
                ]).catch(function () {
                    return [];
                });
            }
        }
        return shareFontsPromise;
    }

    function getShareLogo() {
        if (!shareLogoPromise) {
            shareLogoPromise = new Promise(function (resolve) {
                const image = new Image();
                image.onload = function () { resolve(image); };
                image.onerror = function () { resolve(null); };
                image.src = "/img/z1shu_logo_nav.png";
            });
        }
        return shareLogoPromise;
    }

    function buildShareUrl(flight) {
        const url = new URL(window.location.href);
        url.search = "";
        url.hash = "";
        url.searchParams.set("flight", flight.id);
        url.searchParams.set("f", encodeFlightPayload(flight));
        url.hash = "recent-flights";
        return url.toString();
    }

    function encodeFlightPayload(flight) {
        const data = [
            flight.id,
            flight.callsign,
            flight.departure,
            flight.arrival,
            flight.aircraft,
            flight.startedAt,
            flight.endedAt,
            flight.durationMinutes,
            flight.route,
            flight.flightRules,
            flight.cruiseAltitude,
            flight.cruiseSpeed
        ];
        const bytes = new TextEncoder().encode(JSON.stringify(data));
        let binary = "";
        for (let index = 0; index < bytes.length; index += 1) {
            binary += String.fromCharCode(bytes[index]);
        }
        return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    }

    function decodeFlightPayload(value) {
        if (!value || typeof value !== "string") {
            return null;
        }
        try {
            let base64 = value.replace(/-/g, "+").replace(/_/g, "/");
            while (base64.length % 4) {
                base64 += "=";
            }
            const binary = atob(base64);
            const bytes = Uint8Array.from(binary, function (character) {
                return character.charCodeAt(0);
            });
            const data = JSON.parse(new TextDecoder().decode(bytes));
            if (!Array.isArray(data) || data.length < 8) {
                return null;
            }
            return normalizeFlightEntry({
                id: data[0],
                callsign: data[1],
                departure: data[2],
                arrival: data[3],
                aircraft: data[4],
                startedAt: data[5],
                endedAt: data[6],
                durationMinutes: data[7],
                route: data[8] || "",
                flightRules: data[9] || "",
                cruiseAltitude: data[10] || "",
                cruiseSpeed: data[11] || ""
            });
        } catch (error) {
            return null;
        }
    }

    function handleSharedLink(data) {
        if (state.sharedHandled) {
            return;
        }
        state.sharedHandled = true;
        const params = new URLSearchParams(window.location.search);
        const sharedId = params.get("flight");
        if (!sharedId) {
            return;
        }
        const flight = data.flights.find(function (item) {
            return item.id === sharedId;
        }) || decodeFlightPayload(params.get("f"));
        if (!flight) {
            if (els.hint) {
                els.hint.replaceChildren(document.createTextNode("这条分享链接对应的航班已不在当前近期记录中，可以看看下面最新的航班。"));
                els.hint.classList.add("flights-hint--notice");
                els.hint.hidden = false;
            }
            announce("这条分享链接对应的航班已不在当前近期记录中。");
            return;
        }

        const details = Array.from(els.rows.querySelectorAll("details.flight[data-flight-id]")).find(function (item) {
            return item.dataset.flightId === flight.id;
        });
        if (details) {
            details.open = true;
            details.classList.add("is-shared-target");
        }
        window.setTimeout(function () {
            if (details && details.isConnected) {
                details.scrollIntoView({
                    behavior: prefersReducedMotion() ? "auto" : "smooth",
                    block: "center"
                });
            }
            openShareDialog(flight);
        }, prefersReducedMotion() ? 80 : 420);
    }

    async function copyShareAction(kind, button) {
        if (!state.shareFlight) {
            return;
        }
        const text = kind === "link" ? state.shareUrl : buildShareText(state.shareFlight);
        const copied = await copyText(text);
        flashShareButton(button, copied ? (kind === "link" ? "链接已复制" : "文案已复制") : "复制失败", copied);
        announce(copied
            ? (kind === "link" ? "分享链接已复制到剪贴板。" : "分享文案已复制到剪贴板。")
            : "复制失败，请稍后重试。");
    }

    function flashShareButton(button, text, success) {
        if (!button.dataset.defaultHtml) {
            button.dataset.defaultHtml = button.innerHTML;
        }
        window.clearTimeout(Number(button.dataset.resetTimer || 0));
        button.textContent = text;
        button.classList.toggle("is-done", Boolean(success));
        const timer = window.setTimeout(function () {
            button.innerHTML = button.dataset.defaultHtml;
            button.classList.remove("is-done");
        }, 1800);
        button.dataset.resetTimer = String(timer);
    }

    function buildShareText(flight) {
        const lines = [
            flight.callsign + "｜" + flight.departure + " → " + flight.arrival,
            formatCardDate(flight.startedAt) + " · " + flight.aircraft + " · " + formatBlock(flight.durationMinutes)
        ];
        if (flight.route) {
            lines.push("航路：" + flight.route);
        }
        lines.push("—— 在下紫薯的 VATSIM 飞行日志");
        lines.push(state.shareUrl);
        return lines.join("\n");
    }

    async function downloadShareCard() {
        const flight = state.shareFlight;
        if (!flight || !els.shareCanvas) {
            return;
        }
        await prepareShareCanvas(flight);
        await new Promise(function (resolve) {
            els.shareCanvas.toBlob(function (blob) {
                if (!blob) {
                    resolve();
                    return;
                }
                const link = document.createElement("a");
                const url = URL.createObjectURL(blob);
                link.href = url;
                link.download = "vatsim-" + sanitizeId(flight.callsign) + "-" + formatCardDate(flight.startedAt).replace(/\s+/g, "-") + ".png";
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.setTimeout(function () {
                    URL.revokeObjectURL(url);
                }, 1500);
                flashShareButton(els.downloadShare, "图片已保存", true);
                announce("分享图已保存为 PNG。");
                resolve();
            }, "image/png");
        });
    }

    async function nativeShareFlight() {
        const flight = state.shareFlight;
        if (!flight || !navigator.share) {
            return;
        }
        try {
            let file = null;
            if (typeof File === "function" && typeof navigator.canShare === "function") {
                await prepareShareCanvas(flight);
                const blob = await new Promise(function (resolve) {
                    els.shareCanvas.toBlob(resolve, "image/png");
                });
                if (blob) {
                    file = new File(
                        [blob],
                        "vatsim-" + sanitizeId(flight.callsign) + "-" + formatCardDate(flight.startedAt).replace(/\s+/g, "-") + ".png",
                        { type: "image/png" }
                    );
                }
            }
            const payload = {
                title: flight.callsign + " · " + flight.departure + " → " + flight.arrival,
                text: buildShareText(flight).split("\n").slice(0, -1).join("\n"),
                url: state.shareUrl
            };
            if (file && navigator.canShare({ files: [file] })) {
                payload.files = [file];
                delete payload.url;
            } else {
                file = null;
            }
            await navigator.share(payload);
        } catch (error) {
            if (error && error.name === "AbortError") {
                return;
            }
            flashShareButton(els.nativeShare, "系统分享不可用", false);
            announce("系统分享不可用，请保存图片或复制链接。");
        }
    }

    async function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (error) {
                // Fall through to the older selection-based method.
            }
        }

        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.top = "0";
        area.style.left = "0";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        let copied = false;
        try {
            copied = document.execCommand("copy");
        } catch (error) {
            copied = false;
        }
        area.remove();
        return copied;
    }

    /* ----------------------------- share card art --------------------------- */

    function drawShareCard(canvas, flight, logo) {
        const ctx = canvas.getContext("2d");
        if (!ctx) {
            return;
        }
        const W = canvas.width;
        const H = canvas.height;
        const D = '"Barlow Condensed", "Arial Narrow", sans-serif';
        const S = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';
        const M = 'ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace';
        const cream = "#f6f1e5";
        const ice = "#6be4de";
        const iceSoft = "#a0f2ed";
        const muted = "#91a79c";

        ctx.save();
        ctx.clearRect(0, 0, W, H);
        ctx.textBaseline = "alphabetic";

        const background = ctx.createLinearGradient(0, 0, W, H);
        background.addColorStop(0, "#14252c");
        background.addColorStop(0.5, "#0d171d");
        background.addColorStop(1, "#080d11");
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, W, H);

        const glow = ctx.createRadialGradient(880, 140, 0, 880, 140, 600);
        glow.addColorStop(0, "rgba(107, 228, 222, 0.2)");
        glow.addColorStop(1, "rgba(107, 228, 222, 0)");
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, H);

        const ember = ctx.createRadialGradient(120, 1210, 0, 120, 1210, 420);
        ember.addColorStop(0, "rgba(255, 107, 77, 0.09)");
        ember.addColorStop(1, "rgba(255, 107, 77, 0)");
        ctx.fillStyle = ember;
        ctx.fillRect(0, 0, W, H);

        // Faint technical grid.
        ctx.strokeStyle = "rgba(235, 245, 238, 0.035)";
        ctx.lineWidth = 1;
        for (let x = 64; x < W; x += 64) {
            ctx.beginPath();
            ctx.moveTo(x + 0.5, 0);
            ctx.lineTo(x + 0.5, H);
            ctx.stroke();
        }
        for (let y = 64; y < H; y += 64) {
            ctx.beginPath();
            ctx.moveTo(0, y + 0.5);
            ctx.lineTo(W, y + 0.5);
            ctx.stroke();
        }

        // Outer frame.
        canvasRoundRect(ctx, 44, 44, W - 88, H - 88, 36);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
        ctx.lineWidth = 2;
        ctx.stroke();

        // Cyan corner marks.
        ctx.strokeStyle = "rgba(107, 228, 222, 0.85)";
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(44, 105);
        ctx.lineTo(44, 44);
        ctx.lineTo(105, 44);
        ctx.moveTo(W - 44, H - 105);
        ctx.lineTo(W - 44, H - 44);
        ctx.lineTo(W - 105, H - 44);
        ctx.stroke();

        // Header: personal wordmark + record meta.
        if (logo && logo.naturalWidth) {
            const logoHeight = 45;
            const logoWidth = logo.naturalWidth * logoHeight / logo.naturalHeight;
            ctx.drawImage(logo, 64, 62, logoWidth, logoHeight);
        } else {
            ctx.fillStyle = cream;
            ctx.font = "700 36px " + S;
            ctx.textAlign = "left";
            ctx.fillText("在下紫薯 · z1shu", 64, 96);
        }
        ctx.textAlign = "right";
        ctx.fillStyle = muted;
        ctx.font = "500 18px " + M;
        ctx.fillText("VATSIM · FLIGHT RECORD", 1016, 82);
        ctx.fillStyle = ice;
        ctx.font = "600 19px " + M;
        ctx.fillText(formatCardDate(flight.startedAt).toUpperCase(), 1016, 111);
        canvasLine(ctx, 64, 148, 1016, 148, "rgba(255,255,255,0.14)", 1.5);

        // Eyebrow.
        canvasLine(ctx, 64, 194, 100, 194, ice, 3);
        ctx.textAlign = "left";
        ctx.fillStyle = ice;
        ctx.font = "600 18px " + M;
        ctx.fillText("FLIGHT LOG / 飞行记录", 116, 200);

        // Route: two huge airport codes, connected by a curved cyan path.
        ctx.fillStyle = muted;
        ctx.font = "500 17px " + M;
        ctx.textAlign = "left";
        ctx.fillText("DEPARTURE / 出发", 64, 254);
        ctx.textAlign = "right";
        ctx.fillText("ARRIVAL / 到达", 1016, 254);

        ctx.fillStyle = cream;
        ctx.font = "700 172px " + D;
        ctx.textAlign = "left";
        ctx.fillText(flight.departure, 64, 428, 330);
        ctx.textAlign = "right";
        ctx.fillText(flight.arrival, 1016, 428, 330);

        ctx.save();
        ctx.setLineDash([3, 12]);
        ctx.lineCap = "round";
        ctx.strokeStyle = "rgba(107, 228, 222, 0.85)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(422, 382);
        ctx.quadraticCurveTo(540, 324, 658, 382);
        ctx.stroke();
        ctx.restore();
        canvasDot(ctx, 422, 382, 5, ice);
        canvasDot(ctx, 658, 382, 5, ice);
        const angle = Math.atan2(382 - 324, 658 - 540);
        ctx.save();
        ctx.strokeStyle = ice;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(658, 382);
        ctx.lineTo(658 - 16 * Math.cos(angle - 0.55), 382 - 16 * Math.sin(angle - 0.55));
        ctx.moveTo(658, 382);
        ctx.lineTo(658 - 16 * Math.cos(angle + 0.55), 382 - 16 * Math.sin(angle + 0.55));
        ctx.stroke();
        ctx.restore();
        canvasDashedLine(ctx, 64, 484, 1016, 484, "rgba(255,255,255,0.14)");

        // Callsign and date.
        ctx.fillStyle = ice;
        ctx.font = "500 17px " + M;
        ctx.textAlign = "left";
        ctx.fillText("CALLSIGN / 呼号", 64, 530);
        ctx.textAlign = "right";
        ctx.fillText("DATE / 北京时间", 1016, 530);
        ctx.fillStyle = cream;
        ctx.font = "700 82px " + D;
        ctx.textAlign = "left";
        ctx.fillText(flight.callsign, 64, 610, 570);
        ctx.textAlign = "right";
        ctx.font = "600 46px " + D;
        ctx.fillText(formatCardDate(flight.startedAt).toUpperCase(), 1016, 602);
        canvasDashedLine(ctx, 64, 652, 1016, 652, "rgba(255,255,255,0.14)");

        // Three stat columns.
        const statX = [64, 394, 724];
        const statLabels = ["AIRCRAFT / 机型", "BLOCK / 用时", "LOCAL TIME / 北京时间"];
        const statValues = [
            flight.aircraft,
            formatBlock(flight.durationMinutes),
            formatCardTimeRange(flight.startedAt, flight.endedAt)
        ];
        const statSizes = [58, 58, 51];
        for (let i = 0; i < 3; i += 1) {
            ctx.textAlign = "left";
            ctx.fillStyle = ice;
            ctx.font = "500 17px " + M;
            ctx.fillText(statLabels[i], statX[i], 702);
            ctx.fillStyle = cream;
            ctx.font = "700 " + statSizes[i] + "px " + D;
            ctx.fillText(statValues[i], statX[i], 772, i === 2 ? 292 : 300);
        }
        const planSummary = formatPlanSummary(flight);
        if (planSummary) {
            ctx.fillStyle = muted;
            ctx.font = "500 20px " + M;
            ctx.fillText(planSummary, 64, 821, 952);
        }
        canvasDashedLine(ctx, 64, 856, 1016, 856, "rgba(255,255,255,0.14)");

        // Planned route.
        ctx.fillStyle = ice;
        ctx.font = "600 17px " + M;
        ctx.textAlign = "left";
        ctx.fillText("PLANNED ROUTE / 计划航路", 64, 900);
        drawCanvasRoute(ctx, flight.route || "未提供航路信息", 64, 950, 952, 1152, D);
        canvasDashedLine(ctx, 64, 1190, 1016, 1190, "rgba(255,255,255,0.14)");

        // Footer signature and site address.
        ctx.textAlign = "left";
        ctx.fillStyle = cream;
        ctx.font = "700 25px " + S;
        ctx.fillText("在下紫薯 · z1shu", 64, 1240);
        ctx.fillStyle = "#a4b8ad";
        ctx.font = "500 18px " + S;
        ctx.fillText("飞在天上，也建在方块里。", 64, 1276);
        ctx.textAlign = "right";
        ctx.fillStyle = "#edf3ec";
        ctx.font = "600 22px " + D;
        ctx.fillText("ITSZ1SHU.GITHUB.IO/VATSIM", 1016, 1240);
        ctx.fillStyle = "#738b81";
        ctx.font = "500 15px " + M;
        ctx.fillText("PILOT " + (state.memberId || "—") + "  ·  RECORD " + String(flight.id).slice(-9), 1016, 1276);
        ctx.restore();
    }

    function canvasRoundRect(ctx, x, y, width, height, radius) {
        const r = Math.min(radius, width / 2, height / 2);
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + width, y, x + width, y + height, r);
        ctx.arcTo(x + width, y + height, x, y + height, r);
        ctx.arcTo(x, y + height, x, y, r);
        ctx.arcTo(x, y, x + width, y, r);
        ctx.closePath();
    }

    function canvasLine(ctx, x1, y1, x2, y2, color, width) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();
    }

    function canvasDashedLine(ctx, x1, y1, x2, y2, color) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([7, 9]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();
    }

    function canvasDot(ctx, x, y, radius, color) {
        ctx.save();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    function drawCanvasRoute(ctx, text, x, y, maxWidth, maxY, font) {
        const sizes = [33, 30, 27, 24, 21];
        for (let index = 0; index < sizes.length; index += 1) {
            const size = sizes[index];
            const lineHeight = Math.round(size * 1.36);
            const maxLines = Math.max(1, Math.floor((maxY - y) / lineHeight));
            ctx.font = "500 " + size + "px " + font;
            const wrapped = wrapCanvasLines(ctx, text, maxWidth, maxLines);
            if (!wrapped.truncated || index === sizes.length - 1) {
                ctx.fillStyle = "#e2ece5";
                ctx.textAlign = "left";
                wrapped.lines.forEach(function (line, lineIndex) {
                    ctx.fillText(line, x, y + lineIndex * lineHeight);
                });
                return;
            }
        }
    }

    function wrapCanvasLines(ctx, text, maxWidth, maxLines) {
        const tokens = String(text || "").trim().split(/\s+/).filter(Boolean);
        const lines = [];
        let line = "";

        function pushLongToken(token) {
            const characters = Array.from(token);
            let chunk = "";
            characters.forEach(function (character) {
                if (chunk && ctx.measureText(chunk + character).width > maxWidth) {
                    lines.push(chunk);
                    chunk = character;
                } else {
                    chunk += character;
                }
            });
            line = chunk;
        }

        for (let index = 0; index < tokens.length; index += 1) {
            const token = tokens[index];
            const candidate = line ? line + " " + token : token;
            if (ctx.measureText(candidate).width <= maxWidth) {
                line = candidate;
                continue;
            }
            if (line) {
                lines.push(line);
                line = "";
            }
            if (ctx.measureText(token).width <= maxWidth) {
                line = token;
            } else {
                pushLongToken(token);
            }
        }
        if (line) {
            lines.push(line);
        }

        let truncated = false;
        if (lines.length > maxLines) {
            lines.length = maxLines;
            truncated = true;
            let last = lines[maxLines - 1];
            while (last.length > 1 && ctx.measureText(last + "…").width > maxWidth) {
                last = last.slice(0, -1);
            }
            lines[maxLines - 1] = last.replace(/\s+$/g, "") + "…";
        }
        return { lines: lines, truncated: truncated };
    }

    /* ------------------------------ formatting ----------------------------- */

    function fitChars(value, width) {
        const characters = Array.from(String(value == null ? "" : value).trim().toUpperCase());
        while (characters.length < width) {
            characters.push(" ");
        }
        return characters.slice(0, width);
    }

    function localDate(iso) {
        const time = Date.parse(iso);
        return Number.isFinite(time) ? new Date(time + OFFSET_MS) : null;
    }

    function pad2(value) {
        return String(value).padStart(2, "0");
    }

    function formatTime(iso) {
        const date = localDate(iso);
        return date ? pad2(date.getUTCHours()) + ":" + pad2(date.getUTCMinutes()) : "--:--";
    }

    function formatBlock(minutes) {
        const total = Math.max(0, Math.round(Number(minutes) || 0));
        const hours = Math.floor(total / 60);
        const rest = total % 60;
        return String(hours).padStart(2, "0") + ":" + pad2(rest);
    }

    function formatLocalStamp(iso) {
        const date = localDate(iso);
        if (!date) {
            return "";
        }
        return date.getUTCFullYear() + "." + pad2(date.getUTCMonth() + 1) + "." + pad2(date.getUTCDate())
            + " " + pad2(date.getUTCHours()) + ":" + pad2(date.getUTCMinutes());
    }

    function formatDateDots(date) {
        return date
            ? date.getUTCFullYear() + "." + pad2(date.getUTCMonth() + 1) + "." + pad2(date.getUTCDate())
            : "----.--.--";
    }

    function formatLocalRange(startIso, endIso) {
        const start = localDate(startIso);
        const end = localDate(endIso);
        if (!start || !end) {
            return "--";
        }
        const sameDate = start.getUTCFullYear() === end.getUTCFullYear()
            && start.getUTCMonth() === end.getUTCMonth()
            && start.getUTCDate() === end.getUTCDate();
        if (sameDate) {
            return formatDateDots(start) + " " + formatTime(startIso) + "–" + formatTime(endIso);
        }
        return formatDateDots(start) + " " + formatTime(startIso) + " – "
            + formatDateDots(end) + " " + formatTime(endIso);
    }

    function formatCardDate(iso) {
        const date = localDate(iso);
        return date
            ? pad2(date.getUTCDate()) + " " + MONTHS[date.getUTCMonth()] + " " + date.getUTCFullYear()
            : "----";
    }

    function formatCardTimeRange(startIso, endIso) {
        const start = localDate(startIso);
        const end = localDate(endIso);
        if (!start || !end) {
            return "--:--";
        }
        const dayStart = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
        const dayEnd = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
        const dayOffset = Math.round((dayEnd - dayStart) / 86400000);
        return formatTime(startIso) + "–" + formatTime(endIso) + (dayOffset > 0 ? " +" + dayOffset : "");
    }

    function formatDurationWords(minutes) {
        const total = Math.max(0, Math.round(Number(minutes) || 0));
        const hours = Math.floor(total / 60);
        const rest = total % 60;
        const pieces = [];
        if (hours) {
            pieces.push(hours + " 小时");
        }
        if (rest || !hours) {
            pieces.push(rest + " 分钟");
        }
        return pieces.join(" ");
    }

    function sanitizeId(value) {
        return String(value).replace(/[^a-zA-Z0-9_-]/g, "-");
    }
})();
