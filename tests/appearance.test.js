const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const appearance = fs.readFileSync(path.join(root, 'static', 'appearance.js'), 'utf8');
const login = fs.readFileSync(path.join(root, 'templates', 'login.html'), 'utf8');
const settingsPage = fs.readFileSync(path.join(root, 'templates', 'settings.html'), 'utf8');

function loadAppearance(storage, withSettings = false) {
    const documentElement = { dataset: {} };
    const selects = {};
    if (withSettings) {
        for (const id of ['theme-select', 'style-select', 'layout-select']) {
            selects[id] = {
                addEventListener(event, callback) { this[event] = callback; },
            };
        }
    }
    vm.runInNewContext(appearance, {
        document: {
            documentElement,
            getElementById: id => selects[id] || null,
        },
        localStorage: {
            getItem: key => storage[key] ?? null,
            setItem: (key, value) => { storage[key] = value; },
        },
    });

    return { documentElement, selects };
}

test('stack layout defaults to list and preserves the selected grid layout', () => {
    const storage = {};
    const settings = loadAppearance(storage, true);
    assert.equal(settings.documentElement.dataset.stackLayout, 'list');
    assert.equal(settings.selects['layout-select'].value, 'list');

    settings.selects['layout-select'].value = 'grid';
    settings.selects['layout-select'].change();
    assert.equal(storage['woods-keeper-stack-layout'], 'grid');
    assert.equal(loadAppearance(storage).documentElement.dataset.stackLayout, 'grid');

    const reopenedSettings = loadAppearance(storage, true);
    reopenedSettings.selects['layout-select'].value = 'list';
    reopenedSettings.selects['layout-select'].change();
    assert.equal(loadAppearance(storage).documentElement.dataset.stackLayout, 'list');

    storage['woods-keeper-stack-layout'] = 'invalid';
    assert.equal(loadAppearance(storage).documentElement.dataset.stackLayout, 'list');
});

test('theme persists from settings to sign-in and back to the dashboard', () => {
    const storage = { 'woods-keeper-style': 'hud' };
    const settings = loadAppearance(storage, true);
    assert.equal(settings.documentElement.dataset.theme, 'light');
    settings.selects['theme-select'].value = 'dark';
    settings.selects['theme-select'].change();
    assert.equal(storage['woods-keeper-theme'], 'dark');

    assert.match(login, /filename='appearance\.js'/);
    assert.match(login, /:root\[data-theme="dark"\]/);
    const signIn = loadAppearance(storage);
    assert.equal(signIn.documentElement.dataset.theme, 'dark');
    const dashboard = loadAppearance(storage);
    assert.equal(dashboard.documentElement.dataset.theme, 'dark');
    assert.equal(dashboard.documentElement.dataset.style, 'hud');

    settings.selects['theme-select'].value = 'light';
    settings.selects['theme-select'].change();
    assert.equal(loadAppearance(storage).documentElement.dataset.theme, 'light');
});

test('settings content toggles preserve preferences in the browser', () => {
    const storage = { dashboardPrefs: JSON.stringify({ showWebhooks: false }) };
    const inputs = ['showWebhooks', 'showSkip'].map(pref => ({
        dataset: { pref },
        addEventListener(event, callback) { this[event] = callback; },
    }));
    const script = settingsPage.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
    vm.runInNewContext(script, {
        document: { querySelectorAll: () => inputs },
        localStorage: {
            getItem: key => storage[key] ?? null,
            setItem: (key, value) => { storage[key] = value; },
        },
    });

    assert.equal(inputs[0].checked, false);
    assert.equal(inputs[1].checked, true);
    inputs[1].checked = false;
    inputs[1].change();
    assert.deepEqual(JSON.parse(storage.dashboardPrefs), { showWebhooks: false, showSkip: false });
});
