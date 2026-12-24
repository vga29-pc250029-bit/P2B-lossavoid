"use strict";

// node tools/annual-simulation/compare-kds.cjs 3000
// 前回の4,000件を除いて比較: node tools/annual-simulation/compare-kds.cjs 20000 4000
// 同じ注文・設備でKDSの従来の選択と新しい選択を比較する。各回は独立し、配膳時間は含まない。
const assert = require("node:assert/strict");
const { generateDay, FEEDS, CAPACITY } = require("./engine.cjs");
const { menus, popularity } = require("./menu-snapshot.json");
const { scheduleKitchenItems, dishFinishSeconds, episodeKey } = require("../../src/main/resources/static/kitchen-scheduler.js");
const catalog = new Map(menus.map(menu => [menu.code, menu]));
const nowMs = Date.UTC(2026, 11, 16, 3);
const starters = new Set(["1401", "1402", "1452", "1405", "1410"]);
const pizzas = new Set(["2203", "2204", "2206", "2208"]);

// 同時に整理する3～5伝票と、10～30伝票の集中注文。料理の種類・組み合わせは既存の年次モデルを使用。
function* workloads(count) {
    let index = 0;
    for (let day = 0; index < count; day++) {
        const { orders } = generateDay(day, menus, popularity);
        let offset = 0;
        while (index < count) {
            const size = index % 2 ? 10 + index % 21 : 3 + index % 3;
            if (offset + size > orders.length) break;
            const batch = orders.slice(offset, offset + size);
            const items = batch.flatMap((order, i) => order.items
                .filter(dish => dish.resource !== "FLOOR_PREP")
                .map((dish, itemIndex) => ({
                    ...catalog.get(dish.code), orderId: order.id, table: order.table, itemId: dish.id,
                    itemIndex, qty: 1, createdAtMs: nowMs - (index % 4 < 2 ? 0 : (size - 1 - i) * 5000)
                })));
            offset += size;
            index++;
            yield items;
        }
    }
}

// 空の設備から開始するケース専用。個別の最短工程と、残りの投入本数が必要とする時間の下限。
// 競合を一部無視した楽観値なので、実行可能な案が一致した場合だけ最終完成時刻の最短を確認できる。
function finishLowerBound(plan) {
    const loads = new Map(), starterTimes = new Map();
    const add = (resource, release, tail, units) => {
        if (!loads.has(resource)) loads.set(resource, []);
        loads.get(resource).push({ release, tail, units });
    };
    for (const item of plan.items) {
        if (starters.has(item.code)) {
            starterTimes.set(item.orderId, Math.max(starterTimes.get(item.orderId) || 0,
                item.waveLaunchSeconds + item.recipe.durationSeconds));
        }
    }
    for (const item of plan.items) {
        const r = item.recipe;
        const course = !item.parallelPizza && pizzas.has(item.code) && starterTimes.has(item.orderId)
            ? starterTimes.get(item.orderId) + plan.assumptions.starterBeforePizzaGapSeconds : 0;
        const release = Math.max(item.waveLaunchSeconds, course - r.durationSeconds);
        if (r.needsSauceIH) add("IH", release, r.sauceSeconds, item.qty);
        for (let pass = 0; pass < r.passes; pass++) {
            const offset = r.passOffsets?.[pass] || 0;
            add(r.resource, release + offset, r.durationSeconds - offset,
                (r.passTrayUnits?.[pass] || r.trayUnits) * item.qty);
        }
    }
    let bound = 0;
    for (const [resource, jobs] of loads) {
        const capacity = plan.assumptions.stationCapacity?.[resource] ?? CAPACITY[resource];
        // 2周の間隔210秒は23秒の整数倍にならない。この両端を含む列は
        // 隙間なく詰めても、少なくとも210 % 23秒だけ通常の投入間隔列より長い。
        if (resource === "OVEN_UPPER" && jobs.some(job => job.tail === 390)) {
            const slots = Math.ceil(jobs.reduce((sum, job) => sum + job.units, 0) / 2);
            const pitch = FEEDS[resource];
            bound = Math.max(bound, Math.min(...jobs.map(job => job.release)) +
                (slots - 1) * pitch + 210 % pitch + 180);
        }
        jobs.sort((a, b) => b.release - a.release);
        for (const tail of new Set(jobs.map(job => job.tail))) {
            let units = 0, work = 0;
            for (const job of jobs) {
                if (job.tail < tail) continue;
                units += job.units;
                work += job.units * job.tail;
                const time = FEEDS[resource] ? (Math.ceil(units / 2) - 1) * FEEDS[resource] + tail :
                    Math.max(work / capacity, Math.ceil(units / capacity) * tail);
                bound = Math.max(bound, job.release + time);
            }
        }
    }
    return bound;
}

// 予定表を皿単位で再検査。明細の表示順ではなく、各作業枠の時系列で衝突を調べる。
function checkSchedule(plan, constraints = {}) {
    const busy = new Map(), ovens = new Map(), starterTimes = new Map();
    const capacity = constraints.stationCapacity || plan.assumptions.stationCapacity || CAPACITY;
    const ms = seconds => Math.round(seconds * 1000);
    function reserve(resource, seconds, units) {
        if (!ovens.has(resource)) ovens.set(resource, new Map());
        const slots = ovens.get(resource), time = ms(seconds);
        slots.set(time, (slots.get(time) || 0) + units);
        assert.ok(slots.get(time) <= 2, resource + " capacity at " + time);
    }
    for (const slot of constraints.fixedReservations || []) {
        reserve(slot.resource, slot.startSeconds, slot.trayUnits);
    }
    for (const row of plan.items) {
        const { resource, durationSeconds, passes } = row.recipe;
        const floor = Math.max(row.waveLaunchSeconds, row.preparationLeadSeconds, row.notBeforeSeconds || 0,
            constraints.resourceNotBeforeSeconds?.[resource] || 0);
        const starts = [];
        if (FEEDS[resource]) {
            assert.equal(row.ovenFeedEvents.length, row.qty * passes);
            const units = Array.from({ length: row.qty }, () => []);
            for (const event of row.ovenFeedEvents) {
                assert.equal(event.trayUnits, row.recipe.passTrayUnits?.[event.pass - 1] || row.recipe.trayUnits);
                reserve(resource, event.startSeconds, event.trayUnits);
                const unit = units[event.unit - 1];
                assert.equal(event.pass, unit.length + 1);
                unit.push(event.startSeconds);
            }
            for (const unit of units) {
                assert.equal(unit.length, passes);
                if (passes === 2) assert.equal(ms(unit[1]) - ms(unit[0]), 210000);
                starts.push(unit[0]);
            }
        } else {
            assert.equal(row.stationEvents.length, row.qty);
            for (const event of row.stationEvents) {
                const lanes = [[resource, event.lane, durationSeconds]];
                if (row.recipe.needsSauceIH) lanes.push(["IH", event.ihLane, row.recipe.sauceSeconds]);
                else assert.equal(event.ihLane, undefined);
                for (const [name, lane, seconds] of lanes) {
                    const key = name + ":" + lane;
                    assert.ok(lane >= 1 && lane <= capacity[name]);
                    assert.ok(ms(event.startSeconds) >= ms(constraints.stationBusyUntilSeconds?.[name]?.[lane - 1] || 0));
                    if (!busy.has(key)) busy.set(key, []);
                    busy.get(key).push({ startSeconds: event.startSeconds, finishSeconds: event.startSeconds + seconds });
                }
                assert.equal(ms(event.finishSeconds - event.startSeconds), ms(durationSeconds));
                starts.push(event.startSeconds);
            }
        }
        assert.equal(ms(row.scheduleStartSeconds), ms(Math.min(...starts)));
        assert.ok(ms(row.scheduleStartSeconds) >= ms(floor), "early start " + row.itemId);
        assert.equal(ms(row.scheduleFinishSeconds), ms(Math.max(...starts) + durationSeconds));
        if (starters.has(row.code)) {
            const key = episodeKey(row);
            starterTimes.set(key, Math.max(starterTimes.get(key) || 0, row.scheduleFinishSeconds));
        }
    }
    for (const row of plan.items) {
        if (row.parallelPizza || !pizzas.has(row.code)) continue;
        const key = episodeKey(row);
        const lastStarter = Math.max(starterTimes.get(key) || 0, constraints.episodeStarterFinishSeconds?.[key] || 0);
        if (lastStarter > 0) {
            assert.ok(ms(row.scheduleStartSeconds + row.recipe.durationSeconds) >=
                ms(lastStarter + plan.assumptions.starterBeforePizzaGapSeconds), "pizza before starter " + row.itemId);
        }
    }
    for (const [key, events] of busy) {
        events.sort((a, b) => a.startSeconds - b.startSeconds);
        for (let i = 1; i < events.length; i++) {
            assert.ok(ms(events[i].startSeconds) >= ms(events[i - 1].finishSeconds), key + " overlap");
        }
    }
    for (const [resource, slots] of ovens) {
        const times = [...slots.keys()].sort((a, b) => a - b);
        for (let i = 1; i < times.length; i++) {
            assert.ok(times[i] - times[i - 1] >= ms(FEEDS[resource]), resource + " pitch");
        }
    }
}

function compare(count, skip = 0) {
    const totals = () => ({ batches: 0, tickets: 0, dishes: 0, finish: 0, dish: 0, first: 0, last: 0,
        lateFirst: 0, lateLast: 0 });
    const report = { skip, batches: 0, tickets: 0, dishes: 0, faster: 0, fasterDishMean: 0,
        reachedBound: 0, maxGainSeconds: 0, maxBoundGapSeconds: 0, meanBoundGapSeconds: 0,
        before: totals(), after: totals(), regular: totals(), peak: totals() };
    const times = [];
    let index = 0;
    for (const items of workloads(count + skip)) {
        if (index++ < skip) continue;
        const start = performance.now();
        const plan = scheduleKitchenItems(items, { nowMs, priorityStrategy: "adaptive", stationCapacity: CAPACITY });
        times.push(performance.now() - start);
        const { adaptiveReference: before, adaptiveSelected: after } = plan.assumptions;
        const tickets = Object.keys(plan.lastDishSecondsByOrder).length;
        const bound = finishLowerBound(plan);
        assert.equal(plan.items.length, items.length);
        assert.equal(plan.items.flatMap(dishFinishSeconds).length, items.length);
        checkSchedule(plan);
        assert.ok(after.finish >= bound - 1e-9);
        for (const key of ["finish", "dish", "last", "lateFirst", "lateLast", "p95", "worst"]) {
            assert.ok(after[key] <= before[key] + 1e-9, `${key} regressed in batch ${index}`);
        }
        report.batches++;
        report.tickets += tickets;
        report.dishes += items.length;
        if (after.finish < before.finish) report.faster++;
        if (after.dish < before.dish - 1e-9) report.fasterDishMean++;
        if (Math.abs(after.finish - bound) < 1e-9) report.reachedBound++;
        report.maxGainSeconds = Math.max(report.maxGainSeconds, before.finish - after.finish);
        report.maxBoundGapSeconds = Math.max(report.maxBoundGapSeconds, after.finish - bound);
        report.meanBoundGapSeconds += after.finish - bound;
        const group = tickets < 10 ? report.regular : report.peak;
        for (const [target, metrics] of [[report.before, before], [report.after, after], [group, after]]) {
            target.batches++;
            target.tickets += tickets;
            target.dishes += items.length;
            target.finish += metrics.finish;
            target.dish += metrics.dish * items.length;
            target.first += metrics.first * tickets;
            target.last += metrics.last * tickets;
            target.lateFirst += metrics.lateFirst;
            target.lateLast += metrics.lateLast;
        }
    }
    for (const stats of [report.before, report.after, report.regular, report.peak]) {
        if (!stats.batches) continue;
        stats.finish /= stats.batches;
        stats.dish /= stats.dishes;
        stats.first /= stats.tickets;
        stats.last /= stats.tickets;
        stats.lateFirstPct = stats.lateFirst * 100 / stats.tickets;
        stats.lateLastPct = stats.lateLast * 100 / stats.tickets;
    }
    times.sort((a, b) => a - b);
    report.meanBoundGapSeconds /= report.batches;
    report.p95CalculationMs = times[Math.ceil(times.length * 0.95) - 1];
    return report;
}

if (require.main === module) {
    const count = Number(process.argv[2] || 3000);
    const skip = Number(process.argv[3] || 0);
    assert.ok(Number.isSafeInteger(count) && count > 0);
    assert.ok(Number.isSafeInteger(skip) && skip >= 0);
    console.log(JSON.stringify(compare(count, skip), null, 2));
}

module.exports = { compare, workloads, finishLowerBound, checkSchedule };
