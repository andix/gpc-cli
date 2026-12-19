// gpc-cli form-factor: the "Form factors" tab of Play Console > Advanced settings (not in the Publishing API).
//
//   gpc-cli form-factor <pkg>                                  list the form factors of the app and their state
//   gpc-cli form-factor <pkg> --add tv|wear|auto|xr|pc [--track shared|dedicated] [--dry-run]
//
// shared    = "Use the same release track and artifacts as your mobile app" (default; TV users get the mobile release,
//             testers and countries are shared)
// dedicated = "Use a dedicated release track" (separate artifacts, testers and countries for that form factor)
// Choosing the item in "Add form factor" already adds the card (shared track); dedicated is then set in its Manage dialog.
// --dry-run only checks that the menu offers the form factor and clicks nothing.
// Not automated (needs a person): the TV banner/screenshots and the "Opt-in ... agree to the review policy" step; the status line lists what is left.
'use strict';
const FORMS = {
  tv: { label: 'Android TV', intro: /Android TV allows users/ },
  wear: { label: 'Wear OS', intro: /Wear OS/ },
  auto: { label: 'Android Automotive OS', intro: /Automotive/ },
  xr: { label: 'Android XR', intro: /Android XR allows users/ },
  pc: { label: 'Google Play Games on PC', intro: /Google Play Games on PC/ },
};

module.exports = function (h) {
  const { log, DRY, goto } = h;

  async function openTab(page, base) {
    await goto(page, `${base}/advanced-distribution?tab=releaseTypes`);
    await page.waitForFunction(() => /Manage the availability of your app on different Android devices/.test(document.body.innerText) && /Form factors/.test(document.querySelector('main')?.innerText || document.body.innerText), null, { timeout: 60000 });
    await page.waitForFunction(() => /Add form factor|Manage/.test(document.body.innerText), null, { timeout: 30000 });
    await page.waitForTimeout(1500);
  }

  // the form factors already on the app: the section text lists "<name> [Opt out] Manage <state>" blocks
  async function list(page) {
    const t = await page.evaluate(() => document.querySelector('main')?.innerText || document.body.innerText);
    const sec = t.slice(t.indexOf('Manage the availability of your app on different Android devices and platforms'));
    let lines = sec.split('\n').map(s => s.trim()).filter(Boolean);
    const end = lines.indexOf('Add form factor'); if (end > 0) lines = lines.slice(0, end);   // the add menu / dialogs come after the cards
    const out = [], labels = Object.values(FORMS).map(f => f.label);
    for (const [key, f] of Object.entries(FORMS)) {
      const i = lines.indexOf(f.label); if (i < 0) continue;
      let j = lines.findIndex((l, k) => k > i && labels.includes(l)); if (j < 0) j = lines.length;
      const block = lines.slice(i + 1, j);
      const todo = block.find(l => /^(Upload|Opt-in|Add|Release)\b/.test(l) && !/optional/i.test(l));
      const state = block.includes('Active') ? 'Active' : todo ? 'to finish: ' + todo : '';
      out.push({ key, label: f.label, state });
    }
    return out;
  }

  return async function run(pkg, { page, base, add, track }) {
    await openTab(page, base);
    const have = await list(page);
    log(`■ ${pkg} form factors: phone/tablet (default)` + have.map(x => `, ${x.label}${x.state ? ' (' + x.state + ')' : ''}`).join(''));
    if (!add) return have;
    const f = FORMS[add]; if (!f) throw new Error(`unknown form factor "${add}" (use tv, wear, auto, xr or pc)`);
    const mode = (track || 'shared').toLowerCase(); if (!/^(shared|dedicated)$/.test(mode)) throw new Error('--track must be shared or dedicated');
    if (have.some(x => x.key === add)) { log(`  ${f.label} is already on this app; use Manage in Play Console to change its release track`); return have; }
    await page.getByText('Add form factor').first().click();
    await page.waitForTimeout(1500);
    const item = page.locator('[role=menuitem]:visible, material-select-item:visible, [role=option]:visible, li:visible, a:visible').filter({ hasText: new RegExp('^\\s*' + f.label + '\\s*$') });
    if (!(await item.count())) throw new Error(`"${f.label}" is not offered in the Add form factor menu`);
    if (DRY) { log(`  (dry run) would add ${f.label} (${mode} release track); nothing clicked`); await page.keyboard.press('Escape'); return have; }
    await item.first().click();   // this already adds the card (release track "shared" by default)
    await page.waitForTimeout(3500);
    await openTab(page, base);
    const dedicated = mode === 'dedicated';
    if (dedicated) {   // change the release track in the card's Manage dialog
      const card = page.locator('div').filter({ hasText: new RegExp('^' + f.label + '\\s*(Remove\\s*)?(Opt out\\s*)?Manage') }).last();
      await card.getByText(/^\s*Manage\s*$/).first().click();
      await page.waitForTimeout(2000);
      const dlg = page.locator('[role=dialog]:visible').filter({ hasText: /Use the same release track/ }).last();
      await dlg.getByText(/Use a dedicated release track/).first().click();
      await page.waitForTimeout(500);
      await dlg.getByRole('button', { name: /^Save$/ }).first().click();
      await page.waitForTimeout(3000);
    }
    await openTab(page, base);
    const now = await list(page);
    const ok = now.find(x => x.key === add);
    if (!ok) throw new Error(`${f.label} does not show up after saving`);
    log(`  ✓ ${f.label} added (${mode} release track)${ok.state ? ', ' + ok.state : ''}`);
    return now;
  };
};
