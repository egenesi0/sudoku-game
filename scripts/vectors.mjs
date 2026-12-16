// vectors.mjs
// -------------------------------------------
// Writes test vectors for ports of js/engine.js (the native iOS app,
// egenesi0/sudoku-ios). A port must reproduce every value exactly, so the
// daily puzzle stays the same for everyone on every platform.
//
//   node scripts/vectors.mjs > vectors.json
//
// Run it again after any change to js/engine.js or to the daily rules in
// js/game.js (DAILY_LEVELS), and copy the output to sudoku-ios.
// Grids are 81-character strings, "0" = empty.
// -------------------------------------------

import * as E from "../js/engine.js";

// Copied from js/game.js: level of each daily puzzle by weekday (0 = Sunday)
const DAILY_LEVELS = ["master", "easy", "medium", "hard", "medium", "hard", "expert"];

const str = (g) => g.join("");
const range = (n) => [...Array(n).keys()];

function dayKeys(from, n) {
    const [y, m, d] = from.split("-").map(Number);
    return range(n).map((k) => {
        const dt = new Date(Date.UTC(y, m - 1, d + k));
        return dt.toISOString().slice(0, 10);
    });
}
const weekday = (key) => new Date(`${key}T00:00:00Z`).getUTCDay();

// hashSeed: ASCII, long, empty and non-ASCII strings (charCodeAt = UTF-16 units)
const hashStrings = ["", "a", "daily:2025-01-01", "daily:2026-12-16", "sudoku", "x".repeat(100), "càffè", "数独", "😀 emoji"];
const hashSeed = hashStrings.map((s) => ({ s, h: E.hashSeed(s) }));

// mulberry32: raw outputs as integers (value * 2^32 is exact)
const mulberry32 = [0, 1, 42, 0xdeadbeef, 4294967295].map((seed) => {
    const rng = E.mulberry32(seed);
    return { seed, out: range(64).map(() => rng() * 4294967296) };
});

// Generator: every level with fixed seeds
const generate = [];
for (const level of E.LEVEL_NAMES)
    for (const seed of [...range(25), 123456789, 4294967295]) {
        const p = E.generate(level, seed);
        generate.push({ level, seed, puzzle: str(p.puzzle), solution: str(p.solution), tech: p.tech, givens: p.givens });
    }

// Daily puzzles: 400 days from 2026-12-01, seed and level as game.js picks them
const daily = dayKeys("2026-12-01", 400).map((date) => {
    const level = DAILY_LEVELS[weekday(date)];
    const seed = E.hashSeed(`daily:${date}`);
    const p = E.generate(level, seed);
    return { date, level, seed, puzzle: str(p.puzzle), solution: str(p.solution) };
});

// Solver, grader, pencil marks, hints on puzzles from the generator, part-filled too
const analyze = [];
for (const g of generate.filter((_, i) => i % 3 === 0)) {
    const puzzle = [...g.puzzle].map(Number);
    const solution = [...g.solution].map(Number);
    // also a half-solved board: fill every other empty cell from the solution
    let n = 0;
    const half = puzzle.map((v, i) => (v ? v : n++ % 2 ? solution[i] : 0));
    for (const grid of [puzzle, half]) {
        const empties = range(81).filter((i) => !grid[i]);
        const prefers = [-1, empties[0], empties[(empties.length / 2) | 0], empties[empties.length - 1]];
        const steps = prefers.map((prefer) => {
            const step = E.nextStep(grid, prefer);
            if (!step) return { prefer, step: null };
            const { marks, ...rest } = step;
            return { prefer, step: { ...rest, marks }, explain: E.explainStep(grid, step) };
        });
        analyze.push({
            grid: str(grid),
            count: E.countSolutions(grid, 2),
            solve: str(E.solve(grid) || []),
            grade: [1, 2, 3, 4, 5].map((t) => E.grade(grid, t)),
            marks: E.pencilMarks(grid),
            steps,
        });
    }
}

// countSolutions edge cases: empty grid, a contradiction, many solutions
const empty = new Array(81).fill(0);
const clash = empty.slice();
clash[0] = 5;
clash[1] = 5;
const loose = [...generate[0].solution].map(Number).map((v, i) => (i < 30 ? 0 : v));
const counts = [empty, clash, loose].map((g) => ({ grid: str(g), limit2: E.countSolutions(g, 2), limit10: E.countSolutions(g, 10) }));

process.stdout.write(
    JSON.stringify({ engine: "sudoku-game js/engine.js", version: 1, levels: E.LEVELS, dailyLevels: DAILY_LEVELS, hashSeed, mulberry32, generate, daily, analyze, counts }) + "\n",
);
