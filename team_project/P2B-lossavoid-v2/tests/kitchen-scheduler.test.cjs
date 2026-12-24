// 調理順計算の回帰テスト。投入間隔、左右の投入枠、複数周回、同卓の完成差と、大量注文時の計算時間を検証する。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { performance } = require('node:perf_hooks');
const {
    resolveRecipe, scheduleKitchenItems, episodeKey, workPriority, cookingStage, cookingWave, STATION_CAPACITY,
    officialCookMethod, assignWorkGroups
} = require('../src/main/resources/static/kitchen-scheduler.js');

const NOW = Date.parse('2026-10-23T03:00:00Z');

function item(overrides = {}) {
    return {
        orderId: '1',
        itemId: String(overrides.itemId ?? Math.random()),
        itemIndex: 0,
        table: '01',
        createdAtMs: NOW - 5 * 60000,
        qty: 1,
        code: '1305',
        name: '田舎風ミネストローネ',
        cookTime: 3,
        menuCategory: 'appetizer',
        station: 'kitchen',
        ...overrides
    };
}

test('uses the real 330-second lower conveyor time instead of rounded six minutes', () => {
    const recipe = resolveRecipe(item({ code: '1401', name: '辛味チキン', cookTime: 6 }));
    assert.equal(recipe.resource, 'OVEN_LOWER');
    assert.equal(recipe.durationSeconds, 330);
    assert.equal(recipe.resourceLabel, '下段オーブン 5:30');
});

test('shows compact chicken workflows without changing oven durations', () => {
    const systemChicken = resolveRecipe(item({ code: 'SYS_CHICKEN', name: '焼成チキン', cookTime: 9 }));
    assert.equal(systemChicken.durationSeconds, 540);
    assert.deepEqual(systemChicken.passOffsets, [0, 360]);
    assert.equal(systemChicken.steps.length, 4);
    assert.deepEqual(systemChicken.steps.map(step => step.durationSeconds || 0), [0, 360, 180, 0]);

    for (const [code, name] of [['2402', '若鶏のディアボラ風'], ['2404', '柔らかチキンのチーズ焼き']]) {
        const recipe = resolveRecipe(item({ code, name, cookTime: 3 }));
        assert.equal(recipe.durationSeconds, 180);
        assert.match(recipe.steps[0].instruction, /検証用チキン/);
        assert.doesNotMatch(recipe.steps[0].instruction, /焼き置き/);
        assert.equal(recipe.steps.length, 3);
        assert.equal(recipe.steps[1].id, 'oven-cycle');
        assert.equal(recipe.steps[1].durationSeconds, 180);
    }
});

test('waits 10 to 20 seconds for dish preparation before the first cook-in', () => {
    const result = scheduleKitchenItems([
        item({ itemId: 'salad', code: '1205', station: 'heat' }),
        item({ itemId: 'oven', orderId: '2', code: '1401' }),
        item({ itemId: 'doria', orderId: '3', code: '2101', menuCategory: 'doria' }),
        item({ itemId: 'system', orderId: '4', table: 'System', code: 'SYS_CHICKEN', cookTime: 9 })
    ], { nowMs: NOW, orderingStrategy: 'arrival' });
    const byId = new Map(result.items.map(value => [value.itemId, value]));
    assert.equal(byId.get('salad').preparationLeadSeconds, 10);
    assert.equal(byId.get('oven').preparationLeadSeconds, 15);
    assert.equal(byId.get('doria').preparationLeadSeconds, 20);
    assert.equal(byId.get('system').preparationLeadSeconds, 20);
    assert.equal(byId.get('system').recipe.durationSeconds, 540);
    assert.equal(byId.get('system').recipe.resource, 'OVEN_CHAIN');
    assert.equal(byId.get('system').recipe.resourceLabel, '下段オーブン 6:00 → 上段オーブン 3:00（計9:00）');
    assert.deepEqual(byId.get('system').ovenFeedEvents.map(event => event.resource), ['OVEN_LOWER', 'OVEN_UPPER']);
    assert.equal(byId.get('system').ovenFeedEvents[1].startSeconds -
        byId.get('system').ovenFeedEvents[0].startSeconds, 360);
    assert.equal(byId.get('system').scheduleFinishSeconds -
        byId.get('system').ovenFeedEvents[1].startSeconds, 180);
    assert.ok(result.items.every(value => value.scheduleStartSeconds >= value.preparationLeadSeconds));
});

test('cooks chicken plates directly for three minutes without baked stock', () => {
    const result = scheduleKitchenItems([
        item({
            itemId: 'direct-chicken', code: '2402', name: '若鶏のディアボラ風', cookTime: 3
        })
    ], { nowMs: NOW });
    const chicken = result.items[0];

    assert.equal(chicken.recipe.durationSeconds, 180);
    assert.equal(chicken.scheduleFinishSeconds - chicken.scheduleStartSeconds, 180);
    assert.equal(chicken.officialCookMethod.sequence, 3);
});

test('keeps system chicken on a continuous lower-six then upper-three minute chain under load', () => {
    const upperBacklog = Array.from({ length: 12 }, (_, index) => item({
        itemId: `upper-${index}`, orderId: `upper-${index}`, code: '1305'
    }));
    const lowerBacklog = Array.from({ length: 8 }, (_, index) => item({
        itemId: `lower-${index}`, orderId: `lower-${index}`, code: '1401',
        name: '辛味チキン', cookTime: 6
    }));
    const result = scheduleKitchenItems([
        ...upperBacklog,
        ...lowerBacklog,
        item({
            itemId: 'system-chain', orderId: 'system-chain', table: 'System',
            code: 'SYS_CHICKEN', name: '焼成チキン', cookTime: 9, qty: 2
        })
    ], { nowMs: NOW, orderingStrategy: 'arrival' });
    const chicken = result.items.find(value => value.itemId === 'system-chain');
    const lowerEvents = chicken.ovenFeedEvents.filter(event => event.resource === 'OVEN_LOWER');
    const upperEvents = chicken.ovenFeedEvents.filter(event => event.resource === 'OVEN_UPPER');

    assert.equal(lowerEvents.length, 2);
    assert.equal(upperEvents.length, 2);
    assert.deepEqual(lowerEvents.map(event => event.lane), ['1', '2']);
    assert.deepEqual(upperEvents.map(event => event.lane), ['1', '2']);
    assert.deepEqual(upperEvents.map((event, index) => event.startSeconds - lowerEvents[index].startSeconds),
        [360, 360]);
    assert.equal(chicken.scheduleFinishSeconds - Math.max(...upperEvents.map(event => event.startSeconds)), 180);
});

test('arrival-order comparison keeps ticket entry order while respecting oven feed capacity', () => {
    const input = [
        item({ orderId: '1', itemId: 'salad', itemIndex: 0, code: '1205', name: 'わかめのサラダ', station: 'heat' }),
        item({ orderId: '1', itemId: 'doria', itemIndex: 1, code: '2101', name: 'ミラノ風ドリア', cookTime: 6 }),
        item({ orderId: '2', itemId: 'second-salad', itemIndex: 0, code: '1205', name: 'わかめのサラダ', station: 'heat',
            createdAtMs: NOW - 4 * 60000 }),
        item({ orderId: '2', itemId: 'second-doria', itemIndex: 1, code: '2101', name: 'ミラノ風ドリア', cookTime: 6,
            createdAtMs: NOW - 4 * 60000 })
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW, orderingStrategy: 'arrival' });
    assert.equal(result.assumptions.planPolicy, 'arrival');
    assert.deepEqual(result.items.map(value => value.itemId), ['salad', 'doria', 'second-salad', 'second-doria']);
    assert.equal(result.items.find(value => value.itemId === 'doria').scheduleStartSeconds, 20);
    assert.equal(result.items.find(value => value.itemId === 'second-doria').scheduleStartSeconds, 20);
    assert.equal(result.exact, true);
});

test('loads two upper-oven pans side by side and advances the next pair after 23 seconds', () => {
    const input = [0, 1, 2].map(index => item({ itemId: String(index), orderId: String(index) }));
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    assert.deepEqual(result.items.map(value => value.scheduleStartSeconds), [15, 15, 38]);
    assert.deepEqual(result.items.map(value => value.batchNumber), [1, 1, 2]);
    assert.deepEqual(result.items.slice(0, 2).map(value => value.lane), ['1', '2']);
});

test('uses a 43-second continuous-feed pitch on the lower conveyor', () => {
    const input = [0, 1, 2].map(index => item({
        itemId: String(index), orderId: String(index), code: '2101', name: 'ミラノ風ドリア', cookTime: 6,
        menuCategory: 'doria'
    }));
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    assert.deepEqual(result.items.map(value => value.scheduleStartSeconds), [20, 20, 63]);
});

test('starts short dishes promptly instead of holding them for the long dish in one ticket', () => {
    const input = [
        item({ itemId: 'lower', code: '2101', name: 'ミラノ風ドリア', cookTime: 6, menuCategory: 'doria' }),
        item({ itemId: 'upper', code: '1305', name: '田舎風ミネストローネ' }),
        item({ itemId: 'pasta', code: '2303', name: 'ペペロンチーノ', menuCategory: 'pasta', station: 'heat' })
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const byId = new Map(result.items.map(value => [value.itemId, value]));
    assert.equal(byId.get('lower').scheduleStartSeconds, 20);
    assert.equal(byId.get('upper').scheduleStartSeconds, 45);
    assert.equal(byId.get('pasta').scheduleStartSeconds, 30);
    assert.equal(byId.get('lower').scheduleFinishSeconds, 350);
    assert.equal(byId.get('upper').scheduleFinishSeconds, 225);
    assert.equal(byId.get('pasta').scheduleFinishSeconds, 210);
    assert.equal(result.syncSpreadSeconds, 140);
    assert.equal(result.exact, true);
    assert.equal(result.assumptions.syncAlignment, 0.7);
    assert.equal(result.assumptions.maxSynchronizationHoldSeconds, 20);
});

test('starts both dorias before the salad and keeps distinct tickets at one table independent', () => {
    const result = scheduleKitchenItems([
        item({ orderId: 'A', itemId: 'plain', table: '01', code: '2101', menuCategory: 'doria', cookTime: 6 }),
        item({ orderId: 'A', itemId: 'tarako', table: '01', code: '2110', menuCategory: 'doria', cookTime: 6 }),
        item({ orderId: 'A', itemId: 'salad', table: '01', code: '1205', menuCategory: 'appetizer', cookTime: 2, station: 'heat' }),
        item({ orderId: 'B', itemId: 'later-salad', table: '01', code: '1205', menuCategory: 'appetizer', cookTime: 2, station: 'heat' })
    ], { nowMs: NOW });
    const byId = new Map(result.items.map(value => [value.itemId, value]));
    assert.equal(byId.get('plain').scheduleStartSeconds, 20);
    assert.equal(byId.get('tarako').scheduleStartSeconds, 20);
    assert.equal(byId.get('salad').scheduleStartSeconds, 30);
    assert.equal(byId.get('salad').scheduleFinishSeconds, 150);
    assert.equal(byId.get('later-salad').scheduleStartSeconds, 10);
    assert.equal(result.syncSpreadByOrder.A, 200);
    assert.equal(result.syncSpreadByOrder.B, 0);
});

test('classifies dishes by the eight training stages', () => {
    assert.equal(workPriority(item({ code: '2402', menuCategory: 'meat' })), 8);
    assert.equal(workPriority(item({ code: '1401' })), 2);
    assert.equal(workPriority(item({ code: '1209', menuCategory: 'appetizer' })), 2);
    assert.equal(workPriority(item({ code: '2110', menuCategory: 'doria' })), 3);
    assert.equal(workPriority(item({ code: '2418', menuCategory: 'meat' })), 4);
    assert.equal(workPriority(item({ code: '2407', menuCategory: 'meat' })), 5);
    assert.equal(workPriority(item({ code: '1307' })), 6);
    assert.equal(workPriority(item({ code: '2305', menuCategory: 'pasta' })), 6);
    assert.equal(workPriority(item({ code: '2206', menuCategory: 'pizza' })), 7);
    assert.deepEqual(cookingStage(item({ code: '2406' })),
        { sequence: 5, label: '上段2周の肉料理' });
});

test('collapses the training stages into six launch waves and keeps dedicated stations parallel', () => {
    assert.deepEqual(cookingWave(item({ code: '2402' })),
        { sequence: 6, label: 'ピザ・パン／上段1周の肉料理', parallel: false });
    assert.deepEqual(cookingWave(item({ code: '1401' })),
        { sequence: 2, label: '下段の前菜', parallel: false });
    assert.deepEqual(cookingWave(item({ code: '2418' })),
        { sequence: 3, label: 'ドリア・グラタン／下段の肉料理', parallel: false });
    assert.deepEqual(cookingWave(item({ code: '2407' })),
        { sequence: 4, label: '上段2周の肉料理', parallel: false });
    assert.deepEqual(cookingWave(item({ code: '1307' })),
        { sequence: 5, label: 'スープ／上段の前菜', parallel: false });
    assert.deepEqual(cookingWave(item({ code: '2206' })),
        { sequence: 6, label: 'ピザ・パン／上段1周の肉料理', parallel: false });
    assert.deepEqual(cookingWave(item({ code: '1209', station: 'heat' })),
        { sequence: 0, label: '別設備で並行', parallel: true });
    assert.deepEqual(cookingWave(item({ code: '2305', station: 'heat' })),
        { sequence: 0, label: '別設備で並行', parallel: true });
});

test('classifies oven work by the official three-step cook method', () => {
    assert.deepEqual(officialCookMethod(item({ code: '1401' })),
        { sequence: 1, label: '6分もの', parallel: false });
    assert.deepEqual(officialCookMethod(item({ code: '2407' })),
        { sequence: 2, label: '上段2周', parallel: false });
    assert.deepEqual(officialCookMethod(item({ code: '2206' })),
        { sequence: 3, label: '上段1周', parallel: false });
    assert.deepEqual(officialCookMethod(item({ code: '2402' })),
        { sequence: 3, label: '上段1周', parallel: false });
    assert.deepEqual(officialCookMethod(item({ code: '2305', station: 'heat' })),
        { sequence: 0, label: '別設備で並行', parallel: true });
});

test('adds a short launch gap only between official cook-method bands that exist', () => {
    const result = scheduleKitchenItems([
        item({ orderId: 'A', itemId: 'lower-starter', code: '1401' }),
        item({ orderId: 'B', itemId: 'two-pass-meat', code: '2407' }),
        item({ orderId: 'C', itemId: 'pizza', code: '2206' }),
        item({ orderId: 'D', itemId: 'parallel-pasta', code: '2305', station: 'heat' })
    ], { nowMs: NOW, workWaveGapSeconds: 5 });
    const byId = new Map(result.items.map(value => [value.itemId, value]));
    assert.equal(byId.get('lower-starter').waveLaunchSeconds, 15);
    assert.equal(byId.get('two-pass-meat').waveLaunchSeconds, 20);
    assert.equal(byId.get('pizza').waveLaunchSeconds, 25);
    assert.equal(byId.get('parallel-pasta').waveLaunchSeconds, 10);
    assert.equal(result.assumptions.workWaveGapSeconds, 5);
});

test('keeps official oven order across different three-to-five-ticket work groups', () => {
    const input = [
        item({ orderId: 'A', itemId: 'pizza-a', table: '01', createdAtMs: NOW - 300000, code: '2206' }),
        item({ orderId: 'B', itemId: 'pizza-b', table: '02', createdAtMs: NOW - 299000, code: '2206' }),
        item({ orderId: 'C', itemId: 'pizza-c', table: '03', createdAtMs: NOW - 298000, code: '2206' }),
        item({ orderId: 'D', itemId: 'pizza-d', table: '04', createdAtMs: NOW - 297000, code: '2206' }),
        item({ orderId: 'E', itemId: 'two-pass-meat', table: '05', createdAtMs: NOW, code: '2407' }),
        item({ orderId: 'F', itemId: 'pizza-f', table: '06', createdAtMs: NOW, code: '2206' })
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const byId = new Map(result.items.map(value => [value.itemId, value]));
    const twoPass = byId.get('two-pass-meat');
    const firstPizzaStart = Math.min(...result.items
        .filter(value => value.code === '2206').map(value => value.scheduleStartSeconds));

    assert.equal(twoPass.officialCookMethod.sequence, 2);
    assert.equal(twoPass.workGroupNumber, 2);
    assert.ok(twoPass.scheduleStartSeconds <= firstPizzaStart);
    assert.equal(result.assumptions.cookMethodPolicy,
        'official-6min-then-upper-two-pass-then-upper-one-pass');
    assert.equal(result.assumptions.tableSyncPolicy, 'bounded-20-seconds');
});

test('finishes lower-oven appetizers before pizza in the same ticket', () => {
    const result = scheduleKitchenItems([
        item({ orderId: '422', itemId: 'arrosticini', itemIndex: 0, code: '1402' }),
        item({ orderId: '422', itemId: 'spicy-chicken', itemIndex: 1, code: '1401' }),
        item({ orderId: '422', itemId: 'pizza-a', itemIndex: 2, code: '2204' }),
        item({ orderId: '422', itemId: 'pizza-b', itemIndex: 3, code: '2204' })
    ], { nowMs: NOW, priorityStrategy: 'adaptive' });
    const starters = result.items.filter(value => ['1401', '1402'].includes(value.code));
    const pizzas = result.items.filter(value => value.code === '2204');
    const starterFinish = Math.max(...starters.map(value => value.scheduleFinishSeconds));
    const firstPizzaFinish = Math.min(...pizzas.map(value => value.scheduleFinishSeconds));

    assert.ok(Math.max(...starters.map(value => value.scheduleStartSeconds)) <
        Math.min(...pizzas.map(value => value.scheduleStartSeconds)));
    assert.ok(firstPizzaFinish >= starterFinish + 30);
    assert.ok(pizzas.every(value => value.courseNotBeforeSeconds > 0));
    assert.equal(result.assumptions.starterBeforePizzaGapSeconds, 30);
});

test('keeps a pending pizza behind an already-started lower appetizer', () => {
    const key = episodeKey({ orderId: '422', table: '01' });
    const result = scheduleKitchenItems([
        item({ orderId: '422', itemId: 'pizza', table: '01', code: '2204' })
    ], {
        nowMs: NOW,
        episodeStarterFinishSeconds: { [key]: 200 },
        starterBeforePizzaGapSeconds: 30
    });
    const pizza = result.items[0];

    assert.equal(pizza.scheduleStartSeconds, 50);
    assert.equal(pizza.scheduleFinishSeconds, 230);
});

test('partitions work tickets into balanced groups of three to five', () => {
    const six = assignWorkGroups(['A', 'B', 'C', 'D', 'E', 'F']);
    assert.deepEqual([...six.values()].map(value => value.ticketCount), [3, 3, 3, 3, 3, 3]);
    assert.deepEqual([...new Set([...six.values()].map(value => value.number))], [1, 2]);

    const eleven = assignWorkGroups(Array.from({ length: 11 }, (_, index) => String(index)));
    const sizes = [...new Map([...eleven.values()].map(value => [value.number, value.ticketCount])).values()];
    assert.deepEqual(sizes, [4, 4, 3]);
});

test('returns the work group and training stage on every KDS plan row', () => {
    const input = Array.from({ length: 6 }, (_, index) => item({
        orderId: String(index + 1), itemId: `group-${index}`, table: String(index + 1),
        createdAtMs: NOW + index, code: index % 2 ? '2101' : '1401',
        menuCategory: index % 2 ? 'doria' : 'appetizer', cookTime: 6
    }));
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const groups = new Map();
    for (const planned of result.items) {
        groups.set(planned.orderId, planned.workGroupNumber);
        assert.ok([2, 3].includes(planned.cookingStage.sequence));
        assert.equal(planned.workGroupTicketCount, 3);
        assert.equal(planned.workGroupTotal, 2);
    }
    assert.deepEqual([...groups.values()], [1, 1, 1, 2, 2, 2]);
    assert.equal(result.assumptions.workGroupCount, 2);
});

test('adds conveyor handling guidance to oven recipes', () => {
    const onePass = resolveRecipe(item({ code: '1401' }));
    const twoPass = resolveRecipe(item({ code: '2407' }));
    assert.match(onePass.handlingInstruction, /入口直前/);
    assert.match(onePass.handlingInstruction, /押し込まない/);
    assert.match(twoPass.handlingInstruction, /ジャストアウト/);
    assert.match(twoPass.handlingInstruction, /再投入/);
});

test('starts the lower appetizer before doria and lower meat on the same conveyor', () => {
    const result = scheduleKitchenItems([
        item({ orderId: 'A', itemId: 'arrosticini', code: '1402', cookTime: 6, menuCategory: 'appetizer' }),
        item({ orderId: 'B', itemId: 'pizza', code: '2206', cookTime: 3, menuCategory: 'pizza' }),
        item({ orderId: 'C', itemId: 'grill', code: '2418', cookTime: 6, menuCategory: 'meat' }),
        item({ orderId: 'D', itemId: 'doria', code: '2110', cookTime: 6, menuCategory: 'doria' })
    ], { nowMs: NOW });
    const lower = result.items.filter(value => value.recipe.resource === 'OVEN_LOWER');
    assert.deepEqual(lower.slice(0, 3).map(value => value.itemId), ['arrosticini', 'doria', 'grill']);
    assert.equal(result.items.find(value => value.recipe.resource === 'OVEN_UPPER').itemId, 'pizza');
});

test('table 03 order 201 displays the requested cooking order and offers hamon within six minutes', () => {
    const codes = ['2101', '2101', '1401', '1402', '2407', '1422', '1307', '1305', '3102'];
    const input = codes.map((code, index) => item({
        orderId: '201', itemId: String(241 + index), itemIndex: index, table: '03',
        createdAtMs: NOW, code, cookTime: code === '1422' ? 2 : code === '3102' ? 1 : 6
    }));
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const displayOrder = [...result.items]
        .sort((a, b) => a.workPriority - b.workPriority || a.itemIndex - b.itemIndex)
        .map(value => value.code);
    assert.deepEqual(displayOrder, ['1401', '1402', '1422', '2101', '2101', '2407', '1307', '1305', '3102']);
    const hamon = result.items.find(value => value.code === '1422');
    assert.equal(hamon.earlySnack, true);
    assert.equal(hamon.scheduleStartSeconds, 10);
    assert.equal(hamon.scheduleFinishSeconds, 130);
    assert.equal(result.firstDishSecondsByOrder['201'], 90);
    assert.equal(result.lastDishSecondsByOrder['201'], 415);
    assert.ok(result.firstDishSecondsByOrder['201'] <= 360);
    assert.equal(result.assumptions.firstBiteTargetMinutes, 6);
    const byCode = code => result.items.find(value => value.code === code);
    assert.equal(byCode('1307').scheduleFinishSeconds, 230);
    assert.equal(byCode('2101').scheduleFinishSeconds, 413);
    assert.equal(byCode('1401').scheduleFinishSeconds, 370);
    assert.equal(byCode('2407').scheduleFinishSeconds, 415);
    assert.equal(byCode('3102').scheduleFinishSeconds, 90);
    assert.equal(Math.max(...result.items.map(value => value.scheduleFinishSeconds)), 415);
    const previous = scheduleKitchenItems(input, {
        nowMs: NOW, starterSyncAlignment: 0.7, sideSyncAlignment: 0.7
    });
    assert.equal(Math.max(...previous.items.map(value => value.scheduleFinishSeconds)), 415);
    assert.equal(result.assumptions.starterSyncAlignment, 0);
    assert.equal(result.assumptions.sideSyncAlignment, 0.9);
    assert.equal(result.assumptions.planPolicy, 'aligned');
});

test('falls back to the aligned plan when an early starter would delay another ticket', () => {
    const tickets = [
        { id: '80', ageMinutes: 1, codes: ['1422', '2206', '1402'] },
        { id: '81', ageMinutes: 5, codes: ['1422', '2101', '1402', '3102'] },
        { id: '82', ageMinutes: 2, codes: ['1422', '2101', '2407', '3102'] },
        { id: '83', ageMinutes: 2, codes: ['1422', '2418', '2110', '3102'] }
    ];
    let index = 0;
    const input = tickets.flatMap((ticket, tableIndex) => ticket.codes.map(code => item({
        orderId: ticket.id, itemId: String(index), itemIndex: index++,
        table: String(tableIndex + 1).padStart(2, '0'),
        createdAtMs: NOW - ticket.ageMinutes * 60000,
        code,
        cookTime: code === '1422' ? 2 : code === '3102' ? 1 : code === '2206' ? 3 : 6
    })));
    const aligned = scheduleKitchenItems(input, {
        nowMs: NOW, starterSyncAlignment: 0.7, sideSyncAlignment: 0.7
    });
    const unguarded = scheduleKitchenItems(input, {
        nowMs: NOW, starterSyncAlignment: 0, sideSyncAlignment: 0.9
    });
    const guarded = scheduleKitchenItems(input, { nowMs: NOW });
    const latest = (plan, orderId) => Math.max(...plan.items
        .filter(value => value.orderId === orderId).map(value => value.scheduleFinishSeconds));
    assert.ok(latest(unguarded, '82') < latest(aligned, '82'));
    assert.ok(latest(unguarded, '83') > latest(aligned, '83'));
    for (const ticket of tickets) {
        assert.ok(latest(guarded, ticket.id) <= latest(aligned, ticket.id));
        assert.ok(guarded.firstDishSecondsByOrder[ticket.id] <=
            aligned.firstDishSecondsByOrder[ticket.id]);
    }
    assert.match(guarded.assumptions.planPolicy, /^(aligned|fast-starter)$/);
});

test('a constrained station reports when the first dish cannot meet six minutes', () => {
    const result = scheduleKitchenItems([
        item({ orderId: 'late', itemId: 'hamon', code: '1422', cookTime: 2, createdAtMs: NOW }),
        item({ orderId: 'late', itemId: 'doria', code: '2101', cookTime: 6, createdAtMs: NOW })
    ], { nowMs: NOW, resourceNotBeforeSeconds: 400 });
    assert.ok(result.firstDishSecondsByOrder.late > 360);
});

test('a locked completion cannot hold an unlocked dish for more than twenty seconds', () => {
    const result = scheduleKitchenItems([
        item({ orderId: 'A', itemId: 'same-order', table: '01', code: '1205', cookTime: 2, station: 'heat' }),
        item({ orderId: 'B', itemId: 'other-order', table: '01', code: '1205', cookTime: 2, station: 'heat' })
    ], {
        nowMs: NOW,
        episodeTargetFinishSeconds: { [episodeKey({ orderId: 'A', table: '01' })]: 330 }
    });
    const byId = new Map(result.items.map(value => [value.itemId, value]));
    assert.equal(byId.get('same-order').scheduleStartSeconds, 30);
    assert.equal(byId.get('other-order').scheduleStartSeconds, 10);
    assert.equal(result.assumptions.anchoredOrderCount, 1);
});

test('reorganizing keeps the duration of an already-started doria in the same ticket', () => {
    const key = episodeKey({ orderId: 'A', table: '01' });
    const result = scheduleKitchenItems([
        item({ orderId: 'A', itemId: 'salad', table: '01', code: '1205', cookTime: 2, station: 'heat' }),
        item({ orderId: 'B', itemId: 'other-salad', table: '01', code: '1205', cookTime: 2, station: 'heat' })
    ], {
        nowMs: NOW,
        episodeTargetFinishSeconds: { [key]: 330 },
        episodeCriticalSeconds: { [key]: 330 }
    });
    const byId = new Map(result.items.map(value => [value.itemId, value]));
    assert.equal(byId.get('salad').scheduleStartSeconds, 30);
    assert.equal(byId.get('other-salad').scheduleStartSeconds, 10);
    const threeSecondsLater = scheduleKitchenItems([
        item({ orderId: 'A', itemId: 'salad', table: '01', code: '1205', cookTime: 2, station: 'heat' })
    ], {
        nowMs: NOW + 3000,
        episodeTargetFinishSeconds: { [key]: 327 },
        episodeCriticalSeconds: { [key]: 330 }
    });
    assert.equal(threeSecondsLater.items[0].scheduleStartSeconds, 30);
});

test('pairs lower-oven dishes from different tables when both lanes are free', () => {
    const input = [
        item({ itemId: 'a', table: '01', code: '1401', name: '辛味チキン', cookTime: 6 }),
        item({ itemId: 'b', table: '02', code: '2101', name: 'ミラノ風ドリア', cookTime: 6, menuCategory: 'doria' })
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    assert.deepEqual(result.items.map(value => value.scheduleStartSeconds), [20, 20]);
    assert.deepEqual(new Set(result.items.map(value => value.lane)), new Set(['1', '2']));
    assert.deepEqual(new Set(result.items.map(value => value.table)), new Set(['01', '02']));
});

test('schedules lamb as a two-pass single-tray upper-oven dish', () => {
    const input = [
        item({ itemId: 'lamb', code: '2417', name: 'ラム（仔羊）のランプステーキ', menuCategory: 'meat', createdAtMs: NOW - 20 * 60000 }),
        item({ itemId: 'pizza-a', code: '2203', name: 'マルゲリータピザ', menuCategory: 'pizza' }),
        item({ itemId: 'pizza-b', code: '2204', name: '野菜ときのこのピザ', menuCategory: 'pizza' })
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const lamb = result.items.find(value => value.itemId === 'lamb');
    assert.equal(lamb.batchNumber, 1);
    assert.equal(lamb.lane, '1');
    assert.deepEqual(lamb.passStartSeconds, [20, 230]);
    assert.equal(lamb.scheduleFinishSeconds, 410);
});

test('maps direct three-minute chicken and two-pass hamburgers explicitly', () => {
    const chicken = resolveRecipe(item({ code: '2402', name: '若鶏のディアボラ風', menuCategory: 'meat' }));
    const hamburger = resolveRecipe(item({ code: '2406', name: 'ハンバーグステーキ', menuCategory: 'meat', cookTime: 6 }));
    assert.equal(chicken.durationSeconds, 180);
    assert.match(chicken.instruction, /検証用チキン/);
    assert.doesNotMatch(chicken.instruction, /焼き置き/);
    assert.equal(hamburger.durationSeconds, 390);
    assert.equal(hamburger.passes, 2);
});

test('reserves every two-pass oven feed without violating lane capacity or pitch', () => {
    const input = [
        item({
            itemId: 'hamburger', table: '90', code: '2406', name: 'ハンバーグステーキ',
            menuCategory: 'meat', cookTime: 6
        }),
        ...Array.from({ length: 12 }, (_, index) => item({
            itemId: `pizza-${index}`,
            orderId: `pizza-${index}`,
            table: String(index + 1).padStart(2, '0'),
            code: '2203',
            name: `pizza-${index}`,
            menuCategory: 'pizza'
        }))
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const hamburger = result.items.find(value => value.itemId === 'hamburger');

    assert.equal(hamburger.passStartSeconds.length, 2);
    assert.equal(hamburger.passStartSeconds[1] - hamburger.passStartSeconds[0], 210);
    assert.deepEqual(hamburger.ovenFeedEvents.map(event => event.pass), [1, 2]);

    const usageByTime = new Map();
    for (const scheduled of result.items.filter(value => value.recipe.resource === 'OVEN_UPPER')) {
        for (const event of scheduled.ovenFeedEvents) {
            usageByTime.set(
                event.startSeconds,
                (usageByTime.get(event.startSeconds) || 0) + event.trayUnits
            );
        }
    }
    const times = [...usageByTime.keys()].sort((a, b) => a - b);
    assert.ok([...usageByTime.values()].every(units => units <= 2));
    assert.ok(times.slice(1).every((time, index) => time - times[index] >= 23));
});

test('reserves physical feed events for every quantity while keeping one KDS row', () => {
    const result = scheduleKitchenItems([
        item({ itemId: 'three-pizzas', qty: 3, code: '2203', name: 'マルゲリータ', menuCategory: 'pizza' })
    ], { nowMs: NOW });
    const scheduled = result.items[0];

    assert.equal(result.items.length, 1);
    assert.deepEqual(scheduled.passStartSeconds, [20, 20, 43]);
    assert.deepEqual(scheduled.ovenFeedEvents.map(event => event.unit), [1, 2, 3]);
    assert.equal(scheduled.scheduleFinishSeconds, 223);
    assert.equal(scheduled.lane, '複数');
});

test('keeps every quantity unit on its fixed second pass after the plating gap', () => {
    const result = scheduleKitchenItems([
        item({
            itemId: 'three-hamburgers', qty: 3, code: '2406',
            name: 'ハンバーグステーキ', menuCategory: 'meat', cookTime: 6
        })
    ], { nowMs: NOW });
    const events = result.items[0].ovenFeedEvents;

    assert.equal(events.length, 6);
    for (const unit of [1, 2, 3]) {
        const feeds = events.filter(event => event.unit === unit);
        assert.deepEqual(feeds.map(event => event.pass), [1, 2]);
    assert.equal(feeds[1].startSeconds - feeds[0].startSeconds, 210);
    }
    assert.equal(result.items[0].scheduleFinishSeconds, 456);
});

test('reserves two first-pass trays per hamburger, then one second-pass tray', () => {
    const result = scheduleKitchenItems([
        item({
            itemId: 'two-hamburgers', qty: 2, code: '2406',
            name: 'ハンバーグステーキ', menuCategory: 'meat', cookTime: 6
        })
    ], { nowMs: NOW });

    assert.deepEqual(result.items[0].passStartSeconds, [20, 43, 230, 253]);
    assert.deepEqual(result.items[0].ovenFeedEvents.map(event => event.trayUnits), [2, 2, 1, 1]);
    assert.equal(result.items[0].scheduleFinishSeconds, 433);
});

test('pairs two lamb plates in parallel, then reinserts both after plating', () => {
    const result = scheduleKitchenItems([
        item({
            itemId: 'two-lambs', qty: 2, code: '2417',
            name: 'ラムのランプステーキ', menuCategory: 'meat'
        })
    ], { nowMs: NOW });

    assert.deepEqual(result.items[0].passStartSeconds, [20, 20, 230, 230]);
    assert.deepEqual(result.items[0].ovenFeedEvents.map(event => event.trayUnits), [1, 1, 1, 1]);
    assert.equal(result.items[0].scheduleFinishSeconds, 410);
});

test('does not hold an upper dish for a same-table lower-oven backlog', () => {
    const backlog = Array.from({ length: 10 }, (_, index) => item({
        itemId: `lower-backlog-${index}`,
        orderId: `lower-backlog-${index}`,
        table: String(index + 1).padStart(2, '0'),
        code: '2101',
        name: `lower-backlog-${index}`,
        cookTime: 6,
        menuCategory: 'doria',
        createdAtMs: NOW - 20 * 60000
    }));
    const result = scheduleKitchenItems([
        ...backlog,
        item({ itemId: 'sync-lower', table: '99', code: '2101', name: 'ドリア', cookTime: 6, menuCategory: 'doria' }),
        item({ itemId: 'sync-upper', table: '99', code: '1305', name: 'ミネストローネ' })
    ], { nowMs: NOW, syncAlignment: 1 });
    const lower = result.items.find(value => value.itemId === 'sync-lower');
    const upper = result.items.find(value => value.itemId === 'sync-upper');

    assert.equal(lower.scheduleFinishSeconds, 565);
    assert.equal(upper.scheduleStartSeconds, 45);
    assert.equal(upper.scheduleFinishSeconds, 225);
    assert.ok(upper.scheduleFinishSeconds < lower.scheduleFinishSeconds);
});

test('does not force separate tickets on the same table into one oven cycle', () => {
    const input = [
        item({ itemId: '1', orderId: '1', itemIndex: 1, table: '3', createdAtMs: 1792723440000, qty: 3, code: '2417', name: 'x1', menuCategory: 'meat', cookTime: 3 }),
        item({ itemId: '2', orderId: '2', itemIndex: 2, table: '1', createdAtMs: 1792724340000, qty: 2, code: '2101', name: 'x2', menuCategory: 'doria', cookTime: 6 }),
        item({ itemId: '3', orderId: '3', itemIndex: 3, table: '1', createdAtMs: 1792724100000, qty: 3, code: '2417', name: 'x3', menuCategory: 'meat', cookTime: 3 }),
        item({ itemId: '7', orderId: '7', itemIndex: 7, table: '3', createdAtMs: 1792723980000, qty: 2, code: '2101', name: 'x7', menuCategory: 'doria', cookTime: 6 }),
        item({ itemId: '11', orderId: '11', itemIndex: 11, table: '1', createdAtMs: 1792723380000, qty: 3, code: '2101', name: 'x11', menuCategory: 'doria', cookTime: 6 })
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const resourceFinish = new Map();
    for (const scheduled of result.items) {
        const key = `${scheduled.table}:${scheduled.recipe.resource}`;
        resourceFinish.set(key, Math.max(resourceFinish.get(key) || 0, scheduled.scheduleFinishSeconds));
    }

    assert.notEqual(resourceFinish.get('1:OVEN_LOWER'), resourceFinish.get('1:OVEN_UPPER'));
    assert.notEqual(resourceFinish.get('3:OVEN_LOWER'), resourceFinish.get('3:OVEN_UPPER'));
    assert.equal(result.syncSpreadSeconds, 0);
    assert.equal(result.exact, true);
    assert.equal(result.assumptions.episodePriorityPolicy, 'due-slack-then-oldest-episode');
    assert.equal(Object.keys(result.syncSpreadByOrder).length, input.length);
});

test('reports a bounded synchronization cap instead of claiming an exact plan', () => {
    const input = [
        item({ itemId: 'lower', code: '2101', menuCategory: 'doria', cookTime: 6 }),
        item({ itemId: 'upper', code: '1305', menuCategory: 'appetizer', cookTime: 3 })
    ];
    const result = scheduleKitchenItems(input, {
        nowMs: NOW, maxSyncIterations: 1,
        resourceNotBeforeSeconds: { OVEN_UPPER: 200 }
    });

    assert.equal(result.exact, false);
    assert.equal(result.assumptions.syncConverged, false);
    assert.equal(result.assumptions.syncIterationLimit, 1);
    assert.equal(result.items.length, 2);
    assert.ok(result.assumptions.syncIterations <= 2);
});

test('does not postpone an unlocked dish to a locked finish anchor after reorganizing', () => {
    const initial = scheduleKitchenItems([
        item({ itemId: 'locked-lower', table: '01', code: '2101', name: 'ドリア', menuCategory: 'doria', cookTime: 6 }),
        item({ itemId: 'upper', table: '01', code: '1305', name: 'ミネストローネ' })
    ], { nowMs: NOW });
    const lockedFinish = initial.items.find(value => value.itemId === 'locked-lower').scheduleFinishSeconds;
    const oneSecondLater = scheduleKitchenItems([
        item({ itemId: 'upper', table: '01', code: '1305', name: 'ミネストローネ' })
    ], {
        nowMs: NOW + 1000,
        tableTargetFinishSeconds: { '01': lockedFinish - 1 }
    });
    const upper = oneSecondLater.items[0];

    assert.equal(upper.scheduleStartSeconds, 35);
    assert.equal(upper.scheduleFinishSeconds, 215);
    assert.ok(upper.scheduleFinishSeconds < lockedFinish);
    assert.equal(oneSecondLater.assumptions.anchoredTableCount, 1);
});

test('honors oven not-before constraints and fixed feed reservations', () => {
    const result = scheduleKitchenItems([
        item({ itemId: 'a', table: '01' }),
        item({ itemId: 'b', table: '02' })
    ], {
        nowMs: NOW,
        resourceNotBeforeSeconds: { OVEN_UPPER: 60 },
        fixedReservations: [
            { resource: 'OVEN_UPPER', startSeconds: 60, trayUnits: 1 },
            { resource: 'OVEN_UPPER', startSeconds: 60, trayUnits: 1 }
        ]
    });

    assert.deepEqual(result.items.map(value => value.scheduleStartSeconds), [83, 83]);
    assert.equal(result.assumptions.fixedReservationCount, 2);
});

test('does not mistake progress below a not-before floor for synchronization stagnation', () => {
    const result = scheduleKitchenItems([
        item({ itemId: 'lower', table: '01', code: '2101', name: 'ドリア', menuCategory: 'doria', cookTime: 6 }),
        item({ itemId: 'upper', table: '01', code: '1305', name: 'ミネストローネ' })
    ], {
        nowMs: NOW,
        resourceNotBeforeSeconds: { OVEN_UPPER: 183 },
        fixedReservations: [{ resource: 'OVEN_LOWER', startSeconds: 0, trayUnits: 2 }],
        maxSyncIterations: 64,
        syncAlignment: 1
    });
    const byId = new Map(result.items.map(value => [value.itemId, value]));

    assert.equal(byId.get('lower').scheduleFinishSeconds, 373);
    assert.equal(byId.get('upper').scheduleStartSeconds, 183);
    assert.equal(byId.get('upper').scheduleFinishSeconds, 363);
    assert.equal(result.exact, true);
    assert.equal(result.syncSpreadSeconds, 10);
});

test('jumps across a one-second not-before plateau instead of exhausting iterations', () => {
    const result = scheduleKitchenItems([
        item({ itemId: 'lower', table: '01', code: '2101', name: 'ドリア', menuCategory: 'doria', cookTime: 6 }),
        item({ itemId: 'upper', table: '01', code: '1305', name: 'ミネストローネ' })
    ], {
        nowMs: NOW,
        resourceNotBeforeSeconds: { OVEN_UPPER: 192 },
        fixedReservations: [{ resource: 'OVEN_LOWER', startSeconds: 0, trayUnits: 2 }],
        syncAlignment: 1
    });
    const byId = new Map(result.items.map(value => [value.itemId, value]));

    assert.equal(byId.get('lower').scheduleFinishSeconds, 373);
    assert.equal(byId.get('upper').scheduleStartSeconds, 192);
    assert.equal(byId.get('upper').scheduleFinishSeconds, 372);
    assert.equal(result.exact, true);
    assert.equal(result.syncSpreadSeconds, 1);
    assert.ok(result.assumptions.syncIterations < 8);
});

test('rejects fixed reservations that exceed lanes or violate feed pitch', () => {
    assert.throws(() => scheduleKitchenItems([item({ itemId: 'a' })], {
        nowMs: NOW,
        fixedReservations: [
            { resource: 'OVEN_UPPER', startSeconds: 0, trayUnits: 2 },
            { resource: 'OVEN_UPPER', startSeconds: 0, trayUnits: 1 }
        ]
    }), /2レーン/);

    assert.throws(() => scheduleKitchenItems([item({ itemId: 'a' })], {
        nowMs: NOW,
        fixedReservations: [
            { resource: 'OVEN_UPPER', startSeconds: 0, trayUnits: 1 },
            { resource: 'OVEN_UPPER', startSeconds: 22, trayUnits: 1 }
        ]
    }), /投入間隔/);
});

test('models three-minute noodles and one-minute sauce in parallel', () => {
    const pasta = resolveRecipe(item({ code: '2303', name: 'ペペロンチーノ', menuCategory: 'pasta', station: 'heat' }));
    assert.equal(pasta.resource, 'PASTA');
    assert.equal(pasta.durationSeconds, 180);
    assert.equal(pasta.sauceSeconds, 60);
    assert.match(pasta.instruction, /並行/);
});

test('places an overdue dish before a newer dish at the same resource', () => {
    const input = [
        item({ itemId: 'new', table: '02', createdAtMs: NOW - 60000 }),
        item({ itemId: 'old', table: '01', createdAtMs: NOW - 20 * 60000 })
    ];
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    assert.equal(result.items[0].itemId, 'old');
});

test('is deterministic and bounded for a large backlog', () => {
    const input = Array.from({ length: 40 }, (_, index) => item({
        itemId: String(index),
        orderId: String(index),
        table: String((index % 8) + 1).padStart(2, '0'),
        code: index % 2 ? '1305' : '2101',
        name: `dish-${index}`,
        cookTime: index % 2 ? 3 : 6,
        menuCategory: index % 2 ? 'appetizer' : 'doria'
    }));
    const first = scheduleKitchenItems(input, { nowMs: NOW });
    const second = scheduleKitchenItems(input, { nowMs: NOW });
    assert.equal(first.items.length, input.length);
    assert.equal(new Set(first.items.map(value => value.itemId)).size, input.length);
    assert.deepEqual(first, second);
});

test('keeps a complex quantity backlog within the KDS main-thread budget', () => {
    const recipes = [
        ['1305', 'appetizer', 3],
        ['2101', 'doria', 6],
        ['2406', 'meat', 6],
        ['2417', 'meat', 3]
    ];
    let state = 80;
    const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const input = Array.from({ length: 40 }, (_, index) => {
        const recipe = recipes[Math.floor(random() * recipes.length)];
        return item({
            itemId: String(index),
            orderId: String(index),
            table: String(1 + Math.floor(random() * 8)),
            createdAtMs: NOW - Math.floor(random() * 20) * 60000,
            qty: 1 + Math.floor(random() * 3),
            code: recipe[0],
            name: 'x',
            menuCategory: recipe[1],
            cookTime: recipe[2]
        });
    });

    const startedAt = performance.now();
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const elapsedMs = performance.now() - startedAt;

    assert.equal(result.items.length, 40);
    assert.ok(result.assumptions.syncIterations <= 16);
    assert.ok(elapsedMs < 500, `scheduler blocked for ${elapsedMs.toFixed(1)}ms`);
    if (!result.exact) {
        assert.ok(result.syncSpreadSeconds > 0);
        assert.match(result.assumptions.syncStopReason, /within-feed-tolerance|stagnated|iteration-limit/);
    }
});

test('compares starter plans for 120 pending dishes within the KDS main-thread budget', () => {
    const codes = ['1422', '2101', '1401', '3102'];
    const input = Array.from({ length: 30 }, (_, orderIndex) => codes.map((code, dishIndex) => item({
        orderId: String(orderIndex),
        itemId: String(orderIndex * codes.length + dishIndex),
        itemIndex: orderIndex * codes.length + dishIndex,
        table: String(orderIndex + 1).padStart(2, '0'),
        createdAtMs: NOW - orderIndex * 5000,
        code,
        cookTime: code === '1422' ? 2 : code === '3102' ? 1 : 6
    }))).flat();
    const startedAt = performance.now();
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const elapsedMs = performance.now() - startedAt;
    assert.equal(result.items.length, 120);
    assert.ok(result.evaluatedTransitions >= 240);
    assert.ok(elapsedMs < 500, `starter comparison blocked for ${elapsedMs.toFixed(1)}ms`);
});

test('allows a converging complex plan enough iterations to reach zero spread', () => {
    const recipes = [
        ['1305', 'appetizer', 3],
        ['2101', 'doria', 6],
        ['2406', 'meat', 6],
        ['2417', 'meat', 3],
        ['2418', 'meat', 6]
    ];
    let state = 72;
    const random = () => ((state = (state * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const input = Array.from({ length: 20 }, (_, index) => {
        const recipe = recipes[Math.floor(random() * recipes.length)];
        return item({
            itemId: `72-${index}`,
            orderId: String(index),
            table: String(1 + Math.floor(random() * 6)),
            createdAtMs: NOW - Math.floor(random() * 20) * 60000,
            qty: 1 + Math.floor(random() * 4),
            code: recipe[0],
            name: 'x',
            menuCategory: recipe[1],
            cookTime: recipe[2]
        });
    });

    const result = scheduleKitchenItems(input, { nowMs: NOW });
    assert.equal(result.exact, true);
    assert.equal(result.syncSpreadSeconds, 0);
    assert.ok(result.assumptions.syncIterations <= 16);
    assert.equal(result.assumptions.syncStopReason, 'converged');
});

test('does not synchronize twenty separate tickets merely because tables repeat', () => {
    const recipes = [
        ['1305', 'appetizer', 3],
        ['2101', 'doria', 6],
        ['2406', 'meat', 6],
        ['2417', 'meat', 3],
        ['2418', 'meat', 6]
    ];
    let state = 74;
    const random = () => ((state = (state * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const input = Array.from({ length: 20 }, (_, index) => {
        const recipe = recipes[Math.floor(random() * recipes.length)];
        return item({
            itemId: `74-${index}`,
            orderId: String(index),
            table: String(1 + Math.floor(random() * 6)),
            createdAtMs: NOW - Math.floor(random() * 20) * 60000,
            qty: 1 + Math.floor(random() * 4),
            code: recipe[0],
            name: 'x',
            menuCategory: recipe[1],
            station: 'kitchen',
            cookTime: recipe[2]
        });
    });

    const startedAt = performance.now();
    const result = scheduleKitchenItems(input, { nowMs: NOW });
    const elapsedMs = performance.now() - startedAt;

    assert.equal(result.exact, true);
    assert.equal(result.syncSpreadSeconds, 0);
    assert.ok(result.assumptions.syncIterations <= 16);
    assert.ok(elapsedMs < 500, `scheduler blocked for ${elapsedMs.toFixed(1)}ms`);
});

test('adaptive ordering completes a one-dish ticket before a five-dish ticket', () => {
    const input = [
        ...Array.from({ length: 5 }, (_, index) => item({
            orderId: 'large', itemId: `large-${index}`, itemIndex: index,
            code: '2101', cookTime: 6, menuCategory: 'doria', createdAtMs: NOW
        })),
        item({ orderId: 'small', itemId: 'small', table: '02',
            code: '2101', cookTime: 6, menuCategory: 'doria', createdAtMs: NOW })
    ];
    const plan = scheduleKitchenItems(input, { nowMs: NOW, priorityStrategy: 'adaptive' });
    const arrival = scheduleKitchenItems(input, { nowMs: NOW, orderingStrategy: 'arrival' });
    assert.match(plan.assumptions.planPolicy, /^adaptive-training-short-/);
    assert.equal(plan.lastDishSecondsByOrder.small, 350);
    assert.ok(plan.lastDishSecondsByOrder.large >= plan.lastDishSecondsByOrder.small);
    assert.ok(plan.lastDishSecondsByOrder.large + plan.lastDishSecondsByOrder.small <
        arrival.lastDishSecondsByOrder.large + arrival.lastDishSecondsByOrder.small);
    assert.equal(plan.items.length, input.length);
});

test('adaptive ordering improves the thirty-ticket quantity case without extending the tail', () => {
    const lines = [
        [5, '2108'], [4, '2407'], [5, '2418'], [2, '1452'], [2, '1404'],
        [2, '2402'], [1, '2402'], [1, '2318'], [3, '2418'], [2, '2110'],
        [3, '2321'], [3, '2317'], [5, '2110'], [1, '1307'], [1, '1209'],
        [5, '1422'], [4, '1401'], [1, '2110'], [4, '1410'], [1, '2321'],
        [4, '1406'], [5, '2320'], [4, '1410'], [1, '1403'], [2, '2310'],
        [2, '2204'], [1, '1417'], [4, '1452'], [5, '2306'], [5, '1406']
    ];
    const input = lines.flatMap(([qty, code], orderIndex) =>
        Array.from({ length: qty }, (_, unit) => item({
            orderId: String(orderIndex), itemId: `${orderIndex}-${unit}`,
            itemIndex: unit, table: String(orderIndex + 40), createdAtMs: NOW,
            code, cookTime: /^21|^14(0[1257]|10|52)/.test(code) ? 6 :
                (/^12|^14(06|13|17|22)/.test(code) ? 2 : 3)
        })));
    // 既存のオーブン順比較は、麺20皿が待たない従来条件で再現する。
    const stationCapacity = { PASTA: 20, IH: 20 };
    const adaptive = scheduleKitchenItems(input, { nowMs: NOW, priorityStrategy: 'adaptive', stationCapacity });
    const arrival = scheduleKitchenItems(input, { nowMs: NOW, orderingStrategy: 'arrival', stationCapacity });
    const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
    const first = plan => mean(Object.values(plan.firstDishSecondsByOrder));
    const last = plan => mean(Object.values(plan.lastDishSecondsByOrder));
    const p95 = plan => {
        const values = Object.values(plan.lastDishSecondsByOrder).sort((a, b) => a - b);
        return values[Math.ceil(values.length * .95) - 1];
    };
    assert.equal(adaptive.items.length, 88);
    assert.ok(last(adaptive) < last(arrival));
    // 30伝票中7伝票はパスタのみ。1分から3分に修正した分だけ初品の物理的下限が上がる。
    assert.ok(first(adaptive) <= 375 + 7 * 120 / 30);
    assert.ok(p95(adaptive) <= p95(arrival));
    assert.ok(adaptive.assumptions.adaptiveCandidates >= 3);
    assert.equal(adaptive.assumptions.adaptiveFirstBiteGuardSeconds, Math.round(Math.max(375, first(arrival))));
    // 同じ88皿を店舗の初期設定（テボ4個・IH5口）でも比較する。
    const configured = { nowMs: NOW, stationCapacity: STATION_CAPACITY };
    const kitchen = scheduleKitchenItems(input, { ...configured, priorityStrategy: 'adaptive' });
    const fifo = scheduleKitchenItems(input, { ...configured, orderingStrategy: 'arrival' });
    assert.ok(last(kitchen) <= last(fifo));
    const noodles = kitchen.items.filter(row => row.recipe.resource === 'PASTA');
    assert.equal(noodles.length, 20);
    assert.equal(noodles.filter(row => row.scheduleStartSeconds === noodles[0].scheduleStartSeconds).length, 4);
    assert.ok(noodles.at(-1).scheduleFinishSeconds >= noodles[0].scheduleStartSeconds + 5 * 180);
});

test('adaptive ordering remains within the kitchen main-thread budget for 120 pending dishes', () => {
    const input = Array.from({ length: 30 }, (_, orderIndex) =>
        ['1422', '2101', '1401', '3102'].map((code, index) => item({
            orderId: String(orderIndex), itemId: `${orderIndex}-${index}`,
            itemIndex: index, table: String(orderIndex + 1),
            createdAtMs: NOW - orderIndex * 5000, code,
            cookTime: code === '1422' ? 2 : code === '3102' ? 1 : 6
        }))).flat();
    const startedAt = performance.now();
    const plan = scheduleKitchenItems(input, { nowMs: NOW, priorityStrategy: 'adaptive' });
    const elapsedMs = performance.now() - startedAt;
    assert.equal(plan.items.length, 120);
    assert.ok(plan.assumptions.adaptiveCandidates >= 3);
    assert.ok(elapsedMs < 500, `adaptive scheduler blocked for ${elapsedMs.toFixed(1)}ms`);
});
