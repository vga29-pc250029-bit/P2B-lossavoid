const assert = require("node:assert/strict");
const { test } = require("node:test");
const { scheduleKitchenItems, preparePlanBlock, episodeKey, STATION_CAPACITY } =
    require("../src/main/resources/static/kitchen-scheduler.js");
const { checkSchedule } = require("../tools/annual-simulation/compare-kds.cjs");

const nowMs = Date.UTC(2026, 11, 18, 3);
const dish = (code, extra) => ({
    orderId: "A", table: "30", code, itemId: code, cookTime: 2, qty: 1, createdAtMs: nowMs, ...extra
});
function organize(items, options = {}) {
    const plan = scheduleKitchenItems(items, { nowMs, priorityStrategy: "hybrid", ...options });
    checkSchedule(plan, options);
    return plan;
}

test("organize freezes previous blocks, excludes completed items and skips repeated clicks", () => {
    const earlier = dish("2101", { itemId: 1 });
    const added = dish("1205", { itemId: 2, orderId: "B" });
    const original = { ...earlier, itemId: "1", scheduledStartAtMs: nowMs + 60000 };
    const stored = [original, { itemId: 99, scheduledStartAtMs: nowMs + 120000 }];
    const block = preparePlanBlock([added, earlier], stored, nowMs);
    assert.deepEqual(block.locked, [original]);
    assert.deepEqual(block.schedulable, [added]);
    assert.equal(block.planBlock, 2);
    assert.equal(block.baseAtMs + 10000, original.scheduledStartAtMs);
    const next = { ...added, planBlock: 2, scheduledStartAtMs: nowMs + 70000 };
    assert.deepEqual(preparePlanBlock([earlier, added], [original, next], nowMs).schedulable, []);
    assert.equal(preparePlanBlock([added, dish("1404")], [original, next], nowMs).planBlock, 3);
    assert.equal(preparePlanBlock([added], [original], nowMs).planBlock, 1);
});

test("a new block keeps its internal order after the last initial feed, not the second pass", () => {
    const first = dish("2406", { itemId: 1, qty: 2 });
    const reserved = {
        ...first, planBlock: 1, scheduledStartAtMs: nowMs + 20000,
        ovenFeedEvents: [
            { pass: 1, scheduledAtMs: nowMs + 20000 },
            { pass: 1, scheduledAtMs: nowMs + 60000 },
            { pass: 2, scheduledAtMs: nowMs + 230000 }
        ]
    };
    const incoming = ["1205", "1404", "2101"].map(code => dish(code, { orderId: "B" }));
    const { baseAtMs, schedulable } = preparePlanBlock([first, ...incoming], [reserved], nowMs);
    const plan = organize(schedulable, { stationCapacity: STATION_CAPACITY, nowMs: baseAtMs });
    assert.deepEqual(plan.items.map(row => [row.code, (baseAtMs - nowMs) / 1000 + row.scheduleStartSeconds]),
        [["2101", 70], ["1205", 71], ["1404", 75]]);
    const station = { itemId: 1, stationEvents: [{ scheduledAtMs: nowMs + 90000 }] };
    assert.equal(preparePlanBlock([first, ...incoming], [station], nowMs).baseAtMs, nowMs + 80000);
    assert.equal(preparePlanBlock([first, ...incoming], [reserved], nowMs + 70000).baseAtMs, nowMs + 70000);
});

test("start doria, wakame salad and fried shrimp in that order without delaying the ovens", () => {
    const items = [dish("1205"), dish("2101"), dish("1404")];
    for (const ticket of [items, items.slice().reverse()]) {
        const plan = organize(ticket, { stationCapacity: STATION_CAPACITY });
        assert.deepEqual(plan.items.map(row => [row.code, row.scheduleStartSeconds, row.scheduleFinishSeconds]),
            [["2101", 20, 350], ["1205", 21, 141], ["1404", 25, 205]]);
        assert.equal(plan.firstDishSecondsByOrder.A, 141);
        assert.equal(plan.lastDishSecondsByOrder.A, 350);
        const unlimited = scheduleKitchenItems(ticket, { nowMs, priorityStrategy: "hybrid" });
        assert.deepEqual(unlimited.items.map(row => row.scheduleStartSeconds), [20, 21, 25]);
    }
});

test("wakame does not wait for another ticket, a busy lower deck or a conflict on the cold station", () => {
    const options = { stationCapacity: STATION_CAPACITY };
    const items = [dish("1205"), dish("2101"), dish("1404")];
    for (const different of [{ orderId: "B" }, { table: "40" }]) {
        const plan = organize([items[0], dish("2101", different)], options);
        assert.equal(plan.items.find(row => row.code === "1205").scheduleStartSeconds, 10);
    }
    const busy = organize(items, { ...options, resourceNotBeforeSeconds: { OVEN_LOWER: 125 } });
    assert.equal(busy.items[0].scheduleStartSeconds, 10);
    const next = dish("1202", { orderId: "B", notBeforeSeconds: 130 });
    const shared = organize([...items, next], options);
    assert.deepEqual(shared.items.filter(row => row.recipe.resource === "COLD_PREP")
        .map(row => row.scheduleStartSeconds), [10, 130]);
    const arrival = organize(items, { ...options, orderingStrategy: "arrival" });
    assert.deepEqual(arrival.items.map(row => row.code), ["1205", "2101", "1404"]);
});

test("a pizza shares the start of the lower starter and doria, including preparation", () => {
    for (const code of ["2203", "2204", "2206", "2208"]) {
        const items = [dish("1401"), dish("2101"), dish(code)];
        const plan = organize(items);
        assert.deepEqual(plan.items.map(row => row.scheduleStartSeconds), [20, 20, 20]);
        assert.equal(plan.firstDishSecondsByOrder.A, 200);
        assert.equal(plan.lastDishSecondsByOrder.A, 350);
    }
});

test("peak P42: advance both pizzas without taking the pasta slots from table 40", () => {
    const codes = [
        ["1452", "2115", "2208", "1305"],
        ["2301", "2208", "1405"],
        ["2115", "2303", "2305", "1403"],
        ["2301", "2310", "1407"],
        ["2206", "2328", "2301", "1307"]
    ];
    const items = codes.flatMap((ticket, i) => ticket.map((code, j) => ({
        code, itemId: 10 * i + j, guestCount: i % 2 === 0 ? 3 : 2, orderId: "P42-" + (i + 1), table: String((i + 1) * 10),
        createdAtMs: nowMs, qty: 1, cookTime: 2, pastaPair: code.startsWith("23") && i >= 2
    })));
    const reference = organize(items, { priorityStrategy: "adaptive" });
    const plan = organize(items);
    assert.equal(plan.assumptions.planPolicy, "hybrid-gaps");
    for (const row of plan.items) {
        const prior = reference.items.find(item => item.itemId === row.itemId);
        if (row.code === "2208") {
            assert.equal(prior.scheduleStartSeconds, 200);
            assert.equal(row.scheduleStartSeconds, 71);
        } else assert.equal(row.scheduleFinishSeconds, prior.scheduleFinishSeconds);
    }
    const pastas = plan.items.filter(row => row.table === "40" && row.recipe.resource === "PASTA");
    assert.deepEqual(pastas.map(row => row.scheduleFinishSeconds), [205, 205]);
});

test("a replan can use lane 1 opposite a fixed lane 2; grouped pizzas keep separate slots", () => {
    const pizza = dish("2204", { qty: 4 });
    const options = {
        lockedOvenItems: [dish("1401")],
        episodeStarterFinishSeconds: { [episodeKey(pizza)]: 300 },
        fixedReservations: [{ resource: "OVEN_UPPER", startSeconds: 20, trayUnits: 1, lane: "2" }]
    };
    const [row] = organize([pizza], options).items;
    assert.deepEqual(row.ovenPassStartSeconds, [20, 43, 43, 66]);
    assert.deepEqual(row.ovenPassLanes, ["1", "1", "2", "1"]);
    assert.equal(row.scheduleFinishSeconds, 246);
    assert.equal(new Set(row.ovenFeedEvents.map(event => event.unit)).size, 4);
});

test("a locked second pass, a release time and the oven's feed floor are all respected", () => {
    const items = [dish("1401"), dish("2208", { qty: 2, notBeforeSeconds: 60 })];
    const options = {
        resourceNotBeforeSeconds: { OVEN_UPPER: 70 },
        fixedReservations: [{ resource: "OVEN_UPPER", startSeconds: 75, trayUnits: 1, lane: "1" }]
    };
    const pizza = organize(items, options).items.find(row => row.code === "2208");
    assert.deepEqual(pizza.ovenPassStartSeconds, [75, 98]);
    assert.deepEqual(pizza.ovenPassLanes, ["2", "1"]);
    assert.equal(organize(items).items.find(row => row.code === "2208").scheduleStartSeconds, 60);
});

test("the second hamburger pass and its paired spaghetti remain synchronized", () => {
    const items = [dish("1401"), dish("2204", { qty: 5 }),
        ...["2406", "2301", "2305"].map(code => dish(code, { orderId: "B", table: "40", guestCount: 3 }))];
    const plan = organize(items);
    const burger = plan.items.find(row => row.code === "2406");
    const second = burger.ovenPassStartSeconds[1];
    assert.equal(second - burger.scheduleStartSeconds, 210);
    const pasta = plan.items.filter(row => row.recipe.resource === "PASTA");
    assert.deepEqual(pasta.map(row => row.scheduleStartSeconds), [second, second]);
    assert.deepEqual(pasta.map(row => row.scheduleFinishSeconds), [second + 180, second + 180]);
});

test("no cross-ticket or cross-table activation; arrival mode stays unchanged", () => {
    for (const different of [{ orderId: "B" }, { table: "40" }]) {
        const items = [dish("1401"), dish("2204", different)];
        assert.deepEqual(organize(items), organize(items, { priorityStrategy: "adaptive" }));
    }
    const items = [dish("1401"), dish("2204")];
    const arrival = priorityStrategy => scheduleKitchenItems(items, { nowMs, priorityStrategy, orderingStrategy: "arrival" });
    assert.deepEqual(arrival("hybrid"), arrival("legacy"));
});
