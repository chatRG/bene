/**
 * Motion verification.
 *
 * This suite asserts the motion system itself, not a picture of it: computed
 * durations, delays, fill modes, transition properties and the real lifecycle
 * of sheets and toasts. Everything is read from `getComputedStyle` or from the
 * DOM after an actual interaction, so a stylesheet regression fails here even
 * when a screenshot would still look plausible.
 *
 * The app is booted on the shared fixture, the same one the screenshot and
 * end-to-end scripts use, through the same native health bridge. No app source
 * is touched.
 *
 * Usage: BASE_URL=http://127.0.0.1:5177 bun scripts/e2e-motion.mjs
 */
import { chromium } from 'playwright';
import { seed } from './fixture.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:5173';

const HEALTH_BRIDGE = () => {
  window.__healthCalls = [];
  window.CapacitorCustomPlatform = { name: 'ios' };
  const methods = ['isAvailable', 'requestAuthorization', 'checkAuthorization', 'readSamples', 'queryWorkouts', 'queryAggregated'];
  window.Capacitor = {
    PluginHeaders: [{ name: 'Health', methods: methods.map((name) => ({ name, rtype: 'promise' })) }],
    nativePromise: async (_plugin, method, options = {}) => {
      window.__healthCalls.push({ method, options });
      if (method === 'isAvailable') return { available: true };
      if (method === 'checkAuthorization' || method === 'requestAuthorization') {
        return { readAuthorized: options.read ?? [], readDenied: [] };
      }
      if (method === 'queryWorkouts') return { workouts: [] };
      return { samples: [] };
    },
  };
};

const results = [];
const check = (name, ok, detail = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));

await page.addInitScript(HEALTH_BRIDGE);
await page.goto(BASE, { waitUntil: 'networkidle' });
const fx = await seed(page);
const today = fx.dayOrder[fx.dayOrder.length - 1];

// The fixture leaves Nutrition hidden. Turning the tab on through the settings
// UI gives Home its full eight-card stack without reaching into app state, so
// the eighth stagger step can be measured instead of assumed.
await page.goto(`${BASE}/#/settings/general`, { waitUntil: 'networkidle' });
await page.waitForTimeout(300);
const nutritionSwitch = page.locator('button[aria-label="Calorie and macro tracking"]');
check('nutrition tab is present in settings', (await nutritionSwitch.count()) === 1);
if ((await nutritionSwitch.count()) === 1 && !(await nutritionSwitch.evaluate((el) => el.classList.contains('switch--on')))) {
  await nutritionSwitch.click();
}
await page.goto(`${BASE}/#/`, { waitUntil: 'networkidle' });
await page.waitForTimeout(300);

/* ---------------- 1. Tokens and the stagger staircase ---------------- */

const tokens = await page.evaluate(() => {
  const cs = getComputedStyle(document.documentElement);
  return { durEnter: cs.getPropertyValue('--dur-enter').trim(), staggerStep: cs.getPropertyValue('--stagger-step').trim() };
});
check('token --dur-enter is 220ms', tokens.durEnter === '220ms', tokens.durEnter || '(missing)');
check('token --stagger-step is 24ms', tokens.staggerStep === '24ms', tokens.staggerStep || '(missing)');

const stagger = await page.evaluate(() => {
  const items = [...document.querySelectorAll('.stagger > *')];
  const read = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { duration: cs.animationDuration, delay: cs.animationDelay, fill: cs.animationFillMode };
  };
  return { count: items.length, first: read(items[0]), second: read(items[1]), eighth: read(items[7]) };
});
check('Home stagger has at least eight children', stagger.count >= 8, `${stagger.count} children`);
check('stagger child animationDuration is 0.22s', stagger.first?.duration === '0.22s', stagger.first?.duration ?? 'missing');
check('first stagger child delay is 0s', stagger.first?.delay === '0s', stagger.first?.delay ?? 'missing');
check('second stagger child delay is 0.024s', stagger.second?.delay === '0.024s', stagger.second?.delay ?? 'missing');
check('eighth stagger child delay is 0.144s', stagger.eighth?.delay === '0.144s', stagger.eighth?.delay ?? 'missing');
check('stagger children fill backwards', stagger.first?.fill === 'backwards', stagger.first?.fill ?? 'missing');

/* ---------------- 2. Navbar ---------------- */

const nav = await page.evaluate(() => {
  const bar = document.querySelector('.navbar');
  const active = document.querySelector('.nav-item--active');
  if (!bar || !active) return null;
  const barStyle = getComputedStyle(bar);
  const pill = getComputedStyle(active, '::before');
  return {
    durations: barStyle.transitionDuration.split(',').map((s) => s.trim()),
    opacity: pill.opacity,
    properties: pill.transitionProperty.split(',').map((s) => s.trim()),
  };
});
check('navbar exposes a transition', !!nav, nav ? '' : 'navbar or active item missing');
if (nav) {
  check(
    'navbar transitionDuration is 0.22s for both moving properties',
    nav.durations.length >= 2 && nav.durations[0] === '0.22s' && nav.durations[1] === '0.22s',
    nav.durations.join(' | '),
  );
  check('active nav pill opacity is 1', nav.opacity === '1', nav.opacity);
  check(
    'active nav pill transitions opacity and transform',
    nav.properties.includes('opacity') && nav.properties.includes('transform'),
    nav.properties.join(' | '),
  );
}

/* ---------------- 3. Pull to refresh ---------------- */

const ptr = await page.evaluate(() => {
  const indicator = document.querySelector('.ptr__indicator');
  const content = document.querySelector('.ptr__content');
  const read = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      properties: cs.transitionProperty.split(',').map((s) => s.trim()),
      durations: cs.transitionDuration.split(',').map((s) => s.trim()),
    };
  };
  // A synthetic svg, not attached to app state: it proves the bare `.spin`
  // rule applies to the element the pull-to-refresh loader actually renders.
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'spin');
  document.body.appendChild(svg);
  const spin = getComputedStyle(svg);
  const spinner = { name: spin.animationName, duration: spin.animationDuration, iteration: spin.animationIterationCount };
  svg.remove();
  return { indicator: read(indicator), content: read(content), spinner };
});
check('pull-to-refresh indicator exists', !!ptr.indicator, ptr.indicator ? '' : 'missing');
if (ptr.indicator) {
  check('ptr indicator transitions height', ptr.indicator.properties.includes('height'), ptr.indicator.properties.join(' | '));
  check('ptr indicator uses the 0.18s settle', ptr.indicator.durations.includes('0.18s'), ptr.indicator.durations.join(' | '));
}
check('ptr content transitions transform', !!ptr.content && ptr.content.properties.includes('transform'), ptr.content ? ptr.content.properties.join(' | ') : 'missing');
check('svg.spin animates health-spin', ptr.spinner.name === 'health-spin', ptr.spinner.name);
check('svg.spin duration is 1s', ptr.spinner.duration === '1s', ptr.spinner.duration);
check('svg.spin runs forever', ptr.spinner.iteration === 'infinite', ptr.spinner.iteration);

/* ---------------- 4. Ring ---------------- */

const ring = await page.evaluate(() => {
  const circles = [...document.querySelectorAll('.ring circle')];
  // The track circle has no dash array; the value circle is the one that
  // carries the progress transition.
  const value = circles.find((c) => getComputedStyle(c).strokeDasharray !== 'none');
  if (!value) return { found: false, circles: circles.length };
  const cs = getComputedStyle(value);
  return {
    found: true,
    circles: circles.length,
    transitionProperty: cs.transitionProperty,
    transitionDuration: cs.transitionDuration,
    dasharray: cs.strokeDasharray,
    dashoffset: cs.strokeDashoffset,
    strokeOpacity: cs.strokeOpacity,
  };
});
check('ring value circle exists', ring.found, `${ring.circles} circles`);
if (ring.found) {
  check('ring transitions stroke-dashoffset', ring.transitionProperty.includes('stroke-dashoffset'), ring.transitionProperty);
  check('ring duration is 0.5s', ring.transitionDuration === '0.5s', ring.transitionDuration);
  check(
    'ring strokeDasharray is one circumference, not a dash pair',
    /^\d+(\.\d+)?(px)?$/.test(ring.dasharray),
    ring.dasharray,
  );
}

/* ---------------- 5. Sheet exit ---------------- */

await page.locator('[aria-label="Choose Home date"]').click();
await page.waitForTimeout(320);
check('date sheet opened', (await page.locator('.sheet').count()) === 1);

const closing = await page.evaluate(async () => {
  const button = document.querySelector('.sheet button[aria-label="Close"]');
  if (!button) return { error: 'close button missing' };
  button.click();
  // React flushes a discrete click synchronously; one frame later the closing
  // class has been committed and is still inside the 180ms exit.
  await new Promise((r) => requestAnimationFrame(r));
  const sheets = [...document.querySelectorAll('.sheet')];
  const backdrop = document.querySelector('.sheet-backdrop');
  const sheet = sheets[0];
  return {
    count: sheets.length,
    sheetClass: sheet?.className ?? '',
    backdropClass: backdrop?.className ?? '',
    sheetPointerEvents: sheet ? getComputedStyle(sheet).pointerEvents : null,
    backdropPointerEvents: backdrop ? getComputedStyle(backdrop).pointerEvents : null,
  };
});
check('exactly one sheet remains during exit', closing.count === 1, String(closing.count));
check('sheet carries sheet--closing immediately', String(closing.sheetClass).includes('sheet--closing'), closing.sheetClass);
check('backdrop carries sheet-backdrop--closing immediately', String(closing.backdropClass).includes('sheet-backdrop--closing'), closing.backdropClass);
check('closing sheet ignores pointer events', closing.sheetPointerEvents === 'none', String(closing.sheetPointerEvents));
check('closing backdrop ignores pointer events', closing.backdropPointerEvents === 'none', String(closing.backdropPointerEvents));

await page.waitForTimeout(260);
check('sheet is gone after the exit completes', (await page.locator('.sheet').count()) === 0, `${await page.locator('.sheet').count()} left`);

/* ---------------- 6. Toast lifecycle ---------------- */

await page.locator('.status-chip').click();
await page.waitForTimeout(320);
check('status sheet opened', (await page.locator('.sheet').count()) === 1);
await page.locator('.sheet').getByRole('button', { name: 'Save', exact: true }).click();
await page.waitForTimeout(120);

const firstToast = await page.evaluate(() => ({
  hosts: document.querySelectorAll('.toast-host[role="status"]').length,
  count: document.querySelectorAll('.toast').length,
  text: document.querySelector('.toast')?.textContent?.trim() ?? '',
}));
check('one live toast host exists', firstToast.hosts === 1, `${firstToast.hosts} hosts`);
check('exactly one toast after saving status', firstToast.count === 1, String(firstToast.count));
check('toast reports the first status change', firstToast.text === 'Status updated to Active', firstToast.text || '(empty)');

// Reopen inside the 2.2s hold and choose a different status. The replacement
// must reuse the single slot: one toast, new text, no stacked duplicate.
await page.waitForTimeout(250);
await page.locator('.status-chip').click();
await page.waitForTimeout(320);
await page.locator('.sheet .status-option').filter({ hasText: 'Sick' }).first().click();
await page.locator('.sheet').getByRole('button', { name: 'Save', exact: true }).click();
await page.waitForTimeout(120);

const secondToast = await page.evaluate(() => ({
  count: document.querySelectorAll('.toast').length,
  text: document.querySelector('.toast')?.textContent?.trim() ?? '',
  leaving: document.querySelector('.toast')?.classList.contains('toast--leaving') ?? null,
}));
check('second save still leaves exactly one toast', secondToast.count === 1, String(secondToast.count));
check('second save updates the toast text in place', secondToast.text === 'Marked as Sick', secondToast.text || '(empty)');
check('second toast is not already leaving', secondToast.leaving === false, String(secondToast.leaving));

// Hold 2.2s + exit 0.26s: wait past both, then check the region survives.
await page.waitForTimeout(2700);
const afterToast = await page.evaluate(() => ({
  hosts: document.querySelectorAll('.toast-host[role="status"]').length,
  count: document.querySelectorAll('.toast').length,
}));
check('toast is gone after its hold and exit', afterToast.count === 0, String(afterToast.count));
check('live region remains after the toast exits', afterToast.hosts === 1, `${afterToast.hosts} hosts`);

/* ---------------- 7. Navigation reset ---------------- */

await page.evaluate(() => window.scrollTo(0, 500));
await page.waitForTimeout(200);
const beforeNav = await page.evaluate(() => ({
  y: window.scrollY,
  hidden: document.querySelector('.navbar')?.classList.contains('navbar--hidden') ?? null,
}));
check('Home scrolls to 500 before navigating', beforeNav.y >= 400, String(beforeNav.y));
check('navbar hides while scrolling down', beforeNav.hidden === true, String(beforeNav.hidden));

await page.evaluate(() => document.querySelector('.score-card__col').click());
await page.waitForFunction(() => location.hash.includes('/strain'));
await page.waitForTimeout(100);
const afterNav = await page.evaluate(() => ({
  y: window.scrollY,
  hidden: document.querySelector('.navbar')?.classList.contains('navbar--hidden') ?? null,
  hash: location.hash,
}));
check('strain route opened from the score card', afterNav.hash.includes('/strain'), afterNav.hash);
check('new route starts at scrollY 0', afterNav.y === 0, String(afterNav.y));
check('detail route has no tab bar', afterNav.hidden === null, String(afterNav.hidden));
await page.goto(`${BASE}/#/`, { waitUntil: 'networkidle' });
await page.waitForTimeout(120);
const afterReturn = await page.evaluate(() => ({
  hidden: document.querySelector('.navbar')?.classList.contains('navbar--hidden') ?? null,
  y: window.scrollY,
}));
check('returning to a tab restores the navbar', afterReturn.hidden === false && afterReturn.y === 0, JSON.stringify(afterReturn));

/* ---------------- 4b. A zero-value ring is invisible ---------------- */

// An empty day on the Nutrition screen renders Ring value 0. Clearing the
// seeded meals is state the app itself supports, not a source change, and it
// gives a real zero ring to inspect.
await page.evaluate(() => {
  const stored = JSON.parse(localStorage.getItem('bene-v1'));
  for (const day of Object.values(stored.state.days)) day.meals = [];
  localStorage.setItem('bene-v1', JSON.stringify(stored));
});
await page.goto(`${BASE}/#/nutrition`, { waitUntil: 'networkidle' });
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(300);

const zeroRing = await page.evaluate(() => {
  for (const ring of document.querySelectorAll('.ring')) {
    for (const circle of ring.querySelectorAll('circle')) {
      const cs = getComputedStyle(circle);
      if (cs.strokeDasharray === 'none') continue;
      return { opacity: cs.strokeOpacity, dashoffset: cs.strokeDashoffset, dasharray: cs.strokeDasharray, text: ring.textContent?.trim() ?? '' };
    }
  }
  return null;
});
check('zero-value nutrition ring is rendered', !!zeroRing, zeroRing ? JSON.stringify(zeroRing) : 'missing');
if (zeroRing) {
  check('zero-value ring hides its value circle', zeroRing.opacity === '0', zeroRing.opacity);
}

/* ---------------- 8. Reduced motion ---------------- */

const reduced = await browser.newContext({
  viewport: { width: 430, height: 932 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  reducedMotion: 'reduce',
});
const reducedPage = await reduced.newPage();
await reducedPage.addInitScript(HEALTH_BRIDGE);
await reducedPage.goto(BASE, { waitUntil: 'networkidle' });
await seed(reducedPage);
await reducedPage.waitForTimeout(400);

const reducedState = await reducedPage.evaluate(() => {
  const items = [...document.querySelectorAll('.stagger > *')];
  const first = items[0] ? getComputedStyle(items[0]) : null;
  return {
    running: document.getAnimations().filter((a) => a.playState === 'running').length,
    children: items.length,
    delay: first?.animationDelay ?? 'missing',
    opacity: first?.opacity ?? 'missing',
    scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
  };
});
check('reduced motion leaves no running animation', reducedState.running === 0, `${reducedState.running} running`);
check('reduced motion collapses stagger delay to 0s', reducedState.delay === '0s', reducedState.delay);
check('reduced motion leaves entrance content visible', reducedState.opacity === '1', reducedState.opacity);
check('reduced motion sets scroll-behavior auto', reducedState.scrollBehavior === 'auto', reducedState.scrollBehavior);
await reduced.close();

console.log(results.join('\n'));
console.log('\nCONSOLE ERRORS:', errors.length ? '\n' + [...new Set(errors)].slice(0, 10).join('\n') : 'none');
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${results.length - failed}/${results.length} motion checks passed`);
await browser.close();
process.exitCode = failed > 0 ? 1 : 0;
