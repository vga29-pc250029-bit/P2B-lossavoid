"use strict";

// node tools/annual-simulation/stress-kds.cjs 5000
// 設備の競合を意図的に起こす負荷試験。来客数の分布や実提供時間の推計には使わない。
const assert = require("node:assert/strict");
const { scheduleKitchenItems, resolveRecipe, episodeKey, dishFinishSeconds, STATION_CAPACITY } =
    require("../../src/main/resources/static/kitchen-scheduler.js");
const { menus } = require("./menu-snapshot.json");
const { checkSchedule } = require("./compare-kds.cjs");
const catalog = new Map(menus.map(item => [item.code, item]));
const kitchen = menus.filter(item => !["OTHER", "FLOOR_PREP"].includes(resolveRecipe(item).resource));
const nowMs = Date.UTC(2026, 11, 16, 3);
const modes = ["grouped", "oven", "replan", "oldTickets", "surge"];

function scenario(index) {
    // ケース番号だけで同じ注文・予約を再現できるようにする。
    let state = (20261216 + Math.imul(index, 2654435761)) >>> 0;
    const rand = max => {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return Math.floor(state / 4294967296 * max);
    };
    const mode = index % 100 === 99 ? "surge" : modes[index % 4];
    const items = [], constraints = {};
    const oven = ["2406", "2407", "2417", "2403", "1402", "2204", "1401", "2101", "1307", "3114"];
    const tickets = mode === "surge" ? 32 : 2 + rand(7);
    for (let i = 0; i < tickets; i++) {
        const age = mode === "oldTickets" ? rand(1200) : rand(100);
        const size = mode === "surge" ? 4 : 2 + rand(3);
        for (let j = 0; j < size; j++) {
            const code = mode === "replan" && i === 0 ? ["2206", "2301", "2406", "1401"][j] :
                mode === "oven" ? oven[rand(oven.length)] : kitchen[rand(kitchen.length)].code;
            items.push({ ...catalog.get(code), itemId: items.length + 1, orderId: "o" + i, table: String(i % 5 + 1),
                createdAtMs: nowMs - age * 1000, qty: mode === "surge" ? 1 : 1 + rand(mode === "grouped" ? 5 : 3),
                notBeforeSeconds: rand(5) === 0 ? rand(151) : 0 });
        }
    }
    if (mode === "replan") {
        // 既に調理を開始した品の2周目、同一明細の後続皿、使用中の麺・盛付枠を引き継ぐ。
        const time = 50 + rand(100000) / 1000;
        constraints.fixedReservations = [
            { resource: "OVEN_UPPER", startSeconds: time, trayUnits: 1 },
            { resource: "OVEN_UPPER", startSeconds: time + 23, trayUnits: 1 },
            { resource: "OVEN_LOWER", startSeconds: 35.25, trayUnits: 2 }
        ];
        constraints.stationBusyUntilSeconds = { PASTA: [48.75, 0], COLD_PREP: [95.5] };
        constraints.resourceNotBeforeSeconds = { OVEN_LOWER: 35.25, OVEN_UPPER: 8.75 };
        constraints.episodeStarterFinishSeconds = { [episodeKey(items[0])]: 322.25 };
    }
    return { mode, items, constraints };
}

function stress(count, offset = 0) {
    const groups = Object.fromEntries(modes.map(mode => [mode,
        { cases: 0, dishes: 0, faster: 0, slower: 0, failed: 0 }]));
    const failures = [], codes = new Set();
    for (let i = offset; i < offset + count; i++) {
        const { mode, items, constraints } = scenario(i);
        const group = groups[mode];
        const total = items.reduce((sum, item) => sum + item.qty, 0);
        group.cases++;
        group.dishes += total;
        items.forEach(item => codes.add(item.code));
        try {
            const plan = scheduleKitchenItems(items, { nowMs, priorityStrategy: "adaptive",
                stationCapacity: STATION_CAPACITY, ...constraints });
            const { adaptiveReference: old, adaptiveSelected: next } = plan.assumptions;
            if (next.finish < old.finish) group.faster++;
            if (next.finish > old.finish) group.slower++;
            for (const key of ["finish", "dish", "last", "lateFirst", "lateLast", "p95", "worst"]) {
                assert.ok(next[key] <= old[key] + 1e-9, "regression " + key);
            }
            assert.equal(plan.items.length, items.length);
            assert.equal(new Set(plan.items.map(row => row.itemId)).size, items.length);
            for (const row of plan.items) {
                const source = items[row.itemId - 1];
                assert.equal(row.qty, source.qty);
                assert.equal(row.code, source.code);
                assert.equal(row.orderId, source.orderId);
            }
            checkSchedule(plan, constraints);
            const finishes = plan.items.flatMap(dishFinishSeconds);
            assert.equal(finishes.length, total);
            assert.equal(next.finish, Math.max(...finishes));
        } catch (error) {
            group.failed++;
            if (failures.length < 5) failures.push({ index: i, mode, message: error.message });
        }
    }
    return { count, offset, menuCount: codes.size, groups, failures };
}

if (require.main === module) {
    const count = Number(process.argv[2] || 5000), offset = Number(process.argv[3] || 0);
    assert.ok(Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(offset) && offset >= 0);
    const result = stress(count, offset);
    console.log(JSON.stringify(result, null, 2));
    if (result.failures.length) process.exitCode = 1;
}

module.exports = { scenario, stress };
