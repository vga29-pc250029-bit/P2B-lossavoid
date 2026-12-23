const assert = require("node:assert/strict");
const { test } = require("node:test");
const { scheduleKitchenItems, STATION_CAPACITY, dishFinishSeconds, episodeKey } =
    require("../src/main/resources/static/kitchen-scheduler.js");
const { workloads, finishLowerBound, checkSchedule } = require("../tools/annual-simulation/compare-kds.cjs");
const nowMs = Date.UTC(2026, 11, 16, 3);
const dish = (code, itemId, options) => ({
    orderId: "A", table: "30", code, itemId, cookTime: 2, qty: 1, createdAtMs: nowMs, ...options
});
const organize = (items, options) => scheduleKitchenItems(items, {
    nowMs, priorityStrategy: "adaptive", stationCapacity: STATION_CAPACITY, ...options
});

test("fills the gap before a blocked second pass without disturbing the reservations", () => {
    const fixedReservations = [230, 253].map(startSeconds =>
        ({ resource: "OVEN_UPPER", startSeconds, trayUnits: 2 }));
    const plan = organize([dish("2406", "meat"), dish("1307", "soup")], { fixedReservations });
    assert.deepEqual(plan.items.map(row => row.ovenPassStartSeconds), [[25], [66, 276]]);
    assert.equal(plan.items[0].scheduleFinishSeconds, 205);
    assert.equal(plan.assumptions.adaptiveSelected.finish, 456);
    assert.ok(plan.assumptions.adaptiveSelected.dish < plan.assumptions.adaptiveReference.dish);
});

test("uses the other pasta lane on replan, respecting stock and release floors in both modes", () => {
    for (const orderingStrategy of ["arrival", "optimized"]) {
        const plan = organize([dish("2301", "pasta", { qty: 3, notBeforeSeconds: 30 })], {
            orderingStrategy, stationBusyUntilSeconds: { PASTA: [80, 0] },
            stationCapacity: { ...STATION_CAPACITY, PASTA: 2 },
            resourceNotBeforeSeconds: { PASTA: 20 }
        });
        const item = plan.items[0];
        assert.deepEqual(item.stationEvents.map(e => [e.lane, e.startSeconds]), [[2, 30], [1, 80], [2, 210]]);
        assert.deepEqual(dishFinishSeconds(item), [210, 260, 390]);
        assert.equal(plan.firstDishSecondsByOrder.A, 210);
        assert.equal(plan.lastDishSecondsByOrder.A, 390);
    }
});

test("four baskets and five IH burners allow a saute and four heated sauces together", () => {
    for (const orderingStrategy of ["arrival", "optimized"]) {
        const plan = organize([dish("2305", "hot", { qty: 5 }), dish("1403", "saute")], { orderingStrategy });
        const hot = plan.items.find(row => row.itemId === "hot");
        const saute = plan.items.find(row => row.itemId === "saute");
        assert.deepEqual(hot.stationEvents.map(e => e.startSeconds), [10, 10, 10, 10, 190]);
        assert.equal(saute.recipe.resource, "IH");
        assert.equal(saute.scheduleStartSeconds, 10);
        assert.equal(new Set([saute.stationEvents[0].lane, ...hot.stationEvents.slice(0, 4).map(e => e.ihLane)]).size, 5);
        checkSchedule(plan);
    }
});

test("one shared burner blocks heated sauces but not tarako or the microwave", () => {
    const stationCapacity = { ...STATION_CAPACITY, PASTA: 3, IH: 1 };
    const plan = organize([dish("2303", "sauce", { qty: 2 }), dish("2301", "tarako", { qty: 2 }),
        dish("1425", "beans"), dish("1403", "saute")], {
        stationCapacity, stationBusyUntilSeconds: { IH: [85] }
    });
    const row = id => plan.items.find(item => item.itemId === id);
    assert.deepEqual(row("tarako").stationEvents.map(e => e.startSeconds), [10, 10]);
    assert.ok(row("beans").scheduleStartSeconds < 85);
    assert.ok(row("sauce").scheduleStartSeconds >= 85);
    assert.ok(row("saute").scheduleStartSeconds >= 85);
    checkSchedule(plan, { stationCapacity, stationBusyUntilSeconds: { IH: [85] } });
});

test("two pasta plates wait for both baskets and burners, including a legacy quantity of two", () => {
    const constraints = {
        stationCapacity: { ...STATION_CAPACITY, PASTA: 2, IH: 2 },
        stationBusyUntilSeconds: { PASTA: [0, 32], IH: [0, 48] }
    };
    for (const items of [
        [dish("2305", "one"), dish("2305", "two")],
        [dish("2305", "both", { qty: 2 })],
        [dish("2305", "one"), dish("2303", "two"), dish("2101", "doria")]
    ]) {
        const plan = organize(items, constraints);
        const events = plan.items.filter(row => row.recipe.resource === "PASTA").flatMap(row => row.stationEvents);
        assert.deepEqual(events.map(e => e.startSeconds), [48, 48]);
        assert.deepEqual(events.map(e => e.finishSeconds), [228, 228]);
        assert.equal(new Set(events.map(e => e.lane)).size, 2);
        assert.equal(new Set(events.map(e => e.ihLane)).size, 2);
        checkSchedule(plan, constraints);
    }
});

test("tarako can join a heated pasta with one IH, without blocking unrelated tickets", () => {
    const constraints = {
        stationCapacity: { ...STATION_CAPACITY, PASTA: 3, IH: 1 },
        stationBusyUntilSeconds: { IH: [47] }
    };
    const plan = organize([dish("2301", "tarako"), dish("2305", "hot"),
        dish("2301", "other", { orderId: "B" })], constraints);
    const row = id => plan.items.find(item => item.itemId === id);
    assert.equal(row("other").scheduleStartSeconds, 10);
    assert.equal(row("tarako").scheduleStartSeconds, 47);
    assert.equal(row("hot").scheduleFinishSeconds, row("tarako").scheduleFinishSeconds);
    assert.equal(row("tarako").stationEvents[0].ihLane, undefined);
    checkSchedule(plan, constraints);
});

test("a single basket or burner never gets double booked for a pair", () => {
    for (const [PASTA, IH] of [[1, 5], [4, 1]]) {
        const constraints = { stationCapacity: { ...STATION_CAPACITY, PASTA, IH } };
        const plan = organize([dish("2303", "first"), dish("2305", "second")], constraints);
        assert.deepEqual(plan.items.map(row => row.scheduleFinishSeconds).sort((a, b) => a - b),
            PASTA === 1 ? [190, 370] : [190, 250]);
        checkSchedule(plan, constraints);
    }
});

test("a new pasta uses the fixed boil time even with a short master estimate", () => {
    const plan = organize([dish("2301", "short"), dish("custom", "long", { menuCategory: "pasta", cookTime: 2 })]);
    assert.deepEqual(plan.items.map(row => row.scheduleFinishSeconds), [190, 190]);
    checkSchedule(plan);
});

test("corn pizza can start with spicy chicken and doria on the other deck", () => {
    const items = ["2206", "2101", "1401"].map(code => dish(code, code));
    for (const order of [items, items.slice().reverse()]) {
        const plan = organize(order);
        assert.deepEqual(plan.items.map(row => row.scheduleStartSeconds), [20, 20, 20]);
        assert.equal(plan.firstDishSecondsByOrder.A, 200);
        assert.equal(plan.lastDishSecondsByOrder.A, 350);
        checkSchedule(plan);
    }
    const constraints = { fixedReservations: [{ resource: "OVEN_UPPER", startSeconds: 20, trayUnits: 2 }] };
    const busy = organize(items, constraints);
    assert.equal(busy.items.find(row => row.code === "2206").scheduleStartSeconds, 43);
    assert.deepEqual(busy.items.filter(row => row.code !== "2206").map(row => row.scheduleStartSeconds), [20, 20]);
    checkSchedule(busy, constraints);
});

test("a replan remembers the loaded dishes, but never borrows them from another ticket", () => {
    const pizza = dish("2206", "pizza");
    const chicken = dish("1401", "chicken");
    const doria = dish("2101", "doria");
    const constraints = {
        lockedOvenItems: [chicken, doria],
        episodeStarterFinishSeconds: { [episodeKey(pizza)]: 300 }
    };
    const replan = organize([pizza], constraints);
    assert.equal(replan.items[0].scheduleStartSeconds, 20);
    checkSchedule(replan, constraints);
    for (const items of [[chicken, pizza], [chicken, pizza, { ...doria, orderId: "B" }],
        [chicken, pizza, { ...doria, table: "40" }], [chicken, doria, { ...pizza, code: "2204" }]]) {
        const plan = organize(items);
        const finish = id => plan.items.find(row => row.itemId === id).scheduleFinishSeconds;
        assert.ok(finish("pizza") >= finish("chicken") + 30);
        checkSchedule(plan);
    }
});

test("three guests: the two pastas start on the hamburger's actual second pass", () => {
    const sample = [["2206", "2101", "1401"], ["2301", "2406", "2305"]];
    const items = sample.flatMap((codes, i) => codes.map(code =>
        dish(code, code, { orderId: String(i + 1), table: i ? "40" : "30", guestCount: 3 })));
    for (const constraints of [{}, { resourceNotBeforeSeconds: { OVEN_UPPER: 100 } }]) {
        const plan = organize(items, constraints);
        const steak = plan.items.find(row => row.code === "2406");
        const pasta = plan.items.filter(row => row.recipe.resource === "PASTA");
        const second = steak.ovenFeedEvents.find(event => event.pass === 2).startSeconds;
        if (!constraints.resourceNotBeforeSeconds) {
            assert.equal(second, 235);
            assert.equal(plan.items.find(row => row.code === "2206").scheduleStartSeconds, 48);
            assert.equal(plan.lastDishSecondsByOrder["1"], 350);
            assert.equal(plan.lastDishSecondsByOrder["2"], 415);
        } else assert.ok(second >= 310);
        assert.deepEqual(pasta.map(row => row.scheduleStartSeconds), [second, second]);
        assert.deepEqual(pasta.map(row => row.scheduleFinishSeconds), Array(2).fill(steak.scheduleFinishSeconds));
        checkSchedule(plan, constraints);
    }
});

test("hamburger timing does not bind other tickets, other guest counts or a lamb second pass", () => {
    for (const [guestCount, code, orderId] of [[2, "2406", "A"], [undefined, "2406", "A"],
        [3, "2406", "B"], [3, "2417", "A"]]) {
        const plan = organize([dish("2305", "both", { qty: 2, guestCount }),
            dish(code, "main", { orderId, guestCount })]);
        const pasta = plan.items.find(row => row.itemId === "both");
        assert.equal(pasta.hamburgerPassSeconds, undefined);
        assert.ok(pasta.scheduleStartSeconds <= 30);
        checkSchedule(plan);
    }
});

test("replanning protects a second pass while still using free equipment before it", () => {
    const pasta = dish("2305", "pair", { qty: 2, guestCount: 3 });
    const constraints = {
        stationCapacity: { ...STATION_CAPACITY, PASTA: 2, IH: 2 },
        episodeHamburgerPasses: { [episodeKey(pasta)]: [235] }
    };
    const plan = organize([pasta, dish("2301", "before", { orderId: "B", qty: 2 }),
        dish("2305", "later", { orderId: "C", notBeforeSeconds: 170 })], constraints);
    const row = id => plan.items.find(item => item.itemId === id);
    assert.equal(row("before").scheduleFinishSeconds, 190);
    assert.equal(row("pair").scheduleStartSeconds, 235);
    assert.equal(row("pair").scheduleFinishSeconds, 415);
    assert.equal(row("later").scheduleStartSeconds, 415);
    checkSchedule(plan, constraints);
});

test("busy baskets take precedence over a locked second pass without shortening the boil", () => {
    const pasta = dish("2301", "pair", { qty: 2, guestCount: 3 });
    const constraints = {
        stationCapacity: { ...STATION_CAPACITY, PASTA: 2 },
        stationBusyUntilSeconds: { PASTA: [0, 95] },
        episodeHamburgerPasses: { [episodeKey(pasta)]: [50] }
    };
    const plan = organize([pasta], constraints);
    assert.deepEqual(dishFinishSeconds(plan.items[0]), [275, 275]);
    checkSchedule(plan, constraints);
});

test("reducing equipment keeps existing reservations on removed lanes protected", () => {
    const plan = organize([dish("2305", "hot")], {
        stationCapacity: { ...STATION_CAPACITY, PASTA: 1, IH: 1 },
        stationBusyUntilSeconds: { PASTA: [0, 35], IH: [0, 0, 0, 65] }
    });
    assert.equal(plan.items[0].scheduleStartSeconds, 65);
});

test("counts every physical dish once, not every pass or the line's last plate five times", () => {
    const plan = organize([dish("2406", "hamburgers", { qty: 5 })]);
    const finishes = dishFinishSeconds(plan.items[0]);
    assert.deepEqual(finishes, [410, 433, 456, 479, 502]);
    assert.equal(plan.firstDishSecondsByOrder.A, 410);
    assert.equal(plan.lastDishSecondsByOrder.A, 502);
    assert.equal(plan.assumptions.adaptiveSelected.dish, 456);
});

test("a locked starter limits only the pizza in its own ticket", () => {
    const pizza = dish("2206", "p");
    const plan = organize([pizza, dish("2206", "other", { orderId: "B" })], {
        episodeStarterFinishSeconds: { [episodeKey(pizza)]: 321 }
    });
    assert.deepEqual(plan.items.map(i => [i.orderId, i.scheduleFinishSeconds]), [["B", 200], ["A", 351]]);
});

test("advances the starter that holds up another course without increasing the worst wait", () => {
    const older = { createdAtMs: nowMs - 20000 };
    const other = { orderId: "B", table: "40" };
    const plan = organize([dish("1401", 1, older), dish("1401", 2, older),
        dish("1402", 3, other), dish("2203", 4, other)]);
    assert.equal(plan.assumptions.adaptiveReference.finish, 418);
    assert.equal(plan.assumptions.adaptiveSelected.finish, 388);
    assert.deepEqual(plan.lastDishSecondsByOrder, { A: 408, B: 375 });
    assert.equal(plan.assumptions.adaptiveSelected.lateFirst, 1);
    checkSchedule(plan);
});

test("can move a shared oven slot together to finish all five tickets at the critical path", () => {
    const tickets = [
        ["2404", "2206", "2303", "2304"], ["2406", "2203", "1402"], ["2321", "2305", "1209", "3114"],
        ["2208", "2115"], ["2306", "2418", "1402"]
    ];
    const plan = organize(tickets.flatMap((codes, index) => codes.map(code => dish(code, index + "-" + code, {
        orderId: String(index + 1), table: String(index + 1), createdAtMs: nowMs - (4 - index) * 5000
    }))));
    checkSchedule(plan);
    assert.equal(plan.assumptions.adaptiveSelected.finish, 415);
    assert.equal(plan.assumptions.adaptiveSelected.finish, finishLowerBound(plan));
    assert.ok(plan.assumptions.adaptiveSelected.last <= plan.assumptions.adaptiveReference.last);
});

test("grouped portions keep individual feed times and the last starter still precedes the first pizza", () => {
    const plan = organize([
        dish("2101", "doria", { qty: 5, orderId: "B" }), dish("1401", "starter", { qty: 4 }),
        dish("2208", "pizza", { qty: 3 }), dish("2407", "main", { qty: 2 })
    ]);
    const times = id => dishFinishSeconds(plan.items.find(row => row.itemId === id));
    checkSchedule(plan);
    assert.equal(plan.items.flatMap(dishFinishSeconds).length, 14);
    assert.ok(Math.min(...times("pizza")) >= Math.max(...times("starter")) + 30);
    assert.ok(new Set(times("doria")).size >= 3);
});

test("the five-dish ticket reaches its critical path with no skipped preparation", () => {
    const plan = organize(["1202", "1307", "1401", "2101", "2406"].map(code => dish(code, code)));
    assert.equal(plan.lastDishSecondsByOrder.A, 415);
    assert.equal(plan.lastDishSecondsByOrder.A, finishLowerBound(plan));
    assert.equal(plan.firstDishSecondsByOrder.A, 130);
    assert.ok(plan.items.every(item => item.scheduleStartSeconds >= item.preparationLeadSeconds));
});

test("seeded peak batches respect every lane, course and wait guard", () => {
    for (const items of workloads(24)) {
        const plan = organize(items);
        const { adaptiveSelected: selected, adaptiveReference: reference } = plan.assumptions;
        assert.deepEqual(new Set(plan.items.map(i => i.itemId)), new Set(items.map(i => i.itemId)));
        assert.ok(selected.finish >= finishLowerBound(plan));
        for (const key of ["finish", "dish", "last", "lateFirst", "lateLast", "p95", "worst"]) {
            assert.ok(selected[key] <= reference[key] + 1e-9, key);
        }
        checkSchedule(plan);
    }
});
