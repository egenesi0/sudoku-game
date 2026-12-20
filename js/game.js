// game.js
// -------------------------------------------
// Sudoku UI: screens, board, input, hints, scoring, daily challenges,
// statistics and settings.
// -------------------------------------------

import * as E from "./engine.js";
import { load, save, DEFAULT_SETTINGS, emptyStats, exportAll, importAll } from "./store.js";
import { sfx, setSound } from "./sound.js";
import { t, initLang, currentLang } from "./lang.js";
import { isNative, nativeHook } from "./platform.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

const MAX_MISTAKES = 3;
const HINTS_PER_GAME = 3;
// in the app only: extra hints for a rewarded video once the free ones are used up
const AD_HINTS_PER_GAME = 3;
// a finish under this many seconds earns a time bonus
const PAR_TIME = { easy: 480, medium: 720, hard: 1080, expert: 1500, master: 2100, extreme: 2700 };
// level of each daily puzzle by weekday (0 = Sunday)
const DAILY_LEVELS = ["master", "easy", "medium", "hard", "medium", "hard", "expert"];
const DAILY_START = "2025-01-01";

// --- STATE ---
let settings = load("settings", DEFAULT_SETTINGS);
let stats = load("stats", {});
let daily = load("daily", {});
let history = load("history", []);
if (!Array.isArray(history)) history = [];
let game = load("game", null);
let selected = -1;
// the last cell the player was on: arrow keys carry on from it after a placed number clears the selection
let cursor = 40;
let notesMode = false;
// long-press a number to lock it: every empty cell you tap gets that number
let lockedDigit = 0;
const LONG_PRESS_MS = 300;
let clock = null;
let screen = "home";
let calMonth = monthStart(new Date());
let calSelected = todayKey();
let statsTab = "easy";

for (const lv of E.LEVEL_NAMES) stats[lv] = { ...emptyStats(), ...(stats[lv] || {}) };
if (game && (!Array.isArray(game.values) || game.values.length !== 81)) game = null;
if (game && !game.relaxed && isRelaxed()) game.relaxed = true;

// -------------------------------------------
// Helpers
// -------------------------------------------
function fmtTime(s) {
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${String(m).padStart(2, "0")}:${sec}`;
}
function fmtNum(n) {
    return new Intl.NumberFormat(currentLang()).format(n);
}
function dateKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function todayKey() {
    return dateKey(new Date());
}
function parseKey(k) {
    const [y, m, d] = k.split("-").map(Number);
    return new Date(y, m - 1, d);
}
function monthStart(d) {
    return new Date(d.getFullYear(), d.getMonth(), 1);
}
function fmtDate(k, opts = { day: "numeric", month: "long", year: "numeric" }) {
    return new Intl.DateTimeFormat(currentLang(), opts).format(parseKey(k));
}
function levelName(lv) {
    return t(`${lv}-diff`);
}
function dailyLevel(k) {
    return DAILY_LEVELS[parseKey(k).getDay()];
}
function saveGame() {
    save("game", game && !game.won ? game : null);
}
function inProgress() {
    return game && !game.won && game.values.some((v, i) => v && !game.puzzle[i]);
}

// Restarts a CSS animation class on an element.
function animate(el, cls, delay = 0) {
    if (!el || reduceMotion.matches) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    if (delay) el.style.setProperty("--d", `${delay}ms`);
    el.classList.add(cls);
    // one end listener per element: a stale one from an earlier run must not strip this run's class early
    if (el._animEnd) el.removeEventListener("animationend", el._animEnd);
    el._animEnd = () => {
        el.classList.remove(cls);
        el.style.removeProperty("--d");
        el._animEnd = null;
    };
    el.addEventListener("animationend", el._animEnd, { once: true });
}

// A counter's text: a short tick when a number changes (M4). No tick when it first
// appears or goes empty, and none when the text is the same.
function setCount(el, text) {
    if (!el || el.textContent === text) return;
    const tick = el.textContent !== "" && text !== "";
    el.textContent = text;
    if (tick) animate(el, "tick");
}

function countUp(el, to, fmt = fmtNum, dur = 900) {
    if (reduceMotion.matches) return (el.textContent = fmt(to));
    const t0 = performance.now();
    const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        el.textContent = fmt(Math.round(to * (1 - Math.pow(1 - p, 3))));
        if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    setTimeout(() => (el.textContent = fmt(to)), dur + 60);
}

let toastTimer = null;
function toast(msg, kind = "") {
    const el = $("#toast");
    el.textContent = msg;
    el.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3600);
}

// -------------------------------------------
// Dialogs
// -------------------------------------------
// Popups (every dialog) share one open and one close. CSS owns the keyframes and
// durations ([data-popup] in style.css); these helpers own the state. A pending
// close is cancelled on open, so a fast reopen is never closed by a stale timer.
function openPopup(d, nonModal = false) {
    if (typeof d === "string") d = $(d);
    clearTimeout(d._closeT);
    d._closeT = 0;
    d.classList.remove("closing");
    if (!d.open) (nonModal ? d.show() : d.showModal());
    return d;
}
// Adds .closing, then calls close() once the closing animation has run. The
// duration is read from the dialog's own closing animation, so JS and CSS can't drift.
function closePopup(d, done) {
    if (typeof d === "string") d = $(d);
    if (!d || !d.open || d.classList.contains("closing")) return;
    d.classList.add("closing");
    d._closeT = setTimeout(() => {
        d._closeT = 0;
        d.classList.remove("closing");
        d.close();
        if (done) done();
    }, closeMs(d));
}
function closeMs(d) {
    const v = getComputedStyle(d).animationDuration.split(",")[0].trim();
    return (v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000) || 0;
}
window.openPopup = openPopup;
window.closePopup = closePopup;
$$("dialog").forEach((d) => {
    d.addEventListener("click", (e) => {
        // click on the backdrop, or on a [data-close] button
        if (e.target === d || e.target.closest("[data-close]")) closePopup(d);
    });
    d.addEventListener("cancel", (e) => {
        e.preventDefault();
        if (d.id === "dlg-over") return; // must choose an option
        closePopup(d);
    });
    d.addEventListener("close", () => {
        if (screen === "play") startClock();
    });
});

let confirmAction = null;
let confirmCancel = null;
// opts: { cancel: label of the other button (default Cancel), onCancel: called when the box is
// closed without OK (that button, the backdrop or Escape) }
function confirmBox(text, okLabel, action, opts = {}) {
    $("#confirm-text").textContent = text;
    $("#confirm-ok").textContent = okLabel;
    $("#confirm-cancel").textContent = opts.cancel || t("cancel");
    confirmAction = action;
    confirmCancel = opts.onCancel || null;
    openPopup("#dlg-confirm");
}
$("#confirm-ok").addEventListener("click", () => {
    confirmCancel = null;
    closePopup("#dlg-confirm");
    const a = confirmAction;
    confirmAction = null;
    if (a) a();
});
$("#dlg-confirm").addEventListener("close", () => {
    const c = confirmCancel;
    confirmCancel = null;
    confirmAction = null;
    if (c) c();
});

// -------------------------------------------
// Routing
// -------------------------------------------
function go(route) {
    const hash = route === "home" ? "#/" : `#/${route}`;
    if (location.hash !== hash) location.hash = hash;
    else show(route);
}

// the delayed win dialog (see win()): leaving the screen first must cancel it
let winTimer = 0;

function show(route) {
    if (route === "play" && !game) route = "home";
    if (route !== "play" && game && game.won) game = null;
    clearTimeout(winTimer);
    screen = route;
    $$("dialog[open]").forEach((d) => d.close());
    $$(".screen").forEach((s) => s.classList.toggle("active", s.dataset.screen === route));
    $$("[data-route]").forEach((a) => a.classList.toggle("current", a.dataset.route === route));
    document.body.dataset.screen = route;
    window.scrollTo(0, 0);

    if (route === "home") renderHome();
    if (route === "daily") renderDaily();
    if (route === "stats") renderStats();
    if (route === "install") renderInstall();
    if (route === "play") {
        renderAll();
        startClock();
        if (game.lost) setTimeout(showOver, 300);
    } else stopClock();
}

function routeFromHash() {
    const r = location.hash.replace(/^#\/?/, "") || "home";
    const routes = ["home", "play", "daily", "stats"];
    if (!isNative) routes.push("install"); // the app is already installed
    return routes.includes(r) ? r : "home";
}
addEventListener("hashchange", () => show(routeFromHash()));

// -------------------------------------------
// New game
// -------------------------------------------
function newGame(level, { mode = "classic", date = null } = {}) {
    hintFocus = null;
    if (inProgress() && !game.lost) {
        breakStreak(game.level);
        recordGame("quit");
    } else if (game && game.lost) recordGame("lost"); // lost, but the game-over choice was never made
    const seed = mode === "daily" ? E.hashSeed(`daily:${date}`) : (Math.random() * 2 ** 32) >>> 0;
    const p = E.generate(level, seed);
    game = {
        mode,
        date,
        level,
        seed,
        puzzle: p.puzzle,
        solution: p.solution,
        values: p.puzzle.slice(),
        notes: new Array(81).fill(0),
        scored: new Array(81).fill(0),
        history: [],
        mistakes: 0,
        hints: HINTS_PER_GAME,
        adHints: 0,
        adContinues: 0,
        time: 0,
        score: 0,
        second: false,
        relaxed: isRelaxed(),
        paused: false,
        lost: false,
        won: false,
    };
    stats[level].started++;
    save("stats", stats);
    selected = -1;
    notesMode = false;
    setLock(0);
    saveGame();
    playIntro();
    go("play");
}

// A game is "relaxed" once it has been played, at any point, with the number check or the
// mistake limit turned off. It stays relaxed (saved with the game); nothing else changes here.
function isRelaxed() {
    return !settings.autoCheck || !settings.mistakeLimit;
}

function restartGame() {
    hintFocus = null;
    if (!game) return;
    Object.assign(game, {
        values: game.puzzle.slice(),
        notes: new Array(81).fill(0),
        history: [],
        mistakes: 0,
        hints: HINTS_PER_GAME,
        adHints: 0,
        adContinues: 0,
        time: 0,
        score: 0,
        scored: new Array(81).fill(0),
        second: false,
        relaxed: isRelaxed(),
        lost: false,
        paused: false,
    });
    selected = -1;
    setLock(0);
    saveGame();
    playIntro();
    renderAll();
}

// The board's intro class. A restart inside the 1.2s window restarts the timer,
// so the new intro plays in full (P15).
let introTimer = 0;
function playIntro() {
    const b = $("#board");
    clearTimeout(introTimer);
    b.classList.add("intro");
    introTimer = setTimeout(() => b.classList.remove("intro"), 1200);
}

function askNewGame(level, opts) {
    if (inProgress() && !game.lost && !(opts && opts.mode === "daily" && game.date === opts.date)) {
        confirmBox(t("new-warn"), t("start"), () => newGame(level, opts));
    } else newGame(level, opts);
}

// Keeps the last HISTORY_MAX finished games (newest last) for charts:
// { d: date, lv: level, t: seconds, s: score, m: mistakes, r: "won" | "lost" | "quit", daily?: true }
const HISTORY_MAX = 50;
function recordGame(result) {
    if (!game) return;
    const g = game;
    const entry = { d: todayKey(), lv: g.level, t: g.time, s: g.score, m: g.mistakes, r: result };
    if (g.mode === "daily") entry.daily = true;
    history.push(entry);
    if (history.length > HISTORY_MAX) history = history.slice(-HISTORY_MAX);
    save("history", history);
}

function breakStreak(level) {
    stats[level].streak = 0;
    save("stats", stats);
}

// -------------------------------------------
// Clock
// -------------------------------------------
function startClock() {
    stopClock();
    if (!game || game.won || game.lost || game.paused || screen !== "play") return;
    if (document.querySelector("dialog[open]")) return;
    clock = setInterval(() => {
        game.time++;
        renderTime();
        if (game.time % 5 === 0) saveGame();
    }, 1000);
}
function stopClock() {
    clearInterval(clock);
    clock = null;
}
function setPaused(p) {
    if (!game || game.won || game.lost) return;
    game.paused = p;
    saveGame();
    renderAll();
    if (p) stopClock();
    else startClock();
}
document.addEventListener("visibilitychange", () => {
    if (document.hidden && screen === "play" && game && !game.paused) setPaused(true);
    if (document.hidden) saveGame();
});
addEventListener("pagehide", saveGame);

// -------------------------------------------
// Board
// -------------------------------------------
const boardEl = $("#board");
const cells = [];

function buildBoard() {
    for (let i = 0; i < 81; i++) {
        const c = document.createElement("div");
        c.className = "cell";
        c.setAttribute("role", "gridcell");
        c.dataset.i = i;
        const r = E.rowOf(i);
        const col = E.colOf(i);
        if (col % 3 === 2 && col !== 8) c.classList.add("br");
        if (r % 3 === 2 && r !== 8) c.classList.add("bb");
        c.style.setProperty("--r", r);
        c.style.setProperty("--c", col);
        c.innerHTML =
            '<span class="v"></span><span class="notes">' +
            [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<i>${d}</i>`).join("") +
            "</span>";
        c._v = c.firstChild;
        c._notes = c.lastChild;
        boardEl.appendChild(c);
        cells.push(c);
    }
    boardEl.addEventListener("pointerdown", (e) => {
        const c = e.target.closest(".cell");
        if (!c || !game || game.paused) return;
        const i = +c.dataset.i;
        select(i);
        // number lock: an empty cell gets the locked number (or note) right away
        if (lockedDigit && !game.values[i] && !game.won && !game.lost) return input(lockedDigit);
        sfx.tap();
    });
}

function buildNumpad() {
    const pad = $("#numpad");
    for (let d = 1; d <= 9; d++) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "num";
        b.dataset.d = d;
        b.innerHTML = `<span class="num__d">${d}</span><span class="num__left"></span>`;
        // long-press locks the number; a tap while a number is locked switches
        // the lock to this number, or releases it if it's the same one
        let timer = null;
        let long = false;
        b.addEventListener("pointerdown", () => {
            long = false;
            clearTimeout(timer);
            timer = setTimeout(() => {
                long = true;
                animate(b, "press");
                setLock(lockedDigit === d ? 0 : d);
            }, LONG_PRESS_MS);
        });
        for (const ev of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(ev, () => clearTimeout(timer));
        b.addEventListener("contextmenu", (e) => e.preventDefault());
        b.addEventListener("click", () => {
            if (long) {
                long = false;
                return;
            }
            animate(b, "press");
            if (lockedDigit) return setLock(lockedDigit === d ? 0 : d);
            input(d);
        });
        pad.appendChild(b);
    }
}

function setLock(d) {
    if (d && (!game || game.won || game.lost)) d = 0;
    // a different lock starts fresh: the last cell filled with the old number
    // would otherwise stay selected (outlined, with its number highlighted)
    if (d !== lockedDigit) selected = -1;
    lockedDigit = d;
    $$(".num").forEach((b) => {
        const on = +b.dataset.d === d;
        b.classList.toggle("locked", on);
        b.setAttribute("aria-pressed", String(on));
    });
    if (d) nativeHook("lock", d);
    renderBoard();
}

function select(i) {
    selected = i;
    if (i >= 0) cursor = i;
    if (hintFocus && i !== hintFocus.cell) hintFocus = null;
    renderBoard();
}

function isLocked(i) {
    return !!game.puzzle[i] || (settings.autoCheck && game.values[i] && game.values[i] === game.solution[i]);
}

function sameUnit(a, b) {
    return E.rowOf(a) === E.rowOf(b) || E.colOf(a) === E.colOf(b) || E.boxOf(a) === E.boxOf(b);
}

function renderBoard() {
    if (!game) return;
    const g = game;
    // a locked number is highlighted everywhere, even with "highlight identical numbers" off
    const sv = lockedDigit || (selected >= 0 ? g.values[selected] : 0);
    const showSame = settings.highlightSame || !!lockedDigit;
    boardEl.classList.toggle("is-paused", g.paused);
    for (let i = 0; i < 81; i++) {
        const c = cells[i];
        const v = g.values[i];
        const vEl = c._v;
        const txt = v ? String(v) : "";
        if (vEl.textContent !== txt) vEl.textContent = txt;

        const notesEl = c._notes;
        // During a hint, the target's notes say what the solver knew: a naked single shows all nine
        // (its digit gold, the rest struck); a hidden single shows only its digit (gold). A cell
        // in a hidden single's unit that has lost the digit shows just that digit, struck.
        const hf = hintFocus;
        const target = !!hf && hf.kind !== "notes" && hf.cell >= 0 && i === hf.cell && !v;
        const lost = !!hf && !v && hf.region[i] && !target;
        let nm = v ? 0 : g.notes[i];
        if (target) nm = hf.hidden ? E.bit(hf.digit) : 0x1ff;
        else if (lost) nm = E.bit(hf.digit);
        for (let d = 1; d <= 9; d++) {
            const b = E.bit(d);
            const on = !!(nm & b);
            const n = notesEl.children[d - 1];
            n.classList.toggle("on", on);
            n.classList.toggle("hit", on && showSame && sv === d);
            n.classList.toggle("hl-ans", target && !!(hf.marks[i] & b));
            n.classList.toggle("hl-elim", (target || lost) && on && !(hf.marks[i] & b));
        }

        const wrong = !!v && !g.puzzle[i] && settings.autoCheck && v !== g.solution[i];
        let conflict = false;
        if (v && settings.highlightDup) {
            for (const p of E.PEERS[i])
                if (g.values[p] === v) {
                    conflict = true;
                    break;
                }
        }
        c.classList.toggle("given", !!g.puzzle[i]);
        c.classList.toggle("user", !!v && !g.puzzle[i]);
        c.classList.toggle("wrong", wrong);
        c.classList.toggle("conflict", conflict && !wrong);
        c.classList.toggle("selected", i === selected);
        // while a hint is up, the gold explanation is the only region highlight (no row/column/box tint)
        c.classList.toggle("area", !hintFocus && settings.highlightArea && !lockedDigit && selected >= 0 && i !== selected && sameUnit(i, selected));
        c.classList.toggle("same", showSame && !!sv && v === sv && i !== selected);
        // hint highlight (gold): the target, the filled cells that rule things out (blockers),
        // the empty cells a hidden single has ruled out (region), and pencil-mark fills
        c.classList.toggle("hl-target", !!hf && hf.cell === i);
        c.classList.toggle("hl-block", !!hf && !!v && !!hf.blockers[i]);
        c.classList.toggle("hl-num", !!hf && !!v && !!hf.blockers[i]);
        c.classList.toggle("hl-region", !!hf && !v && !!hf.region[i]);
        c.classList.toggle("hl-notes", !!hf && hf.kind === "notes" && !v);
        c.setAttribute("aria-label", `r${E.rowOf(i) + 1}c${E.colOf(i) + 1} ${v || ""}`);
    }
}

function renderNumpad() {
    if (!game) return;
    const count = new Array(10).fill(0);
    game.values.forEach((v, i) => {
        if (v && (!settings.autoCheck || v === game.solution[i])) count[v]++;
    });
    $$(".num").forEach((b) => {
        const d = +b.dataset.d;
        const left = 9 - count[d];
        setCount(b.querySelector(".num__left"), left > 0 ? String(left) : "");
        const wasDone = b.classList.contains("done");
        b.classList.toggle("done", left <= 0);
        if (left <= 0 && d === lockedDigit) setLock(0);
        if (left <= 0 && !wasDone) animate(b, "finish");
    });
    $("#numpad").classList.toggle("notes-mode", notesMode);
}

function renderHud() {
    if (!game) return;
    const lvl = levelName(game.level);
    $("#hud-level").textContent = game.mode === "daily" ? `${lvl} · ${fmtDate(game.date, { day: "numeric", month: "short" })}` : lvl;
    $("#hud-mistakes").textContent = settings.mistakeLimit ? `${game.mistakes}/${MAX_MISTAKES}` : game.mistakes;
    $("#hud-mistakes-cell").hidden = !settings.autoCheck;
    $("#hud-score").textContent = fmtNum(game.score);
    // out of free hints with a video able to earn one more: a video badge instead of the 0
    const videoHint = game.hints <= 0 && !game.won && !game.lost && (game.adHints || 0) < AD_HINTS_PER_GAME && adsAvailable();
    const hb = $("#hint-badge");
    if (videoHint !== hb.classList.contains("video")) {
        hb.classList.toggle("video", videoHint);
        hb.textContent = "";
        if (videoHint) {
            hb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="3.5"/><path d="M10 9.2v5.6l4.8-2.8z"/></svg>';
            animate(hb, "pop");
        }
    }
    if (!videoHint) setCount(hb, String(game.hints));
    $("#t-hint").classList.toggle("empty", game.hints <= 0 && !videoHint);
    $("#t-hint").setAttribute("aria-label", videoHint ? t("ad-hint-label") : `${t("hint")} (${game.hints})`);
    $("#t-notes").setAttribute("aria-pressed", String(notesMode));
    $("#t-notes").classList.toggle("on", notesMode);
    $("#notes-badge").textContent = notesMode ? t("on") : t("off");
    $("#pause").classList.toggle("is-paused", game.paused);
    $("#paused").hidden = !game.paused;
    $(".hud").classList.toggle("no-timer", !settings.timer);
    renderTime();
}

function renderTime() {
    $("#hud-time").textContent = settings.timer ? fmtTime(game.time) : "—";
}

function renderAll() {
    renderHud();
    renderBoard();
    renderNumpad();
}

// -------------------------------------------
// Moves
// -------------------------------------------
function snapshot(list, i) {
    if (!list.some((s) => s.i === i)) list.push({ i, v: game.values[i], n: game.notes[i] });
}

// A history entry is the list of cell snapshots [{ i, v, n }] a move changed. A move that
// scored is saved as { c: snapshots, pts, sc: [cells it marked scored] } instead, so undo can
// take the points back. Older saves only have plain lists: those undo as before.
function pushHistory(changes) {
    game.history.push(changes);
    if (game.history.length > 300) game.history.shift();
}

function clearNotesAround(i, d, changes) {
    const b = E.bit(d);
    for (const p of E.PEERS[i]) {
        if (game.notes[p] & b) {
            snapshot(changes, p);
            game.notes[p] &= ~b;
        }
    }
}

function input(d, forceNote = false) {
    if (!game || game.won || game.lost || game.paused) return;
    if (selected < 0) {
        // no cell chosen: just highlight that digit's cells
        const first = game.values.findIndex((v) => v === d);
        if (first >= 0) select(first);
        return;
    }
    if (notesMode || forceNote) toggleNote(selected, d);
    else place(selected, d);
}

function toggleNote(i, d) {
    if (game.values[i]) {
        animate(cells[i], "nudge");
        return;
    }
    const changes = [];
    snapshot(changes, i);
    game.notes[i] ^= E.bit(d);
    pushHistory(changes);
    sfx.note();
    renderBoard();
    animate(cells[i]._notes.children[d - 1], "pop");
    saveGame();
}

function place(i, d, fromHint = false) {
    if (!fromHint) hintFocus = null;
    const g = game;
    if (isLocked(i)) {
        animate(cells[i], "nudge");
        return;
    }
    if (g.values[i] === d && !fromHint) return;

    const changes = [];
    snapshot(changes, i);
    g.values[i] = d;
    g.notes[i] = 0;
    const correct = d === g.solution[i];
    if (settings.autoNotes && (correct || !settings.autoCheck)) clearNotesAround(i, d, changes);
    pushHistory(changes);

    if (!correct && settings.autoCheck) {
        g.mistakes++;
        sfx.wrong();
        nativeHook("mistake");
        renderAll();
        animate(cells[i], "shake");
        if (settings.mistakeLimit) animate($("#hud-mistakes"), "bump");
        if (settings.mistakeLimit && g.mistakes >= MAX_MISTAKES) lose();
        saveGame();
        return;
    }

    const base = E.LEVELS[g.level].base;
    let gained = 0;
    const newlyScored = correct && !g.scored[i];
    if (newlyScored) {
        g.scored[i] = 1;
        if (!fromHint) gained += base;
    }

    // completed rows, columns, boxes
    const done = correct ? completedUnits(i) : [];
    if (done.length && !fromHint) gained += done.length * base * 2;
    g.score += gained;
    // remember what this move earned, so undoing it takes exactly that back
    if (newlyScored || gained) g.history[g.history.length - 1] = { c: changes, pts: gained, sc: newlyScored ? [i] : [] };

    // the number is in: let go of the cell, so its highlight (and its row, column, box and
    // same-number tints) doesn't linger until another cell is tapped. A wrong number keeps
    // the cell selected (above), so it can be fixed straight away.
    if (selected === i) selected = -1;
    renderAll();
    animate(cells[i], fromHint ? "hinted" : "pop");
    if (gained) {
        animate($("#hud-score"), "bump");
        floatScore(i, gained);
    }

    if (isSolved()) return win(i);
    if (done.length) {
        sfx.unit();
        nativeHook("line", done.length);
        wave(i, done);
    } else if (!fromHint) {
        sfx.place();
        nativeHook("place");
    }

    if (!settings.autoCheck && g.values.every((v) => v)) toast(t("complete-wrong"), "warn");
    saveGame();
}

function completedUnits(i) {
    const out = [];
    for (const u of [E.rowOf(i), 9 + E.colOf(i), 18 + E.boxOf(i)]) {
        if (E.UNITS[u].every((j) => game.values[j] === game.solution[j])) out.push(u);
    }
    return out;
}

function isSolved() {
    return game.values.every((v, i) => v === game.solution[i]);
}

function wave(from, units) {
    const fr = E.rowOf(from);
    const fc = E.colOf(from);
    const seen = new Set();
    for (const u of units)
        for (const j of E.UNITS[u]) {
            if (seen.has(j)) continue;
            seen.add(j);
            const dist = Math.max(Math.abs(E.rowOf(j) - fr), Math.abs(E.colOf(j) - fc));
            animate(cells[j], "wave", dist * 55 + 1);
        }
    for (const u of units) unitSheen(u, from);
}

// A completed row, column or box: its outline lights up and a band of light sweeps along it,
// away from the number that completed it.
function unitSheen(u, from) {
    if (reduceMotion.matches) return;
    const board = $("#board");
    const fx = document.createElement("div");
    const k = u % 9;
    const r = E.rowOf(from);
    const c = E.colOf(from);
    let box;
    if (u < 9) box = [0, k, 9, 1, "row", c >= 5];
    else if (u < 18) box = [k, 0, 1, 9, "col", r >= 5];
    else box = [(k % 3) * 3, Math.floor(k / 3) * 3, 3, 3, "box", (c % 3) + (r % 3) >= 3];
    const [x, y, w, h, kind, rev] = box;
    fx.className = `unit-fx unit-fx--${kind}${rev ? " unit-fx--rev" : ""}`;
    fx.setAttribute("aria-hidden", "true");
    Object.assign(fx.style, { left: `${(x * 100) / 9}%`, top: `${(y * 100) / 9}%`, width: `${(w * 100) / 9}%`, height: `${(h * 100) / 9}%` });
    fx.innerHTML = '<span class="unit-fx__band"></span>';
    board.appendChild(fx);
    fx.addEventListener("animationend", (e) => e.target === fx && fx.remove());
    setTimeout(() => fx.remove(), 1500);
}

function floatScore(i, pts) {
    if (reduceMotion.matches) return;
    const f = document.createElement("span");
    f.className = "float";
    f.textContent = `+${pts}`;
    cells[i].appendChild(f);
    f.addEventListener("animationend", () => f.remove(), { once: true });
}

function erase() {
    if (!game || game.won || game.lost || game.paused || selected < 0) return;
    const i = selected;
    if (isLocked(i)) {
        animate(cells[i], "nudge");
        return;
    }
    if (!game.values[i] && !game.notes[i]) return;
    const changes = [];
    snapshot(changes, i);
    game.values[i] = 0;
    game.notes[i] = 0;
    pushHistory(changes);
    sfx.tap();
    renderAll();
    animate(cells[i], "fade");
    saveGame();
}

function undo() {
    if (!game || game.won || game.lost || game.paused) return;
    hintFocus = null;
    const entry = game.history.pop();
    if (!entry) return;
    const changes = Array.isArray(entry) ? entry : entry.c;
    for (const s of changes) {
        game.values[s.i] = s.v;
        game.notes[s.i] = s.n;
    }
    // a move that scored gives its points back, and its cell can score again when refilled
    const pts = Array.isArray(entry) ? 0 : entry.pts || 0;
    if (!Array.isArray(entry)) for (const j of entry.sc || []) game.scored[j] = 0;
    if (pts) game.score = Math.max(0, game.score - pts);
    selected = changes[0].i;
    sfx.tap();
    renderAll();
    if (pts) animate($("#hud-score"), "bump");
    animate(cells[selected], "fade");
    saveGame();
}

function hint() {
    if (!game || game.won || game.lost || game.paused) return;
    // the same step is still up (no move since): replay its explanation instead of spending
    // another hint on it
    if (hintFocus && hintFocus.cell >= 0 && hintFocus.kind !== "wrong") return playHint(hintFocus);
    if (game.hints <= 0) {
        animate($("#t-hint"), "nudge");
        if (adsAvailable() && (game.adHints || 0) < AD_HINTS_PER_GAME) {
            const left = AD_HINTS_PER_GAME - (game.adHints || 0);
            return confirmBox(t("ad-hint-ask", { n: left }), t("yes"), watchForHint, { cancel: t("no") });
        }
        return toast(t("no-hints"));
    }
    const h = findHint();
    if (!h) return;
    // nothing to add and no logical step: don't spend a hint on it
    if (h.kind === "notes" && !h.fill) return toast(h.text);
    spendHint(h);
    const wait = setFocus(h);

    // The app can explain the hint in its own sheet and let the player choose
    // to see the cell or place the number. In a browser this does nothing.
    const actions = {
        place: () => placeHint(h),
        replay: () => playHint(hintFocus),
        show: () => {
            if (h.cell < 0) return;
            selected = h.cell;
            renderBoard();
        },
    };
    // the candidate list stays here: the sheet only needs the text, cell and kind
    const { marks: _marks, ...shown } = h;
    const info = { ...shown, left: game.hints, total: HINTS_PER_GAME };
    if (nativeHook("hint", info, actions) === true) return;

    // In a browser the number goes in once the explanation has played on the board. A move made
    // meanwhile clears the focus, and then the number is left alone.
    const shownAs = hintFocus;
    toast(h.text);
    setTimeout(() => {
        if (hintFocus === shownAs && !game.paused) placeHint(h);
    }, wait);
}

// -------------------------------------------
// Rewarded videos (the Android app only)
// -------------------------------------------
// The app can define window.sudokuHost.rewarded = { available(), show(kind) }, where
// show(kind) plays an optional video and resolves true once the player has earned the
// reward (kind "hint" | "continue"). The website never defines it, so there it is
// ad-free and everything below stays unused.
function rewarded() {
    const r = window.sudokuHost && window.sudokuHost.rewarded;
    return r && typeof r.show === "function" ? r : null;
}
function adsAvailable() {
    const r = rewarded();
    try {
        return !!(r && typeof r.available === "function" && r.available());
    } catch (e) {
        return false;
    }
}
let adBusy = false;
async function watchAd(kind) {
    const r = rewarded();
    if (!r || adBusy) return false;
    adBusy = true;
    stopClock();
    let ok = false;
    try {
        ok = (await r.show(kind)) === true;
    } catch (e) {
        ok = false;
    }
    adBusy = false;
    // a full-screen video hides the page, which pauses the game: carry on where the player was
    if (game && game.paused) setPaused(false);
    else startClock();
    if (!ok) toast(t("ad-none"), "warn");
    return ok;
}
async function watchForHint() {
    if (!(await watchAd("hint")) || !game || game.won || game.lost) return;
    game.adHints = (game.adHints || 0) + 1;
    game.hints++;
    saveGame();
    renderHud();
    hint();
}

// Works out the next hint without changing anything:
// { cell, digit, kind, text }, kind = wrong | naked | hidden-row |
// hidden-col | hidden-box | advanced | reveal
function findHint() {
    const g = game;

    // a wrong number on the board is the first thing worth pointing out
    const wrong = g.values.findIndex((v, i) => v && !g.puzzle[i] && v !== g.solution[i]);
    if (wrong >= 0 && (selected < 0 || selected === wrong || !g.values[selected] || g.values[selected] === g.solution[selected])) {
        const n = g.solution[wrong];
        return { cell: wrong, digit: n, kind: "wrong", text: t("hint-wrong", { n }) };
    }

    const known = g.values.map((v, i) => (v === g.solution[i] ? v : 0));
    const prefer = selected >= 0 && !known[selected] ? selected : -1;
    const step = E.nextStep(known, prefer);
    if (step) {
        const kind = step.tech > 1 ? "advanced" : step.kind;
        const text = `${t(`hint-${kind}`, { n: step.digit })} ${t("hint-legend")}`;
        // marks: the candidates the solver had, so the struck notes match what it used
        return { cell: step.cell, digit: step.digit, kind, unit: step.unit, marks: step.marks, text };
    }
    // No logical step left: fill in the possible numbers of every empty cell instead of guessing.
    const marks = E.pencilMarks(known);
    let stale = 0;
    for (let i = 0; i < 81; i++) if (!g.values[i] && g.notes[i] !== marks[i]) stale++;
    return {
        cell: -1,
        digit: 0,
        kind: "notes",
        unit: null,
        marks,
        fill: stale > 0,
        text: t(stale > 0 ? "hint-notes" : "hint-notes-done"),
    };
}

// The gold highlight: the target cell, the unit or peers that decide it, and
// the numbers in that region that matter. Cleared on the next move.
let hintFocus = null;
// The gold explanation. Only the cells that do the ruling out are gold: the filled cells that
// rule out each other number (naked), or the copies of the digit that block the unit's other
// empty cells (hidden). Nothing is tinted just for sharing a row, column or box.
function setFocus(h) {
    const g = game;
    const known = g.values.map((v, i) => (v === g.solution[i] ? v : 0));
    const blockers = new Uint8Array(81);
    const region = new Uint8Array(81);
    if (h.kind !== "notes" && h.kind !== "wrong" && h.cell >= 0) {
        const ex = E.explainStep(known, h);
        for (const j of ex.blockers) blockers[j] = 1;
        // hidden single: the unit's empty cells that have lost the digit (shaded, struck notes)
        for (const x of ex.region) region[x] = 1;
    }
    hintFocus = {
        cell: h.cell,
        digit: h.digit,
        kind: h.kind,
        hidden: typeof h.unit === "number",
        unit: typeof h.unit === "number" ? h.unit : -1,
        blockers,
        region,
        marks: h.marks || E.pencilMarks(known),
    };
    renderBoard();
    return playHint(hintFocus);
}

// Plays the explanation of the current hint. The target's row, column and box are swept in turn
// (a hidden single: its one unit), then the cells that have lost the digit fade and the cells that
// decide it light up one at a time, then, for a naked single, the target's ruled-out notes fall
// away and the target pulses. animate() skips all of it when the device asks for reduced motion.
const SWEEP_MS = 45, REASON_MS = 170, NOTE_MS = 90;
function playHint(f) {
    if (reduceMotion.matches || !f || f.cell < 0 || f.kind === "wrong" || f.kind === "notes") return 0;
    const tgt = cells[f.cell];
    const units = f.unit >= 0
        ? [E.UNITS[f.unit]]
        : [E.UNITS[E.rowOf(f.cell)], E.UNITS[9 + E.colOf(f.cell)], E.UNITS[18 + E.boxOf(f.cell)]];
    const seen = new Uint8Array(81);
    seen[f.cell] = 1;
    const lost = [], reasons = [];
    let k = 0;
    for (const u of units)
        for (const i of u) {
            if (seen[i]) continue;
            seen[i] = 1;
            animate(cells[i], "hint-sweep", k * SWEEP_MS);
            if (f.region[i]) lost.push(i);
            if (f.blockers[i]) reasons.push(i);
            k++;
        }
    let t = k * SWEEP_MS + 100;
    lost.forEach((i, n) => animate(cells[i], "hint-lost", t + n * REASON_MS));
    t += lost.length * REASON_MS;
    reasons.forEach((i, n) => animate(cells[i], "hint-reason", t + n * REASON_MS));
    t += reasons.length * REASON_MS;
    let struck = 0;
    for (let d = 1; d <= 9; d++) {
        const el = tgt._notes.children[d - 1];
        if (!el.classList.contains("hl-elim")) continue;
        strikeNote(el, t + struck * NOTE_MS);
        struck++;
    }
    t += struck * NOTE_MS;
    animate(tgt, "hl-pulse", t);
    return t + 500;
}
function strikeNote(el, delay) {
    el.style.animation = `note-out 0.4s var(--ease) ${delay}ms both`;
    el.addEventListener("animationend", () => (el.style.animation = ""), { once: true });
}
function clearFocus() {
    if (!hintFocus) return;
    hintFocus = null;
    renderBoard();
}

// Pencil marks for every empty cell, as one undoable move.
function fillNotes(marks) {
    const g = game;
    const list = [];
    for (let i = 0; i < 81; i++) {
        if (g.values[i] || g.notes[i] === marks[i]) continue;
        snapshot(list, i);
        g.notes[i] = marks[i];
    }
    if (list.length) pushHistory(list);
}

// Uses up one hint; the hinted cell won't score points.
function spendHint(h) {
    if (h.cell >= 0) {
        selected = h.cell;
        game.scored[h.cell] = 1;
    }
    game.hints--;
    sfx.hint();
    renderAll();
    saveGame();
}

function placeHint(h) {
    // placing from the hint sheet ends the explanation: its gold highlights go away with it
    hintFocus = null;
    if (!game || game.won || game.lost) return;
    if (h.kind === "notes") {
        fillNotes(h.marks);
        renderAll();
        saveGame();
        return;
    }
    if (h.kind === "wrong") game.values[h.cell] = 0;
    selected = h.cell;
    place(h.cell, h.digit, true);
    saveGame();
}

// -------------------------------------------
// Win / lose
// -------------------------------------------
function win(last) {
    const g = game;
    g.won = true;
    stopClock();
    const base = E.LEVELS[g.level].base;
    const par = PAR_TIME[g.level];
    const timeBonus = Math.round(base * 30 * Math.max(0, 1 - g.time / par));
    const perfectBonus = g.mistakes === 0 ? base * 10 : 0;
    g.score += timeBonus + perfectBonus;

    const s = stats[g.level];
    const record = !s.bestTime || g.time < s.bestTime;
    s.won++;
    if (g.mistakes === 0) s.perfect++;
    if (record) {
        s.bestTime = g.time;
        s.bestDate = todayKey();
    }
    s.totalTime += g.time;
    s.streak++;
    s.bestStreak = Math.max(s.bestStreak, s.streak);
    s.bestScore = Math.max(s.bestScore, g.score);
    save("stats", stats);
    recordGame("won");
    if (g.mode === "daily") {
        daily[g.date] = { time: g.time, score: g.score, level: g.level };
        save("daily", daily);
    }
    save("game", null);

    selected = -1;
    renderAll();
    sfx.win();
    nativeHook("win");
    // ripple across the whole board from the last cell
    const fr = E.rowOf(last);
    const fc = E.colOf(last);
    cells.forEach((c, j) => {
        const dist = Math.hypot(E.rowOf(j) - fr, E.colOf(j) - fc);
        animate(c, "wave", Math.round(dist * 60) + 1);
    });

    clearTimeout(winTimer);
    winTimer = setTimeout(
        () => {
            $("#win-record").hidden = !record || s.won === 1;
            $("#win-next").textContent = g.mode === "daily" ? t("back-calendar") : t("new-game");
            const rows = [
                [t("time"), fmtTime(g.time)],
                [t("level"), levelName(g.level)],
                [t("mistakes"), g.mistakes],
                [t("time-bonus"), `+${fmtNum(timeBonus)}`],
            ];
            if (perfectBonus) rows.push([t("perfect-bonus"), `+${fmtNum(perfectBonus)}`]);
            $("#win-list").innerHTML = rows
                .map(([k, v]) => `<li><span>${k}</span><b>${v}</b></li>`)
                .join("");
            openPopup("#dlg-win");
            countUp($("#win-score"), g.score, fmtNum, 1100);
        },
        reduceMotion.matches ? 100 : 1300,
    );
}

function lose() {
    game.lost = true;
    stopClock();
    sfx.lose();
    saveGame();
    setTimeout(askContinue, 700);
}

// In the app with videos, the 3rd mistake first asks whether to watch one and carry on. No (or
// closing the box) shows game over. On the website it's straight to game over.
function askContinue() {
    if (!game || !game.lost) return;
    if (game.second || !adsAvailable()) return showOver();
    confirmBox(t("ad-continue-ask"), t("yes"), continueByAd, { cancel: t("no"), onCancel: () => showOver(true) });
}
async function continueByAd() {
    if (!game || !game.lost) return;
    const ok = await watchAd("continue");
    if (!game || !game.lost) return;
    // no video could be shown: game over, which then offers the free second chance
    if (!ok) return showOver();
    game.adContinues = (game.adContinues || 0) + 1;
    takeSecondChance();
}
function takeSecondChance() {
    game.second = true;
    game.lost = false;
    game.mistakes = MAX_MISTAKES - 1;
    saveGame();
    renderAll();
    startClock();
}

// One way back per game after the 3rd mistake. On the website (and in the app when no video
// can be shown) it's the free second chance; in the app with videos it's a rewarded video.
let overByAd = false;
// declined: the player said no to the video, so there's no way back on this screen
function showOver(declined = false) {
    if (!game || !game.lost) return;
    overByAd = adsAvailable();
    const btn = $("#over-second");
    btn.textContent = t(overByAd ? "ad-continue" : "second-chance");
    btn.disabled = false;
    btn.hidden = game.second || declined;
    openPopup("#dlg-over");
}

function finishLost() {
    if (game && game.lost) {
        breakStreak(game.level);
        recordGame("lost");
        save("game", null);
    }
}

$("#over-second").addEventListener("click", async (e) => {
    if (!game || !game.lost) return;
    if (overByAd) {
        const btn = e.currentTarget;
        btn.disabled = true;
        const ok = await watchAd("continue");
        btn.disabled = false;
        if (!game || !game.lost) return;
        if (!ok) {
            // no video could be loaded at all: the free second chance, as on the website
            overByAd = adsAvailable();
            btn.textContent = t(overByAd ? "ad-continue" : "second-chance");
            return;
        }
        game.adContinues = (game.adContinues || 0) + 1;
    }
    closePopup("#dlg-over");
    takeSecondChance();
});
$("#over-new").addEventListener("click", () => {
    const lv = game.level;
    const daily = game.mode === "daily";
    finishLost();
    game = null;
    closePopup("#dlg-over");
    if (daily) go("daily");
    else newGame(lv);
});
$("#over-home").addEventListener("click", () => {
    finishLost();
    game = null;
    closePopup("#dlg-over");
    go("home");
});
$("#win-next").addEventListener("click", () => {
    closePopup("#dlg-win");
    if (game.mode === "daily") {
        game = null;
        go("daily");
    } else newGame(game.level);
});
$("#win-home").addEventListener("click", () => {
    closePopup("#dlg-win");
    game = null;
    go("home");
});

// -------------------------------------------
// Controls
// -------------------------------------------
$("#t-undo").addEventListener("click", undo);
$("#t-erase").addEventListener("click", erase);
$("#t-hint").addEventListener("click", hint);
$("#t-notes").addEventListener("click", () => {
    notesMode = !notesMode;
    sfx.tap();
    renderHud();
    renderNumpad();
    animate($("#notes-badge"), "pop");
});
$("#pause").addEventListener("click", () => setPaused(!game.paused));
$("#resume-play").addEventListener("click", () => setPaused(false));
// one "Select difficulty" sheet, opened from the home page and from play
function openNewSheet() {
    $("#new-warn").hidden = !inProgress();
    $("#new-restart").hidden = !game;
    renderLevelRows($("#new-level-list"), (lv) => {
        closePopup("#dlg-new");
        newGame(lv);
    });
    openPopup("#dlg-new");
    stopClock();
}
$("#play-new").addEventListener("click", openNewSheet);
$("#home-new").addEventListener("click", openNewSheet);
$("#new-restart").addEventListener("click", () => {
    closePopup("#dlg-new");
    restartGame();
});

document.addEventListener("keydown", (e) => {
    if (screen !== "play" || !game || document.querySelector("dialog[open]")) return;
    if (e.target.closest?.("input, textarea, select")) return;
    const k = e.key;
    const digit = /^(Digit|Numpad)([1-9])$/.exec(e.code);
    if (digit && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        return input(+digit[2], e.shiftKey);
    }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "z") {
        e.preventDefault();
        return undo();
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const moves = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 };
    if (k in moves) {
        e.preventDefault();
        if (game.paused) return;
        if (selected < 0) return select(cursor);
        const r = E.rowOf(selected);
        const c = E.colOf(selected);
        const nr = (r + (k === "ArrowUp" ? 8 : k === "ArrowDown" ? 1 : 0)) % 9;
        const nc = (c + (k === "ArrowLeft" ? 8 : k === "ArrowRight" ? 1 : 0)) % 9;
        return select(nr * 9 + nc);
    }
    if (k === "Backspace" || k === "Delete" || k === "0") {
        e.preventDefault();
        return erase();
    }
    const lower = k.toLowerCase();
    if (lower === "n") return $("#t-notes").click();
    if (lower === "u") return undo();
    if (lower === "h") return hint();
    if (k === " " || lower === "p") {
        e.preventDefault();
        return setPaused(!game.paused);
    }
    if (k === "Escape") return lockedDigit ? setLock(0) : select(-1);
});

// click outside the board clears the selection
document.addEventListener("pointerdown", (e) => {
    if (screen !== "play" || selected < 0) return;
    if (e.target.closest?.(".board, .play__side, dialog, .toast, .nav")) return;
    select(-1);
});

// -------------------------------------------
// Home
// -------------------------------------------
function renderLevelRows(list, onPick) {
    list.innerHTML = "";
    E.LEVEL_NAMES.forEach((lv, k) => {
        const s = stats[lv];
        const li = document.createElement("li");
        li.style.setProperty("--k", k);
        const meta = s.bestTime ? `${t("best")} ${fmtTime(s.bestTime)}` : "";
        li.innerHTML = `<button type="button" class="row" data-level="${lv}">
            <span class="row__idx">0${k + 1}</span>
            <span class="row__name">${levelName(lv)}</span>
            <span class="row__dots" aria-hidden="true">${Array.from({ length: 6 }, (_, j) => `<i${j <= k ? ' class="on"' : ""}></i>`).join("")}</span>
            <span class="row__meta">${meta}</span>
            <span class="row__arrow" aria-hidden="true">→</span>
        </button>`;
        li.firstElementChild.addEventListener("click", () => onPick(lv));
        list.appendChild(li);
    });
}

function renderHome() {
    const resume = $("#resume");
    resume.hidden = !(game && !game.won);
    if (game && !game.won) {
        const where = game.mode === "daily" ? `${t("daily-short")} · ` : "";
        $("#resume-meta").textContent = `${where}${levelName(game.level)} · ${fmtTime(game.time)}`;
    }
    const today = todayKey();
    $("#home-daily-meta").textContent = daily[today] ? `✓ ${t("solved")}` : levelName(dailyLevel(today));
    const won = E.LEVEL_NAMES.reduce((a, lv) => a + stats[lv].won, 0);
    $("#home-stats-meta").textContent = won ? t("wins-count", { n: won }) : "";
    $("#home-install-meta").textContent = isInstalled() ? `✓ ${t("installed")}` : "";
}
// "Add to home screen" makes no sense inside the app or once the web app is installed
if (isNative || isInstalled()) $('a.row[href="#/install"]').closest("li").hidden = true;
$("#resume").addEventListener("click", () => go("play"));
$("#home-rules").addEventListener("click", () => openRules());
$("#open-rules").addEventListener("click", () => openRules());

// -------------------------------------------
// Daily challenge
// -------------------------------------------
function renderDaily() {
    const today = parseKey(todayKey());
    const first = calMonth;
    const y = first.getFullYear();
    const m = first.getMonth();
    const days = new Date(y, m + 1, 0).getDate();
    const lang = currentLang();

    $("#cal-month").textContent = new Intl.DateTimeFormat(lang, { month: "long", year: "numeric" }).format(first);
    $("#cal-prev").disabled = first <= monthStart(parseKey(DAILY_START));
    $("#cal-next").disabled = first >= monthStart(today);

    // weekday header, Monday first
    const wk = new Intl.DateTimeFormat(lang, { weekday: "narrow" });
    $("#cal-week").innerHTML = [1, 2, 3, 4, 5, 6, 0]
        .map((d) => `<span>${wk.format(new Date(2024, 0, 7 + d))}</span>`)
        .join("");

    const grid = $("#cal-grid");
    grid.innerHTML = "";
    const offset = (first.getDay() + 6) % 7;
    for (let k = 0; k < offset; k++) grid.appendChild(document.createElement("span"));
    let solved = 0;
    for (let d = 1; d <= days; d++) {
        const date = new Date(y, m, d);
        const key = dateKey(date);
        const b = document.createElement("button");
        b.type = "button";
        b.className = "day";
        b.style.setProperty("--k", d);
        b.textContent = d;
        const done = !!daily[key];
        if (done) solved++;
        b.classList.toggle("done", done);
        b.classList.toggle("today", key === todayKey());
        b.classList.toggle("sel", key === calSelected);
        b.classList.toggle("going", !!(game && !game.won && game.mode === "daily" && game.date === key));
        b.disabled = date > today || key < DAILY_START;
        b.setAttribute("aria-label", fmtDate(key));
        b.dataset.key = key;
        b.addEventListener("click", () => selectDay(key));
        grid.appendChild(b);
    }
    $("#cal-count").textContent = `${solved}/${days}`;
    $("#cal-bar").style.transform = `scaleX(${solved / days})`;

    // selected day card
    if (!calSelected.startsWith(`${y}-${String(m + 1).padStart(2, "0")}`) || parseKey(calSelected) > today) {
        calSelected = first <= today && monthStart(today).getTime() === first.getTime() ? todayKey() : dateKey(first);
    }
    renderDayCard();

    // trophies: every month where each day was solved
    const tro = $("#trophies");
    tro.innerHTML = "";
    const months = new Set(Object.keys(daily).map((k) => k.slice(0, 7)));
    const earned = [...months].sort().reverse().filter((mk) => {
        const [yy, mm] = mk.split("-").map(Number);
        const n = new Date(yy, mm, 0).getDate();
        for (let d = 1; d <= n; d++) if (!daily[`${mk}-${String(d).padStart(2, "0")}`]) return false;
        return true;
    });
    if (!earned.length) {
        tro.innerHTML = `<li class="muted">${t("no-trophies")}</li>`;
    } else {
        for (const mk of earned) {
            const li = document.createElement("li");
            li.className = "trophy";
            li.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/></svg>
                <span>${new Intl.DateTimeFormat(lang, { month: "short", year: "numeric" }).format(parseKey(mk + "-01"))}</span>`;
            tro.appendChild(li);
        }
    }
}

// The selected day's card: date, level, status and the button. Shared by
// renderDaily and selectDay, so a day tap does not rebuild the grid (P2).
function renderDayCard() {
    const sel = calSelected;
    const lv = dailyLevel(sel);
    $("#day-date").textContent = fmtDate(sel, { weekday: "long", day: "numeric", month: "long" });
    $("#day-level").textContent = levelName(lv);
    const rec = daily[sel];
    const going = game && !game.won && game.mode === "daily" && game.date === sel;
    $("#day-status").textContent = rec
        ? `✓ ${t("solved")} · ${fmtTime(rec.time)} · ${fmtNum(rec.score)} ${t("points")}`
        : going
          ? `${t("in-progress")} · ${fmtTime(game.time)}`
          : t("not-played");
    const btn = $("#day-play");
    btn.textContent = rec ? t("play-again") : going ? t("continue") : t("play");
    animate($("#day-card"), "fade");
}

// A day tap: move the selection class and update the card. The grid is not rebuilt,
// so the .day pop-in does not replay on every tap (P2).
function selectDay(key) {
    calSelected = key;
    sfx.tap();
    document.querySelectorAll("#cal-grid .day.sel").forEach((b) => b.classList.remove("sel"));
    const b = document.querySelector(`#cal-grid .day[data-key="${key}"]`);
    if (b) b.classList.add("sel");
    renderDayCard();
}

$("#cal-prev").addEventListener("click", () => {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1);
    calSelected = "";
    renderDaily();
    animate($("#cal-grid"), "slide-r");
});
$("#cal-next").addEventListener("click", () => {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1);
    calSelected = "";
    renderDaily();
    animate($("#cal-grid"), "slide-l");
});
$("#day-play").addEventListener("click", () => {
    const key = calSelected;
    if (game && !game.won && game.mode === "daily" && game.date === key) return go("play");
    askNewGame(dailyLevel(key), { mode: "daily", date: key });
});

// -------------------------------------------
// Statistics
// -------------------------------------------
function renderStats() {
    const tabs = $("#stats-tabs");
    tabs.innerHTML = "";
    E.LEVEL_NAMES.forEach((lv) => {
        const b = document.createElement("button");
        b.type = "button";
        b.role = "tab";
        b.className = "tab";
        b.textContent = levelName(lv);
        b.setAttribute("aria-selected", String(lv === statsTab));
        b.addEventListener("click", () => {
            statsTab = lv;
            renderStats();
        });
        tabs.appendChild(b);
    });

    const s = stats[statsTab];
    const rate = s.started ? Math.round((s.won / s.started) * 100) : 0;
    const rows = [
        ["games-started", s.started],
        ["games-won", s.won],
        ["win-rate", rate, (n) => `${n}%`],
        ["perfect-wins", s.perfect],
        ["best-time", s.bestTime, (n) => (n ? fmtTime(n) : "—")],
        ["avg-time", s.won ? Math.round(s.totalTime / s.won) : 0, (n) => (n ? fmtTime(n) : "—")],
        ["best-score", s.bestScore],
        ["cur-streak", s.streak],
        ["best-streak", s.bestStreak],
    ];
    const list = $("#stats-list");
    list.innerHTML = "";
    rows.forEach(([key, val, fmt], k) => {
        const li = document.createElement("li");
        li.style.setProperty("--k", k);
        li.innerHTML = `<span>${t(key)}</span><b></b>`;
        list.appendChild(li);
        countUp(li.querySelector("b"), val, fmt || fmtNum, 700);
    });
    const bar = document.createElement("li");
    bar.className = "stat-bar";
    bar.innerHTML = `<i style="transform:scaleX(${rate / 100})"></i>`;
    list.insertBefore(bar, list.children[3]);
}

$("#stats-reset").addEventListener("click", () => {
    confirmBox(t("reset-confirm"), t("reset"), () => {
        for (const lv of E.LEVEL_NAMES) stats[lv] = emptyStats();
        save("stats", stats);
        history = [];
        save("history", history);
        renderStats();
    });
});

// -------------------------------------------
// Settings
// -------------------------------------------
const SETTING_KEYS = [
    ["autoCheck", "s-autocheck"],
    ["mistakeLimit", "s-limit"],
    ["highlightArea", "s-area"],
    ["highlightSame", "s-same"],
    ["highlightDup", "s-dup"],
    ["autoNotes", "s-autonotes"],
    ["timer", "s-timer"],
    ["sound", "s-sound"],
];

function renderSettings() {
    const list = $("#settings-list");
    list.innerHTML = "";
    for (const [k, label] of SETTING_KEYS) {
        const li = document.createElement("li");
        const id = `set-${k}`;
        li.innerHTML = `<label class="toggle" for="${id}">
            <span class="toggle__text"><span>${t(label)}</span><small>${t(label + "-d")}</small></span>
            <input type="checkbox" id="${id}" ${settings[k] ? "checked" : ""} />
            <span class="switch" aria-hidden="true"></span>
        </label>`;
        li.querySelector("input").addEventListener("change", (e) => {
            settings[k] = e.target.checked;
            save("settings", settings);
            if (game && !game.won && !game.relaxed && isRelaxed()) {
                game.relaxed = true;
                saveGame();
            }
            setSound(settings.sound);
            if (k === "sound" && settings.sound) sfx.place();
            if (game) renderAll();
        });
        list.appendChild(li);
    }
}
$("#open-settings").addEventListener("click", () => {
    renderSettings();
    stopClock();
    openPopup("#dlg-settings");
});

$("#data-export").addEventListener("click", () => {
    saveGame();
    const blob = new Blob([JSON.stringify(exportAll(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `sudoku-progress-${todayKey()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$("#data-import").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
        const ok = importAll(JSON.parse(await file.text()));
        if (!ok) throw new Error("bad file");
        toast(t("import-ok"));
        setTimeout(() => location.reload(), 900);
    } catch (err) {
        toast(t("import-bad"), "warn");
    }
});

// -------------------------------------------
// Rules (with a small animated demo board)
// -------------------------------------------
function openRules() {
    const demo = $("#rules-demo");
    if (!demo.children.length) {
        const row = [5, 3, 0, 6, 7, 8, 9, 1, 2];
        demo.innerHTML = row.map((v) => `<span class="${v ? "" : "gap"}">${v || "4"}</span>`).join("");
    }
    stopClock();
    openPopup("#dlg-rules");
}

// -------------------------------------------
// Add to home screen
// -------------------------------------------
let installPrompt = null;

function isInstalled() {
    return matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
}

function detectPlatform() {
    const ua = navigator.userAgent;
    // iPadOS reports itself as a Mac, but has touch
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
    if (/Android/.test(ua)) return "android";
    return "desktop";
}

function renderInstall() {
    const platform = detectPlatform();
    const wrap = $("#install-cards");
    // the visitor's own device goes first
    const mine = wrap.querySelector(`[data-platform="${platform}"]`);
    wrap.prepend(mine);
    $$(".install-card", wrap).forEach((c, k) => {
        c.classList.toggle("mine", c === mine);
        c.style.setProperty("--k", k);
    });
    const installed = isInstalled();
    $("#install-status").textContent = installed
        ? t("install-done")
        : installPrompt
          ? t("install-ready")
          : t(`install-how-${platform}`);
    $(".install-hero").classList.toggle("done", installed);
    $("#install-now").hidden = installed || !installPrompt;
}

// Chrome / Edge / Samsung Internet offer a one-tap install prompt
addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
    if (screen === "install") renderInstall();
});
addEventListener("appinstalled", () => {
    installPrompt = null;
    if (screen === "install") renderInstall();
    toast(t("install-done"));
});
$("#install-now").addEventListener("click", async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    installPrompt = null;
    renderInstall();
});

// -------------------------------------------
// Language changes re-render text built in JS
// -------------------------------------------
document.addEventListener("langchange", () => {
    show(screen);
    if ($("#dlg-settings").open) renderSettings();
});

// -------------------------------------------
// Boot
// -------------------------------------------
setSound(settings.sound);
buildBoard();
buildNumpad();
initLang().then(() => show(routeFromHash()));

// offline cache for the website only; the app already ships every file
if (!isNative && "serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
}
