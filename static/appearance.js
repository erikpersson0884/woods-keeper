(function () {
    const root = document.documentElement;
    const themeSelect = document.getElementById('theme-select');
    const styleSelect = document.getElementById('style-select');
    const layoutChoices = document.querySelectorAll('input[name="stack-layout"]');

    function applyTheme(theme) {
        root.dataset.theme = theme;
        localStorage.setItem('woods-keeper-theme', theme);
        if (themeSelect) themeSelect.value = theme;
    }

    function applyStyle(style) {
        root.dataset.style = style;
        localStorage.setItem('woods-keeper-style', style);
        if (styleSelect) styleSelect.value = style;
    }

    function applyLayout(layout) {
        layout = layout === 'grid' ? 'grid' : 'list';
        root.dataset.stackLayout = layout;
        localStorage.setItem('woods-keeper-stack-layout', layout);
        layoutChoices.forEach(choice => { choice.checked = choice.value === layout; });
    }

    applyTheme(localStorage.getItem('woods-keeper-theme') || 'light');
    applyStyle(localStorage.getItem('woods-keeper-style') || 'default');
    applyLayout(localStorage.getItem('woods-keeper-stack-layout'));

    if (themeSelect) themeSelect.addEventListener('change', () => applyTheme(themeSelect.value));
    if (styleSelect) styleSelect.addEventListener('change', () => applyStyle(styleSelect.value));
    layoutChoices.forEach(choice => {
        choice.addEventListener('change', () => {
            if (choice.checked) applyLayout(choice.value);
        });
    });
})();
