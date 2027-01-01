const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '..', 'static', 'dashboard.js'), 'utf8');

async function loadDashboard(prefs = {}) {
    const elements = {};
    const requests = [];
    const alerts = [];
    const confirmations = [];
    let actionResponse = { ok: true };
    const context = vm.createContext({
        document: {
            getElementById(id) {
                if (!elements[id]) elements[id] = {
                    listeners: {},
                    dataset: {},
                    addEventListener(event, callback) { this.listeners[event] = callback; },
                };
                return elements[id];
            },
            querySelectorAll() { return []; },
        },
        localStorage: { getItem(key) { return key === 'dashboardPrefs' ? JSON.stringify(prefs) : null; } },
        csrfToken: 'test-token',
        setInterval() {},
        setTimeout() {},
        confirm(message) { confirmations.push(message); return true; },
        alert(message) { alerts.push(message); },
        console,
        async fetch(url, options) {
            requests.push({ url, options });
            if (url === '/api/data') {
                return { async json() { return { stacks: [], logs: [], schedule: {} }; } };
            }
            return actionResponse;
        },
    });
    vm.runInContext(script, context);
    await new Promise(resolve => setImmediate(resolve));
    return {
        context, elements, requests, alerts, confirmations,
        setResponse(response) { actionResponse = response; },
    };
}

test('global update box is shown by default and follows the saved preference', async () => {
    const defaults = await loadDashboard();
    const hidden = await loadDashboard({ showGlobalUpdate: false });
    const shown = await loadDashboard({ showGlobalUpdate: true });
    assert.equal(defaults.elements['global-update-panel'].hidden, false);
    assert.equal(hidden.elements['global-update-panel'].hidden, true);
    assert.equal(shown.elements['global-update-panel'].hidden, false);
});

test('default and HUD views show the appropriate stack controls', async () => {
    const { context, elements } = await loadDashboard();
    vm.runInContext(`
        stacks = [
            {id: 1, name: 'running', status: 'Active'},
            {id: 2, name: 'stopped', status: 'Inactive'},
            {id: 3, name: 'deploying', status: 'Deploying'}
        ];
        hudSegmentsBuilt = stacks.length;
        renderStacks();
        renderHud();
    `, context);
    assert.match(elements['stacks-grid'].innerHTML, /changeStackState\(1, 'stop'\)/);
    assert.match(elements['stacks-grid'].innerHTML, /changeStackState\(2, 'start'\)/);
    assert.doesNotMatch(elements['stacks-grid'].innerHTML, /changeStackState\(3,/);
    assert.match(elements['hud-list'].innerHTML, /data-hud-action="0"/);
    assert.match(elements['hud-list'].innerHTML, /data-hud-action="1"/);
    assert.doesNotMatch(elements['hud-list'].innerHTML, /data-hud-action="2"/);
    for (const id of ['stacks-grid', 'hud-list']) {
        assert.match(elements[id].innerHTML, /aria-label="Stop running" title="Stop running"[^>]*><svg/);
        assert.match(elements[id].innerHTML, /aria-label="Stop running"[^]*?<path d="M6 5h4v14H6z M14 5h4v14h-4z"/);
        assert.match(elements[id].innerHTML, /aria-label="Start stopped" title="Start stopped"[^>]*><svg/);
    }
    vm.runInContext("stacks[0].operation = 'stop'; stacks[0].updating = true; renderStacks();", context);
    assert.match(elements['stacks-grid'].innerHTML, /disabled aria-label="Stopping running" title="Stopping running" aria-busy="true"/);
});

test('stopping a stack confirms, sends CSRF, and reports errors', async () => {
    const dashboard = await loadDashboard();
    const { context, requests, alerts, confirmations } = dashboard;
    vm.runInContext("stacks = [{id: 1, name: 'running', status: 'Active'}]; hudSegmentsBuilt = 1", context);
    dashboard.setResponse({
        ok: false,
        async json() { return { error: 'Portainer unavailable' }; },
    });
    await vm.runInContext("changeStackState(1, 'stop')", context);
    assert.match(confirmations[0], /scheduled updates/);
    const request = requests.find(item => item.url === '/api/stacks/1/stop');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['X-CSRF-Token'], 'test-token');
    assert.match(alerts[0], /Portainer unavailable/);
});

test('stack list sorts, filters, and keeps exclusion controls available', async () => {
    const { context, elements, requests } = await loadDashboard();
    vm.runInContext(`
        stacks = [
            {id: 3, name: 'Zulu', status: 'Error', excluded: true, webhook_repositories: ['example/zulu']},
            {id: 1, name: 'alpha', status: 'Active', excluded: false},
            {id: 2, name: 'Beta', status: 'Inactive', excluded: false}
        ];
        renderStacks();
        renderHealth();
    `, context);
    const html = elements['stacks-grid'].innerHTML;
    assert.ok(html.indexOf('alpha') < html.indexOf('Beta'));
    assert.ok(html.indexOf('Beta') < html.indexOf('Zulu'));
    assert.match(html, /aria-label="Include Zulu in global updates"/);
    assert.match(html, /disabled aria-label="Start or stop unavailable for Zulu"/);
    assert.match(elements.legend.innerHTML, /1 error/);
    assert.match(elements.legend.innerHTML, /3 total/);
    vm.runInContext("filter = 'excluded'; renderStacks()", context);
    assert.match(elements['stacks-grid'].innerHTML, /Zulu/);
    assert.doesNotMatch(elements['stacks-grid'].innerHTML, /alpha|Beta/);
    vm.runInContext('hudSegmentsBuilt = stacks.length', context);
    await vm.runInContext('setStackExcluded(3, false)', context);
    const request = requests.find(item => item.url === '/api/stack-settings');
    assert.equal(request.options.headers['X-CSRF-Token'], 'test-token');
    assert.deepEqual(JSON.parse(request.options.body), { stack_id: 3, excluded: false });
    assert.match(elements['stacks-grid'].innerHTML, /No stacks match/);
});

test('inclusion switches reflect and update exclusions in both views', async () => {
    const { context, elements, requests } = await loadDashboard();
    vm.runInContext(`
        stacks = [
            {id: 1, name: 'included', status: 'Active', excluded: false},
            {id: 2, name: 'skipped', status: 'Inactive', excluded: true}
        ];
        hudSegmentsBuilt = stacks.length;
        renderStacks();
        renderHud();
    `, context);
    const list = elements['stacks-grid'].innerHTML;
    assert.match(list, /type="checkbox" checked onchange="setStackExcluded\(1, !this.checked\)"/);
    assert.match(list, /type="checkbox"\s+onchange="setStackExcluded\(2, !this.checked\)"/);
    const hud = elements['hud-list'].innerHTML;
    assert.match(hud, /type="checkbox" checked data-hud-include="0"/);
    assert.match(hud, /type="checkbox"\s+data-hud-include="1"/);

    const checkbox = { dataset: { hudInclude: '0' }, checked: false };
    elements['hud-list'].listeners.change({ target: { closest: () => checkbox } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(JSON.parse(requests.at(-1).options.body), { stack_id: 1, excluded: true });

    checkbox.checked = true;
    elements['hud-list'].listeners.change({ target: { closest: () => checkbox } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(JSON.parse(requests.at(-1).options.body), { stack_id: 1, excluded: false });
});

test('per-stack inclusion and its switches follow their separate preferences', async () => {
    const hidden = await loadDashboard({ showGlobalInclusion: false, showSkip: true });
    vm.runInContext(`
        stacks = [{id: 1, name: 'example', status: 'Active', excluded: true}];
        hudSegmentsBuilt = stacks.length;
        renderStacks();
        renderHud();
    `, hidden.context);
    assert.equal(hidden.elements['stacks-panel'].dataset.showGlobalInclusion, 'false');
    assert.doesNotMatch(hidden.elements['stacks-grid'].innerHTML, /global-setting|Include example/);
    assert.doesNotMatch(hidden.elements['hud-list'].innerHTML, /data-hud-include|skipped/);

    const readOnly = await loadDashboard({ showGlobalInclusion: true, showSkip: false });
    vm.runInContext(`
        stacks = [{id: 1, name: 'example', status: 'Active', excluded: true}];
        hudSegmentsBuilt = stacks.length;
        renderStacks();
        renderHud();
    `, readOnly.context);
    assert.equal(readOnly.elements['stacks-panel'].dataset.showGlobalInclusion, 'true');
    assert.match(readOnly.elements['stacks-grid'].innerHTML, /Skipped/);
    assert.doesNotMatch(readOnly.elements['stacks-grid'].innerHTML, /Include example/);
    assert.doesNotMatch(readOnly.elements['hud-list'].innerHTML, /data-hud-include/);
});

test('stack summary counts all statuses, including stacks outside the current filter', async () => {
    const { context, elements } = await loadDashboard();
    vm.runInContext(`
        stacks = [
            {name: 'one', status: 'Active'},
            {name: 'two', status: 'Inactive'},
            {name: 'three', status: 'Error'},
            {name: 'four', status: 'Deploying'}
        ];
        filter = 'running';
        renderHealth();
    `, context);
    assert.match(elements.health.innerHTML, /class="running" style="width:25%"/);
    assert.match(elements.health.innerHTML, /class="stopped" style="width:25%"/);
    assert.match(elements.health.innerHTML, /class="error" style="width:25%"/);
    assert.match(elements.legend.innerHTML, /1 other/);
    assert.match(elements.legend.innerHTML, /4 total/);
});
