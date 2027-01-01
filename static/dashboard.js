    let stacks = [], filter = 'all', query = '', currentData = {};
    let hudFilter = 'all', hudHighlight = -1, hudSegmentsBuilt = 0;
    const pendingStackActions = new Set();
    let logLevel = 'normal';
    const $ = id => document.getElementById(id);
    const escapeHtml = value => String(value).replace(/[&<>"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[char]));
    const logLevelRank = { debug: 0, info: 1, normal: 2, bare: 3 };
    const getLogLevel = line => {
        const text = String(line).toLowerCase();
        if (text.includes('--- update started:') || text.includes('redeploying stack') || text.includes('stack ') && (text.includes(' redeployed') || / (start|stop) (completed|simulated)/.test(text))) return 'bare';
        if (text.includes('webhook received') || text.includes('pull failed') || text.includes('portainer') || text.includes('execution error') || text.includes('update process') || text.includes('not found') || text.includes('no endpoint') || text.includes('already in progress') || text.includes(' failed:')) return 'normal';
        if (text.includes('update found') || text.includes('skipping') || text.includes('duplicate') || text.includes('not mapped') || text.includes('unsupported event') || text.includes('not a container') || text.includes('no stack-managed') || text.includes('webhook accepted')) return 'info';
        return 'debug';
    };
    const logClass = line => {
        const text = String(line).toLowerCase();
        if (text.includes('--- update started:')) return 'log-run';
        if (getLogLevel(line) === 'normal') return 'log-error';
        if (getLogLevel(line) === 'info') return 'log-warn';
        if (text.includes('success') || text.includes('updated') || text.includes('redeploying') || / (start|stop) (completed|simulated)/.test(text)) return 'log-success';
        if (text.startsWith('{') || text.startsWith('}') || text.startsWith('"')) return 'log-json';
        return 'log-info';
    };
    const renderLogs = (element, logs) => {
        const visibleLogs = logs.filter(line => logLevelRank[getLogLevel(line)] >= logLevelRank[logLevel]);
        element.innerHTML = visibleLogs.length
            ? visibleLogs.map(line => `<span class="log-line ${logClass(line)}">${escapeHtml(line)}</span>`).join('')
            : '<span class="log-empty">No logs available yet.</span>';
        element.scrollTop = element.scrollHeight;
    };
    const renderAllLogs = () => {
        renderLogs($('logs-container'), currentData.logs || []);
        renderLogs($('hud-logs'), currentData.logs || []);
    };
    const intervalText = { '15m':'15 minutes', '1h':'1 hour', '6h':'6 hours', 'daily':'day' };

    function hudArc(radius, start, end) {
        const point = angle => [
            200 + radius * Math.cos(angle * Math.PI / 180),
            200 + radius * Math.sin(angle * Math.PI / 180)
        ];
        const [x0, y0] = point(start);
        const [x1, y1] = point(end);
        return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${radius} ${radius} 0 ${end - start > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
    }

    function buildHudSegments() {
        if (hudSegmentsBuilt === stacks.length) return;
        const group = $('hud-segments');
        group.innerHTML = '';
        const step = 360 / Math.max(stacks.length, 1);
        stacks.forEach((stack, index) => {
            const segment = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            segment.setAttribute('d', hudArc(172, -90 + index * step + 2, -90 + (index + 1) * step - 2));
            segment.setAttribute('tabindex', '0');
            segment.setAttribute('role', 'button');
            segment.setAttribute('aria-label', `Update ${stack.name}`);
            segment.dataset.index = index;
            segment.addEventListener('mouseenter', () => highlightHudStack(index));
            segment.addEventListener('focus', () => highlightHudStack(index));
            segment.addEventListener('mouseleave', () => highlightHudStack(-1));
            segment.addEventListener('blur', () => highlightHudStack(-1));
            segment.addEventListener('click', () => triggerHudStackUpdate(stack));
            segment.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    triggerHudStackUpdate(stack);
                }
            });
            group.appendChild(segment);
        });
        hudSegmentsBuilt = stacks.length;
    }

    function highlightHudStack(index) {
        hudHighlight = index;
        document.querySelectorAll('.hud-dashboard .seg').forEach((segment, segmentIndex) => {
            segment.classList.toggle('hl', segmentIndex === index);
        });
        document.querySelectorAll('.hud-dashboard .mod').forEach(module => {
            module.classList.toggle('hl', Number(module.dataset.index) === index);
        });
        paintHudCore();
    }

    function paintHudCore() {
        const button = $('hud-run-all');
        if (currentData.is_running) {
            button.innerHTML = '<span>SCANNING</span><small>Update in progress</small>';
        } else if (hudHighlight >= 0 && stacks[hudHighlight]) {
            const stack = stacks[hudHighlight];
            button.innerHTML = `<span class="nm">${escapeHtml(stack.name)}</span><small>${stack.status === 'Active' ? 'online' : 'offline'}${stack.excluded && showPref('showGlobalInclusion') ? ' · skipped' : ''}<br>click to update</small>`;
        } else {
            button.innerHTML = '<span>ENGAGE</span><small>Check and update<br>all stacks</small>';
        }
    }

    function renderHud() {
        buildHudSegments();
        const showGlobalInclusion = showPref('showGlobalInclusion');
        const running = stacks.filter(stack => stack.status === 'Active').length;
        $('hud-running').innerText = running;
        $('hud-stopped').innerText = stacks.filter(stack => stack.status === 'Inactive').length;
        $('hud-last-run').innerText = currentData.last_run || 'Never';
        $('hud-result').innerText = currentData.status || 'Idle';
        $('hud-result').className = `mono ${currentData.is_running ? 'warn' : 'ok'}`;
        $('hud-portainer-status').innerText = currentData.mock_mode ? 'MOCK MODE' : currentData.portainer_connected ? 'ONLINE' : 'OFFLINE';
        $('hud-portainer-status').className = currentData.portainer_connected ? 'ok' : 'bad';

        const schedule = currentData.schedule || { enabled:false, interval:'1h' };
        const intervalText = { '15m':'15 minutes', '1h':'1 hour', '6h':'6 hours', daily:'day' };
        $('hud-schedule-enabled').checked = schedule.enabled;
        $('hud-schedule-interval').value = schedule.interval;
        $('hud-schedule-interval').disabled = !schedule.enabled;
        $('hud-next-run').innerText = schedule.enabled ? `Every ${intervalText[schedule.interval]}` : 'Not scheduled';

        document.querySelectorAll('#hud-segments .seg').forEach((segment, index) => {
            const stack = stacks[index];
            segment.setAttribute('class', `seg ${stack.status === 'Active' ? 'run' : 'stop'}${stack.excluded && showGlobalInclusion ? ' skip' : ''}${stack.updating ? ' busy' : ''}${index === hudHighlight ? ' hl' : ''}`);
        });
        const visible = stacks.map((stack, index) => [stack, index]).filter(([stack]) =>
            hudFilter === 'all' || (hudFilter === 'running' ? stack.status === 'Active' : stack.status === 'Inactive')
        );
        $('hud-list').innerHTML = visible.map(([stack, index]) =>
            `<div class="mod${stack.status === 'Active' ? '' : ' stopped'}${stack.excluded && showGlobalInclusion ? ' skipped' : ''}${index === hudHighlight ? ' hl' : ''}" data-index="${index}">
                <span class="led"></span><span class="n">${escapeHtml(stack.name)}</span>
                ${showGlobalInclusion && showPref('showSkip') ? `<label class="sk switch" title="Include in global updates"><span>INCLUDE</span><input type="checkbox" ${stack.excluded ? '' : 'checked'} data-hud-include="${index}" aria-label="Include ${escapeHtml(stack.name)} in global updates"><i></i></label>` : ''}
                <div class="stack-actions">
                    <button class="btn" data-hud-update="${index}" ${stack.updating || pendingStackActions.has(stack.id) ? 'disabled' : ''}>${stack.updating && !stack.operation ? '...' : 'UPDATE'}</button>
                    ${stackStateButton(stack, index, true)}
                </div>
            </div>`
        ).join('');
        renderLogs($('hud-logs'), currentData.logs || []);
        paintHudCore();
    }

    async function triggerHudStackUpdate(stack) {
        if (stack.excluded && !confirm('This stack is excluded from global updates. Are you sure you want to update it now?')) return;
        await triggerUpdate(stack.id);
    }

    function showPref(name) {
        try {
            const prefs = JSON.parse(localStorage.getItem('dashboardPrefs') || '{}');
            return prefs[name] !== false;
        } catch (error) {
            return true;
        }
    }

    $('global-update-panel').hidden = !showPref('showGlobalUpdate');

    function stackStateButton(stack, identifier, hud = false) {
        if (stack.status !== 'Active' && stack.status !== 'Inactive') {
            if (hud) return '';
            const label = `Start or stop unavailable for ${stack.name}`;
            return `<button class="ghost stack-state-action" disabled aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z"></path></svg></button>`;
        }
        const action = stack.status === 'Active' ? 'stop' : 'start';
        const inProgress = stack.operation || (pendingStackActions.has(stack.id) ? action : null);
        const busy = stack.updating || inProgress;
        const label = inProgress ? `${inProgress === 'start' ? 'Starting' : 'Stopping'} ${stack.name}` : `${action === 'start' ? 'Start' : 'Stop'} ${stack.name}`;
        const handler = hud ? `data-hud-action="${identifier}"` : `onclick="changeStackState(${stack.id}, '${action}')"`;
        const icon = action === 'start' ? 'M8 5v14l11-7z' : 'M6 5h4v14H6z M14 5h4v14h-4z';
        return `<button class="${hud ? 'btn' : 'ghost'} stack-state-action" ${handler} ${busy ? 'disabled' : ''} aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"${inProgress ? ' aria-busy="true"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${icon}"></path></svg></button>`;
    }

    function renderHealth() {
        const running = stacks.filter(s => s.status === 'Active').length;
        const stopped = stacks.filter(s => s.status === 'Inactive').length;
        const error = stacks.filter(s => s.status === 'Error').length;
        const other = stacks.length - running - stopped - error;
        const total = stacks.length || 1;
        $('health').innerHTML =
            `<b class="running" style="width:${running / total * 100}%"></b>` +
            `<b class="stopped" style="width:${stopped / total * 100}%"></b>` +
            `<b class="error" style="width:${error / total * 100}%"></b>`;
        $('legend').innerHTML =
            `<span><i></i>${running} running</span>` +
            `<span><i class="stopped"></i>${stopped} stopped</span>` +
            `<span><i class="error"></i>${error} error</span>` +
            (other ? `<span>${other} other</span>` : '') +
            `<span>${stacks.length} total</span>`;
    }

    function renderStacks() {
        const showGlobalInclusion = showPref('showGlobalInclusion');
        $('stacks-panel').dataset.showGlobalInclusion = String(showGlobalInclusion);
        const visible = stacks
            .filter(s => {
                if (filter === 'running') return s.status === 'Active';
                if (filter === 'stopped') return s.status === 'Inactive';
                if (filter === 'error') return s.status === 'Error';
                if (filter === 'excluded') return s.excluded;
                return true;
            })
            .filter(s => {
                const repositoryText = (s.webhook_repositories || []).join(' ');
                return String(s.name).toLowerCase().includes(query) ||
                    repositoryText.toLowerCase().includes(query);
            })
            .slice()
            .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, {sensitivity:'base'}));
        $('stacks-grid').innerHTML = visible.length ? visible.map(s => `
            <article class="stack-card ${s.status === 'Active' ? '' : s.status === 'Inactive' ? 'stopped' : s.status === 'Error' ? 'error' : 'deploying'} ${s.excluded ? 'skipped' : ''}">
                <div class="stack-info">
                    <h3><span class="dot"></span>${escapeHtml(s.name)}</h3>
                    <div class="state">${s.status === 'Active' ? 'Running' : s.status === 'Inactive' ? 'Stopped' : s.status === 'Error' ? 'Error' : escapeHtml(s.status)}</div>
                </div>
                ${showPref('showWebhooks') ? `<div class="webhook-setting"><code>${escapeHtml((s.webhook_repositories || []).join(', ') || 'No repository detected')}</code></div>` : '<div class="webhook-setting"></div>'}
                ${showGlobalInclusion ? `<div class="global-setting ${s.excluded ? 'skipped' : 'included'}">
                    <span>${s.excluded ? 'Skipped' : 'Included'}</span>
                    ${showPref('showSkip') ? `<label class="switch" title="Include in global updates"><input type="checkbox" ${s.excluded ? '' : 'checked'} onchange="setStackExcluded(${s.id}, !this.checked)" aria-label="Include ${escapeHtml(s.name)} in global updates"><i></i></label>` : ''}
                </div>` : ''}
                <div class="stack-actions">
                    <button class="ghost" onclick="triggerStackUpdate(${s.id}, ${s.excluded})" ${s.updating || pendingStackActions.has(s.id) ? 'disabled' : ''}>${s.updating && !s.operation ? 'Updating...' : 'Update'}</button>
                    ${stackStateButton(s, s.id)}
                </div>
            </article>
        `).join('') : '<div class="empty">No stacks match your search. Clear the search or switch the filter to All.</div>';
    }

    function render() {
        renderHealth();
        renderStacks();
        const schedule = currentData.schedule || { enabled:false, interval:'1h' };
        $('schedule-enabled').checked = schedule.enabled;
        $('schedule-interval').value = schedule.interval;
        $('schedule-status').innerText = schedule.enabled
            ? `Schedule: On · ${intervalText[schedule.interval]}`
            : `Schedule: Off · ${intervalText[schedule.interval]}`;
        $('next-run').innerText = schedule.enabled ? `Every ${intervalText[schedule.interval]}` : 'Not scheduled';
    }

    async function fetchData() {
        try {
            const response = await fetch('/api/data');
            currentData = await response.json();
            stacks = currentData.stacks || [];
            $('portainer-status').innerText = currentData.mock_mode ? 'Mock mode — simulated data and updates' : currentData.portainer_connected ? 'Connected to Portainer' : currentData.portainer_error;
            $('connection-dot').className = `dot${currentData.portainer_connected ? '' : ' off'}`;
            $('last-run').innerText = currentData.last_run || 'Never';
            const badge = $('status-badge');
            badge.innerText = currentData.status || 'Idle';
            badge.className = `badge${currentData.is_running ? ' busy' : ''}`;
            $('global-update-btn').disabled = currentData.is_running;
            $('global-update-btn').innerText = currentData.is_running ? 'Updating...' : 'Check & Update All';
            renderLogs($('logs-container'), currentData.logs || []);
            render();
            renderHud();
        } catch (error) {
            console.error('Failed to fetch dashboard data', error);
        }
    }

    async function triggerUpdate(stackId = null) {
        if (stackId === null) $('global-update-btn').disabled = true;
        await fetch('/api/update', { method:'POST', headers:{'Content-Type':'application/json', 'X-CSRF-Token':csrfToken}, body:JSON.stringify({stack_id:stackId}) });
        setTimeout(fetchData, 1000);
    }

    async function triggerStackUpdate(stackId, excluded) {
        if (excluded && !confirm('This stack is excluded from global updates. Are you sure you want to pull new images and update it now?')) return;
        await triggerUpdate(stackId);
    }

    async function changeStackState(stackId, action) {
        const stack = stacks.find(item => item.id === stackId);
        if (!stack || pendingStackActions.has(stackId)) return;
        if (action === 'stop' && !confirm(`Stop ${stack.name}? Updates, including scheduled updates, may start it again.`)) return;
        pendingStackActions.add(stackId);
        renderStacks();
        renderHud();
        try {
            const response = await fetch(`/api/stacks/${stackId}/${action}`, {
                method:'POST',
                headers:{'X-CSRF-Token':csrfToken},
            });
            if (!response.ok) {
                const data = await response.json();
                throw new Error(data.error || `HTTP ${response.status}`);
            }
        } catch (error) {
            alert(`Could not ${action} ${stack.name}: ${error.message}`);
        } finally {
            pendingStackActions.delete(stackId);
            await fetchData();
        }
    }

    async function setStackExcluded(stackId, excluded) {
        const response = await fetch('/api/stack-settings', { method:'POST', headers:{'Content-Type':'application/json', 'X-CSRF-Token':csrfToken}, body:JSON.stringify({stack_id:stackId, excluded}) });
        if (!response.ok) { alert('Could not save the stack update setting.'); fetchData(); }
        else { const stack = stacks.find(s => s.id === stackId); if (stack) stack.excluded = excluded; renderStacks(); renderHud(); }
    }

    async function saveSchedule() {
        const enabled = $('schedule-enabled').checked;
        const interval = $('schedule-interval').value;
        const response = await fetch('/api/schedule', { method:'POST', headers:{'Content-Type':'application/json', 'X-CSRF-Token':csrfToken}, body:JSON.stringify({enabled, interval}) });
        if (response.ok) { currentData.schedule = await response.json(); render(); }
        else { alert('Could not save the schedule.'); fetchData(); }
    }

    $('stack-search').oninput = event => { query = event.target.value.trim().toLowerCase(); renderStacks(); };
    document.querySelectorAll('[data-filter]').forEach(button => button.onclick = () => {
        filter = button.dataset.filter;
        document.querySelectorAll('[data-filter]').forEach(item => item.setAttribute('aria-pressed', item === button));
        renderStacks();
    });
    if ($('schedule-button')) {
        $('schedule-button').onclick = () => {
            const menu = $('schedule-menu');
            const open = menu.hidden;
            menu.hidden = !open;
            $('schedule-button').setAttribute('aria-expanded', String(open));
        };
    }
    async function clearLogs() {
        const response = await fetch('/api/logs', {
            method:'DELETE',
            headers:{'X-CSRF-Token':csrfToken}
        });
        if (response.ok) {
            currentData.logs = [];
            renderAllLogs();
        } else {
            alert('Could not clear logs.');
        }
    }

    $('clear-logs').onclick = clearLogs;
    $('hud-clear-logs').onclick = clearLogs;
    document.querySelectorAll('[data-log-level]').forEach(select => {
        select.value = logLevel;
        select.onchange = event => {
            logLevel = event.target.value;
            document.querySelectorAll('[data-log-level]').forEach(item => {
                item.value = logLevel;
            });
            renderAllLogs();
        };
    });
    $('hud-run-all').onclick = () => {
        if (hudHighlight >= 0 && stacks[hudHighlight]) triggerHudStackUpdate(stacks[hudHighlight]);
        else triggerUpdate();
    };
    $('hud-filters').onclick = event => {
        const button = event.target.closest('[data-hud-filter]');
        if (!button) return;
        hudFilter = button.dataset.hudFilter;
        document.querySelectorAll('[data-hud-filter]').forEach(item => {
            item.setAttribute('aria-pressed', item === button);
        });
        renderHud();
    };
    $('hud-list').addEventListener('click', event => {
        const button = event.target.closest('[data-hud-update]');
        if (button) triggerHudStackUpdate(stacks[Number(button.dataset.hudUpdate)]);
        const actionButton = event.target.closest('[data-hud-action]');
        if (actionButton) {
            const stack = stacks[Number(actionButton.dataset.hudAction)];
            changeStackState(stack.id, stack.status === 'Active' ? 'stop' : 'start');
        }
    });
    $('hud-list').addEventListener('change', event => {
        const checkbox = event.target.closest('[data-hud-include]');
        if (checkbox) setStackExcluded(stacks[Number(checkbox.dataset.hudInclude)].id, !checkbox.checked);
    });
    $('hud-list').addEventListener('mouseover', event => {
        const module = event.target.closest('.mod');
        if (module) highlightHudStack(Number(module.dataset.index));
    });
    $('hud-list').addEventListener('mouseleave', () => highlightHudStack(-1));
    $('hud-schedule-enabled').onchange = saveSchedule;
    $('hud-schedule-interval').onchange = saveSchedule;
    const updateClock = () => {
        $('clock').innerText = new Date().toLocaleTimeString('sv-SE', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
            timeZone: 'Europe/Stockholm'
        });
    };
    setInterval(updateClock, 1000);
    updateClock();
    setInterval(fetchData, 4000);
    fetchData();
