const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/main/resources/static/js/customer.js'), 'utf8');

test('人数選択では遷移せず、メニューの新旧どちらの詳細欄でも商品情報を開ける', async () => {
    const button = new EventTarget();
    button.dataset = { guestCount: '3' };
    button.setAttribute = () => {};
    const elements = {
        'view-guests': {},
        'guest-count': Object.assign(new EventTarget(), { removeAttribute() {} }),
        'guest-minus': new EventTarget(), 'guest-plus': new EventTarget(), 'guest-count-error': {},
        'menu-grid': new EventTarget(),
        'info-item-photo': { replaceChildren() {}, appendChild() {} },
        'info-item-price': {}, 'info-item-lead-time': {}, 'info-item-description': {},
        'info-item-name': {}, 'info-item-allergens': {}, 'info-match-note': {},
        'info-overlay': { classList: new Set() }
    };
    const document = {
        body: { dataset: { page: 'view-guests' } },
        getElementById: id => elements[id],
        querySelectorAll: selector => selector === '[data-guest-count]' ? [button] : [],
        querySelector: () => null, createElement: () => ({}), addEventListener() {}
    };
    const window = {
        addEventListener() {},
        oracleApi: {
            getMenus: async () => [{ code: '2101', name: 'ドリア', price: 300, leadTime: 6,
                description: 'チーズ入り', imageUrl: '/images/2101.png' }],
            getAllergens: async () => []
        }
    };
    const redirects = [];
    vm.runInNewContext(source, { window, document, console,
        location: { hash: '#01', assign: url => redirects.push(url) } }, { filename: 'customer.js' });
    button.dispatchEvent(new Event('click'));
    assert.equal(elements['guest-count'].value, '3');
    assert.deepEqual(redirects, []);
    await window.refreshMenu();
    assert.match(elements['menu-grid'].innerHTML, /ドリア/);
    await window.openInfoModal('2101');
    assert.equal(elements['info-item-price'].textContent, '300円');
    assert.equal(elements['info-item-lead-time'].textContent, '約6分');
    assert.equal(elements['info-item-description'].textContent, 'チーズ入り');
    for (const key of ['price', 'lead-time', 'description']) delete elements['info-item-' + key];
    elements['info-overlay'].classList.clear();
    await window.openInfoModal('2101');
    assert.ok(elements['info-overlay'].classList.has('show'));
});
