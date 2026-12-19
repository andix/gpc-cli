// Firebase console automation (projects, Android apps, google-services.json), driven through the signed-in Chrome profile.
//
//   gpc-cli firebase list                                  projects (id, name, number)
//   gpc-cli firebase create --name "My App" [--project-id my-app-123] [--analytics] [--gemini] [--dry-run]
//   gpc-cli firebase apps <project-id>                     Android apps of a project (package, app id)
//   gpc-cli firebase add-android <project-id> --package com.x.y [--name "App"] [--out app/google-services.json] [--dry-run]
//   gpc-cli firebase config <project-id> --package com.x.y --out app/google-services.json
//   gpc-cli firebase sha <project-id> --package com.x.y --add AA:BB:...   add a SHA-1/SHA-256 certificate fingerprint
//   gpc-cli firebase auth-google <project-id>             enable Authentication + Google sign-in (support e-mail = signed-in account)
//   gpc-cli firebase sa-key <project-id> --out key.json    new Admin SDK service-account key (file mode 600, never printed)
//   gpc-cli firebase rtdb-create <project-id> [--location asia-southeast1] [--dry-run]   Realtime Database, locked rules
//
// Reads come from the JSON the console itself loads (firebase.clients6.google.com/v1beta1/...), so nothing is scraped
// from layout text. Writes click through the console wizards. --dry-run fills the forms and stops before the final click.
const fs = require('fs');
const path = require('path');

module.exports = ({ log, die, DRY }) => {
  const CONSOLE = 'https://console.firebase.google.com';
  const API = /firebase\.clients6\.google\.com\/v1beta1\//;

  async function go(page, url) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (/accounts\.google\.com/.test(page.url())) die('session expired: run "gpc-cli login" again', 3);
  }
  // JSON of the first console API response whose URL matches re, while action() runs
  async function capture(page, re, action, ms = 45000) {
    const wait = page.waitForResponse(r => API.test(r.url()) && re.test(r.url().split('?')[0]) && r.request().method() === 'GET' && r.ok(), { timeout: ms });
    await action();
    return (await wait).json();
  }
  async function projects(page) {
    const j = await capture(page, /\/v1beta1\/projects$/, () => go(page, CONSOLE + '/'));
    return (j.results || []).map(p => ({ id: p.projectId, name: p.displayName, number: p.projectNumber, state: p.state }));
  }
  async function apps(page, project) {
    // the console lists apps over its RPC endpoint (JSPB arrays): [[[name, appId, displayName, projectId, packageName, ...], ...]]
    const wait = page.waitForResponse(r => /AndroidAppService\/ListAndroidApps/.test(r.url()) && r.ok(), { timeout: 45000 });
    await go(page, `${CONSOLE}/project/${project}/settings/general`);
    const j = await (await wait).json().catch(() => []);
    return ((j && j[0]) || []).map(a => ({ package: a[4], name: a[2] || '', appId: a[1] }));
  }
  async function clickText(page, re, ms = 30000) {
    const b = page.locator('button:visible').filter({ hasText: re }).last();
    await b.waitFor({ state: 'visible', timeout: ms });
    await b.click();
  }
  async function downloadConfig(page, out) {
    const btn = page.locator('button:visible').filter({ hasText: /google-services\.json|Download Android configuration file/ }).first();
    await btn.waitFor({ state: 'visible', timeout: 60000 });
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), btn.click()]);
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    await dl.saveAs(out);
    const j = JSON.parse(fs.readFileSync(out, 'utf8'));
    if (!j.project_info) throw new Error(out + ' is not a google-services.json');
    log(`  saved ${out} (project ${j.project_info.project_id})`);
    return out;
  }

  async function create(page, { name, projectId, analytics, gemini }) {
    if (!name) throw new Error('usage: firebase create --name "My App" [--project-id id] [--analytics] [--gemini]');
    const have = await projects(page);
    const dup = have.find(p => p.name === name || (projectId && p.id === projectId));
    if (dup) { log(`  already exists: ${dup.id} (${dup.name})`); return dup; }
    await page.getByText('Create a new Firebase project').first().click();
    await page.locator('input[type=text]:visible').last().waitFor({ timeout: 30000 });
    await page.locator('input[type=text]:visible').last().fill(name);
    await page.waitForTimeout(2500);
    if (projectId) {
      await page.locator('button:visible').filter({ hasText: /edit/ }).last().click();
      await page.waitForTimeout(1000);
      await page.locator('input[type=text]:visible').last().fill(projectId);
      await page.waitForTimeout(2500);
    }
    // name -> Gemini -> Google Analytics -> (Analytics account) -> Create project
    const toggles = { Gemini: !!gemini, 'Google Analytics': !!analytics };
    for (let step = 0; step < 6; step++) {
      for (const [label, want] of Object.entries(toggles)) {
        const t = page.locator('mat-slide-toggle:visible').filter({ hasText: label });
        if (await t.count()) {
          const sw = t.locator('[role=switch], button').first();
          const on = (await sw.getAttribute('aria-checked')) === 'true';
          if (on !== want) { await sw.click(); await page.waitForTimeout(1000); }
          log(`  ${label}: ${want ? 'on' : 'off'}`);
        }
      }
      if (analytics) {
        const acc = page.locator('button:visible').filter({ hasText: 'Select an account' });
        if (await acc.count()) { await acc.click(); await page.waitForTimeout(1500); await page.locator('[role=option]:visible, mat-option:visible').first().click(); await page.waitForTimeout(1500); }
      }
      const createBtn = page.getByRole('button', { name: /^\s*Create project\s*$/ });
      if (await createBtn.count() && await createBtn.isVisible()) {
        const id = await page.locator('button:visible').filter({ hasText: /edit/ }).first().innerText().catch(() => '');
        if (DRY) { log(`  (dry run) would create "${name}"${projectId ? ' as ' + projectId : ''}`); return { name, id: projectId || null, dryRun: true }; }
        await createBtn.click();
        log('  creating (takes up to a minute)...');
        await clickText(page, /^\s*Continue\s*$/, 180000);
        await page.waitForURL(/\/project\/[^/]+\//, { timeout: 60000 });
        const pid = page.url().match(/\/project\/([^/]+)\//)[1];
        log(`  created ${pid}`);
        return { name, id: pid };
      }
      const next = page.getByRole('button', { name: /^\s*Continue\s*$/ }).last();
      if (!(await next.isEnabled().catch(() => false))) throw new Error('Continue is disabled (name taken or invalid?)');
      await next.click(); await page.waitForTimeout(4000);
    }
    throw new Error('did not reach the "Create project" step');
  }

  async function addAndroid(page, project, { pkg, name, out }) {
    if (!project || !pkg) throw new Error('usage: firebase add-android <project-id> --package com.x.y [--name "App"] [--out google-services.json]');
    const list = await apps(page, project);
    if (list.find(a => a.package === pkg)) {
      log(`  ${pkg} is already registered in ${project}`);
      return out && !DRY ? { package: pkg, config: await config(page, project, { pkg, out, loaded: true }) } : { package: pkg, existing: true };
    }
    const plat = page.locator('button:visible').filter({ hasText: 'plat_android' }).first();
    if (await plat.count()) await plat.click();
    else { await clickText(page, /Add app/); await page.waitForTimeout(1500); await page.locator('button:visible').filter({ hasText: 'plat_android' }).first().click(); }
    await page.locator('input[name=packageName]').waitFor({ timeout: 30000 });
    await page.locator('input[name=packageName]').fill(pkg);
    if (name) await page.locator('input[placeholder="My Android App"]').fill(name);
    if (DRY) { log(`  (dry run) would register ${pkg}${name ? ' "' + name + '"' : ''} in ${project}`); return { package: pkg, dryRun: true }; }
    await clickText(page, /^\s*Register app\s*$/);
    // wait for step 2 (config download) before trusting the registration
    await page.waitForFunction(p => document.body.innerText.includes('Android package name: ' + p), pkg, { timeout: 90000 });
    log(`  registered ${pkg} in ${project}`);
    const file = out ? await downloadConfig(page, out) : null;
    return { package: pkg, config: file };
  }

  async function config(page, project, { pkg, out, loaded }) {
    if (!project || !pkg || !out) throw new Error('usage: firebase config <project-id> --package com.x.y --out google-services.json');
    if (!loaded) {
      const list = await apps(page, project);
      if (!list.find(a => a.package === pkg)) throw new Error(`${pkg} is not registered in ${project} (use "firebase add-android")`);
    }
    await page.waitForTimeout(3000);
    await selectApp(page, pkg);
    return downloadConfig(page, out);
  }

  // Realtime Database: default instance, security rules start locked (deny all) - set real rules afterwards
  async function rtdbCreate(page, project, { location }) {
    if (!project) throw new Error('usage: firebase rtdb-create <project-id> [--location asia-southeast1]');
    location = location || 'asia-southeast1';
    await go(page, `${CONSOLE}/project/${project}/database`);
    await page.waitForTimeout(12000);
    const create = page.locator('button:visible').filter({ hasText: /^\s*Create Database\s*$/ }).first();
    if (!(await create.count())) {
      const url = await page.evaluate(() => (document.body.innerText.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.firebasedatabase\.app|https:\/\/[a-z0-9-]+\.firebaseio\.com/) || [''])[0]);
      log(`  Realtime Database already exists${url ? ': ' + url : ''}`); return { url: url || null, existing: true };
    }
    await create.click();
    const sel = page.locator('mat-select:visible').first();
    await sel.waitFor({ state: 'visible', timeout: 60000 });
    await sel.click(); await page.waitForTimeout(1500);
    const opt = page.locator('mat-option:visible, [role=option]:visible').filter({ hasText: `(${location})` }).first();
    if (!(await opt.count())) {
      const all = await page.locator('mat-option:visible, [role=option]:visible').allInnerTexts();
      throw new Error(`location ${location} not offered (${all.map(t => t.trim()).join(', ')})`);
    }
    await opt.click(); await page.waitForTimeout(1000);
    log(`  location: ${location}`);
    await page.locator('button:visible').filter({ hasText: /^\s*Next\s*$/ }).last().click(); await page.waitForTimeout(2500);
    const locked = page.getByLabel('Start security rules in locked mode');
    if (await locked.count()) await locked.check({ force: true }).catch(() => {});
    log('  security rules: locked mode');
    if (DRY) { log('  (dry run) stopping before Enable'); return { dryRun: true, location }; }
    await page.locator('button:visible').filter({ hasText: /^\s*Enable\s*$/ }).last().click();
    const host = location === 'us-central1' ? `https://${project}-default-rtdb.firebaseio.com` : `https://${project}-default-rtdb.${location}.firebasedatabase.app`;
    await page.waitForFunction(h => document.body.innerText.includes(h.replace('https://', '')), host, { timeout: 120000 }).catch(() => {});
    log(`  created ${host}`);
    return { url: host, location };
  }

  // Admin SDK service-account private key. The file is written 0600 and its content is never logged.
  async function saKey(page, project, { out }) {
    if (!project || !out) throw new Error('usage: firebase sa-key <project-id> --out key.json');
    if (fs.existsSync(out)) throw new Error(out + ' already exists (refusing to overwrite a key)');
    if (DRY) { log(`  (dry run) would generate a new private key for ${project} into ${out}`); return { dryRun: true }; }
    await go(page, `${CONSOLE}/project/${project}/settings/serviceaccounts/adminsdk`);
    await clickText(page, /Generate new private key/, 60000);
    await page.waitForTimeout(2000);
    const confirm = page.locator('button:visible').filter({ hasText: /^\s*Generate key\s*$/ }).last();
    await confirm.waitFor({ state: 'visible', timeout: 30000 });
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), confirm.click()]);
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true, mode: 0o700 });
    const tmp = await dl.path();
    fs.copyFileSync(tmp, out); fs.chmodSync(out, 0o600); fs.rmSync(tmp, { force: true });
    const j = JSON.parse(fs.readFileSync(out, 'utf8'));
    if (j.type !== 'service_account' || j.project_id !== project) throw new Error(out + ' is not a service-account key for ' + project);
    log(`  saved ${out} (mode 600, ${j.client_email})`);
    return { file: out, clientEmail: j.client_email };
  }

  async function selectApp(page, pkg) {
    const item = page.getByText(pkg, { exact: true }).first();
    await item.waitFor({ timeout: 30000 });
    await item.click(); await page.waitForTimeout(2500);
  }
  async function sha(page, project, { pkg, add }) {
    if (!project || !pkg || !add) throw new Error('usage: firebase sha <project-id> --package com.x.y --add AA:BB:..');
    const fp = add.trim().toUpperCase();
    if (!/^([0-9A-F]{2}:){19}[0-9A-F]{2}$|^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fp)) throw new Error('not a SHA-1/SHA-256 fingerprint: ' + add);
    const list = await apps(page, project);
    if (!list.find(a => a.package === pkg)) throw new Error(`${pkg} is not registered in ${project}`);
    await page.waitForTimeout(3000);
    await selectApp(page, pkg);
    const norm = t => t.toUpperCase().replace(/[^0-9A-F]/g, '');
    if (norm(await page.evaluate(() => document.body.innerText)).includes(norm(fp))) { log(`  ${pkg}: fingerprint already present`); return { package: pkg, sha: fp, existing: true }; }
    if (DRY) { log(`  (dry run) would add ${fp} to ${pkg}`); return { dryRun: true }; }
    await clickText(page, /Add fingerprint/);
    await page.waitForTimeout(1500);
    const inp = page.locator('input[type=text]:visible').last();
    await inp.fill(fp);
    await page.waitForTimeout(800);
    await clickText(page, /^\s*Save\s*$/);
    await page.waitForFunction(f => document.body.innerText.toUpperCase().replace(/[^0-9A-F]/g, '').includes(f), norm(fp), { timeout: 60000 });
    log(`  ${pkg}: added ${fp}`);
    return { package: pkg, sha: fp };
  }

  async function authGoogle(page, project) {
    if (!project) throw new Error('usage: firebase auth-google <project-id>');
    await go(page, `${CONSOLE}/project/${project}/authentication/providers`);
    await page.waitForTimeout(12000);
    const gs = page.locator('button:visible').filter({ hasText: /^\s*Get started\s*$/ });
    if (await gs.count()) {
      if (DRY) { log('  (dry run) would start Authentication and enable Google'); return { dryRun: true }; }
      await gs.first().click(); await page.waitForTimeout(12000); log('  Authentication started');
    }
    const enabledRow = await page.evaluate(() => [...document.querySelectorAll('tr, [role=row]')].some(r => /Google/.test(r.innerText) && /Enabled/.test(r.innerText)));
    if (enabledRow) { log('  Google sign-in already enabled'); return { enabled: true, existing: true }; }
    await page.getByText('Google', { exact: true }).first().click(); await page.waitForTimeout(5000);
    const sw = page.getByRole('button', { name: 'Enable Google sign-in' }).or(page.getByRole('switch', { name: /Enable/ })).first();
    if ((await sw.getAttribute('aria-pressed')) !== 'true' && (await sw.getAttribute('aria-checked')) !== 'true') await sw.click();
    await page.waitForTimeout(2500);
    const sel = page.locator('mat-select:visible').filter({ hasNotText: /English/ }).last();
    if (await sel.count()) {
      await sel.click(); await page.waitForTimeout(1200);
      const opt = page.locator('mat-option:visible, [role=option]:visible').filter({ hasText: /@/ }).first();
      log(`  support e-mail: ${(await opt.innerText()).trim()}`);
      await opt.click(); await page.waitForTimeout(800);
    }
    if (DRY) { log('  (dry run) stopping before Save'); return { dryRun: true }; }
    await page.getByRole('button', { name: /^\s*Save\s*$/ }).last().click();
    await page.waitForFunction(() => [...document.querySelectorAll('tr, [role=row]')].some(r => /Google/.test(r.innerText) && /Enabled/.test(r.innerText)), null, { timeout: 60000 });
    log('  Google sign-in enabled');
    return { enabled: true };
  }

  return async function run(sub, args, { page }) {
    if (sub === 'list') {
      const r = await projects(page);
      for (const p of r) log(`  ${p.id.padEnd(32)} ${String(p.number).padEnd(14)} ${p.name}`);
      if (!r.length) log('  (no projects)');
      return r;
    }
    if (sub === 'apps') {
      if (!args.key) throw new Error('usage: firebase apps <project-id>');
      const r = await apps(page, args.key);
      for (const a of r) log(`  ${a.package.padEnd(36)} ${a.appId}  ${a.name}`);
      if (!r.length) log('  (no Android apps)');
      return r;
    }
    if (sub === 'create') return create(page, { name: args.name, projectId: args.projectId, analytics: args.analytics, gemini: args.gemini });
    if (sub === 'add-android') return addAndroid(page, args.key, { pkg: args.pkg, name: args.name, out: args.out });
    if (sub === 'config') return config(page, args.key, { pkg: args.pkg, out: args.out });
    if (sub === 'sha') return sha(page, args.key, { pkg: args.pkg, add: args.add });
    if (sub === 'auth-google') return authGoogle(page, args.key);
    if (sub === 'sa-key') return saKey(page, args.key, { out: args.out });
    if (sub === 'rtdb-create') return rtdbCreate(page, args.key, { location: args.location });
    throw new Error('usage: firebase <list|create|apps|add-android|config|sha|auth-google|sa-key|rtdb-create> ... (gpc-cli help)');
  };
};
