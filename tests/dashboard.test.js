const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '..', 'static', 'dashboard.js'), 'utf8');

async function loadDashboard() {
    const elements = {};
    const requests = [];
    const alerts = [];
    const confirmations = [];
    let actionResponse = { ok: true };
    const context = vm.createContext({
        document: {
            getElementById(id) {
                if (!elements[id]) elements[id] = { addEventListener() {} };
                return elements[id];
            },
            querySelectorAll() { return []; },
        },
        localStorage: { getItem() { return null; } },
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
