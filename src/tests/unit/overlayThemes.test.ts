import assert from 'assert';
import fs from 'fs';
import path from 'path';

describe('overlay themes', () => {
    const overlaysDir = path.join(process.cwd(), 'frontend', 'public', 'overlays');
    const dashboardPath = path.join(process.cwd(), 'frontend', 'views', 'user-dashboard.ejs');
    const dashboardHtml = fs.readFileSync(dashboardPath, 'utf8');

    it('exposes clean dark overlay options in the user dashboard', () => {
        [
            '<option value="dark">Dark Rail</option>',
            '<option value="dark-slim">Dark Rail Slim</option>',
            '<option value="clean-rank">Clean Rank</option>',
            '<option value="rank-focus">Rank Focus</option>'
        ].forEach((expectedMarkup) => {
            assert.ok(
                dashboardHtml.includes(expectedMarkup),
                `Expected dashboard theme selector to include ${expectedMarkup}`
            );
        });
    });

    it('ships dark overlay files with the standard overlay endpoints', () => {
        ['dark.html', 'dark-slim.html', 'rank-focus.html', 'clean-rank.html'].forEach((fileName) => {
            const html = fs.readFileSync(path.join(overlaysDir, fileName), 'utf8');

            assert.ok(html.includes('/api/overlay/data/${TOKEN}'), `${fileName} should fetch overlay data`);
            assert.ok(html.includes('/api/overlay/config/${TOKEN}'), `${fileName} should fetch overlay config`);
            assert.ok(html.includes('IS_PREVIEW'), `${fileName} should support preview mode`);
            assert.ok(html.includes('applyVisibility'), `${fileName} should support field visibility`);
        });
    });

    it('exposes Clean Rank with a token-free sample preview and rank artwork', () => {
        const reactApi = fs.readFileSync(path.join(process.cwd(), 'frontend-react/src/api/overlay.ts'), 'utf8');
        const dashboard = fs.readFileSync(path.join(process.cwd(), 'frontend-react/src/features/dashboard/Overlays.tsx'), 'utf8');
        const widget = fs.readFileSync(path.join(overlaysDir, 'clean-rank.html'), 'utf8');
        assert.ok(reactApi.includes("value: 'clean-rank'"));
        assert.ok(dashboard.includes("'/overlays/clean-rank.html?preview=true'"));
        assert.ok(widget.includes('IS_PREVIEW ? sample : read('));
        assert.ok(widget.includes('League_Ruby.png'));
        assert.ok(widget.includes('name="referrer" content="no-referrer"'));
        const fonts = [...widget.matchAll(/url\("(fonts\/[^"]+\.woff2)"\)/g)];
        assert.ok(fonts.length > 0);
        for (const [, file] of fonts) assert.ok(fs.existsSync(path.join(overlaysDir, file)));
        for (const field of ['hideName', 'hideRank', 'hideScore', 'hideSession']) {
            assert.ok(widget.includes('visibility.' + field));
        }
    });

    it('renders the rank focus theme with an oversized rank icon integrated into the rail', () => {
        const html = fs.readFileSync(path.join(overlaysDir, 'rank-focus.html'), 'utf8');

        assert.ok(html.includes('class="rank-emblem"'), 'rank-focus should include a dedicated emblem surface');
        assert.ok(html.includes('id="rank-icon"'), 'rank-focus should render the standard rank icon');
        assert.ok(html.includes('linear-gradient(90deg'), 'rank-focus should blend the icon surface into the rail');
    });

    it('keeps the rank focus icon free of any background plate', () => {
        const html = fs.readFileSync(path.join(overlaysDir, 'rank-focus.html'), 'utf8');
        const emblemBlock = html.match(/\.rank-emblem\s*\{[\s\S]*?\n    \}/)?.[0] || '';
        const blendBlock = html.match(/\.rank-emblem::after\s*\{[\s\S]*?\n    \}/)?.[0] || '';

        assert.ok(!emblemBlock.includes('var(--accent-rgb)'), 'rank emblem background should not use accent color washes');
        assert.ok(emblemBlock.includes('background: transparent;'), 'rank emblem should not render a visible background');
        assert.ok(emblemBlock.includes('box-shadow: none;'), 'rank emblem should not render a shadow plate');
        assert.ok(blendBlock.includes('display: none;'), 'rank emblem should not render a blend strip behind the icon');
    });

    it('uses a transparent rail feather to blend into the rank icon', () => {
        const html = fs.readFileSync(path.join(overlaysDir, 'rank-focus.html'), 'utf8');
        const railBlendBlock = html.match(/\.stats-rail::before\s*\{[\s\S]*?\n    \}/)?.[0] || '';

        assert.ok(railBlendBlock.includes('left: -24px;'), 'rail blend should extend toward the rank icon');
        assert.ok(railBlendBlock.includes('linear-gradient(90deg, transparent'), 'rail blend should feather in from transparent');
        assert.ok(railBlendBlock.includes('z-index: -1;'), 'rail blend should sit below the icon layer');
    });

    it('animates rank focus session gains with a clean directional gain state', () => {
        const html = fs.readFileSync(path.join(overlaysDir, 'rank-focus.html'), 'utf8');

        assert.ok(html.includes('@keyframes sessionGain'), 'rank-focus should define a dedicated gain animation');
        assert.ok(html.includes('.session-gain'), 'rank-focus should expose a session gain animation class');
        assert.ok(html.includes('let prevSessionChange = null;'), 'rank-focus should track previous session change');
        assert.ok(html.includes("sessEl.classList.add('session-gain');"), 'rank-focus should apply gain animation only for increases');
        assert.ok(html.includes('change > prevSessionChange'), 'rank-focus should detect upward session movement');
    });

    it('does not expose World Tour controls or sample stats in frontend views', () => {
        const indexHtml = fs.readFileSync(path.join(process.cwd(), 'frontend', 'views', 'index.html'), 'utf8');
        const legacyOverlayHtml = fs.readFileSync(path.join(overlaysDir, 'overlay.html'), 'utf8');

        [
            ['dashboard', dashboardHtml],
            ['landing page', indexHtml],
            ['legacy overlay', legacyOverlayHtml],
        ].forEach(([label, html]) => {
            assert.ok(!html.includes('Hide WT Rank'), `${label} should not expose a WT visibility toggle`);
            assert.ok(!html.includes('check-hide-wt'), `${label} should not reference the WT checkbox`);
            assert.ok(!html.includes('hideWT'), `${label} should not persist WT visibility settings`);
            assert.ok(!html.includes('WT #'), `${label} should not show WT sample stats`);
            assert.ok(!html.includes('Update WT Rank'), `${label} should not include stale WT update code comments`);
        });
    });
});
