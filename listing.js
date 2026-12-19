// gpc-cli listing: store listing text (app name, descriptions) and graphics, through gpc (Publishing API).
//
// Local layout per app (default ./store/<pkg>, or --dir):
//   metadata/<lang>/title.txt, short_description.txt, full_description.txt, video.txt
//   images/<lang>/<type>/NN.png|jpg      originals that get uploaded
//   remote-preview/<lang>/<type>/*       what Play currently shows (downscaled previews: never uploaded)
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');

const LIMITS = { title: 30, short_description: 80, full_description: 4000 };
const TYPES = {
  icon:                 { max: 1, exact: [512, 512], png32: true, maxBytes: 1 << 20 },
  featureGraphic:       { max: 1, exact: [1024, 500], maxBytes: 1 << 20 },
  phoneScreenshots:     { max: 8, side: [320, 3840], ratio: 2, maxBytes: 8 << 20 },
  sevenInchScreenshots: { max: 8, side: [320, 3840], ratio: 2, maxBytes: 8 << 20 },
  tenInchScreenshots:   { max: 8, side: [1080, 7680], ratio: 2, maxBytes: 8 << 20 },
  tvScreenshots:        { max: 8, oneOf: [[1280, 720], [1920, 1080]], maxBytes: 8 << 20 },
  tvBanner:             { max: 1, exact: [1280, 720], maxBytes: 8 << 20 },
  wearScreenshots:      { max: 8, square: true, side: [384, 3840], maxBytes: 8 << 20 },
};
const TYPE_ALIASES = { phone: 'phoneScreenshots', tablet7: 'sevenInchScreenshots', tablet10: 'tenInchScreenshots', tablet: 'tenInchScreenshots',
  tv: 'tvScreenshots', wear: 'wearScreenshots', feature: 'featureGraphic', banner: 'tvBanner' };

// width/height/format from the file header (PNG or JPEG), no dependencies
function imageInfo(file) {
  const b = fs.readFileSync(file);
  if (b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { format: 'png', w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25], bytes: b.length };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i < b.length - 9;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1], len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { format: 'jpeg', h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7), bytes: b.length };
      i += 2 + len;
    }
  }
  return { format: 'unknown', bytes: b.length };
}

function checkImage(file, type) {
  const spec = TYPES[type], info = imageInfo(file), errs = [];
  if (!['png', 'jpeg'].includes(info.format)) return [`${file}: not a PNG or JPEG`];
  const { w, h } = info;
  if (info.bytes > spec.maxBytes) errs.push(`${(info.bytes / 1048576).toFixed(1)} MB > ${spec.maxBytes / 1048576} MB`);
  if (spec.exact && (w !== spec.exact[0] || h !== spec.exact[1])) errs.push(`${w}x${h}, must be exactly ${spec.exact.join('x')}`);
  if (spec.oneOf && !spec.oneOf.some(([a, c]) => a === w && c === h)) errs.push(`${w}x${h}, must be ${spec.oneOf.map(x => x.join('x')).join(' or ')}`);
  if (spec.side && (Math.min(w, h) < spec.side[0] || Math.max(w, h) > spec.side[1])) errs.push(`${w}x${h}, each side must be ${spec.side[0]}-${spec.side[1]} px`);
  if (spec.ratio && Math.max(w, h) / Math.min(w, h) > spec.ratio + 1e-9) errs.push(`${w}x${h}, long side may be at most ${spec.ratio}x the short side`);
  if (spec.square && w !== h) errs.push(`${w}x${h}, must be square`);
  if (spec.png32 && (info.format !== 'png' || info.colorType !== 6)) errs.push('icon must be a 32-bit PNG (RGBA)');
  return errs.map(e => `${path.basename(path.dirname(path.dirname(file)))}/${type}/${path.basename(file)}: ${e}`);
}

module.exports = async function listing(argv, { log, die, DRY }) {
  const flag = n => { const i = argv.indexOf(n); if (i < 0) return false; argv.splice(i, 1); return true; };
  const opt = n => { const i = argv.indexOf(n); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
  const sub = argv.shift(), dirOpt = opt('--dir'), lang = opt('--lang'), type0 = opt('--type');
  const title = opt('--title'), short = opt('--short'), full = opt('--full'), fullFile = opt('--full-file'), video = opt('--video');
  const from = opt('--from'), to = opt('--to'), captions = opt('--captions'), previewOpt = opt('--preview');
  const TEXT_ONLY = flag('--text-only'), IMAGES_ONLY = flag('--images-only'), APPEND = flag('--append'), AI = flag('--ai-generated'), FORCE = flag('--force');
  const pkg = argv.shift(); const files = argv;
  const type = type0 && (TYPE_ALIASES[type0] || type0);
  if (!sub || sub === 'help') return help();
  if (!pkg) die(`listing ${sub}: package name required`);
  if (type && !TYPES[type]) die(`unknown image type ${type0}; use ${Object.keys(TYPES).join(', ')} (or ${Object.keys(TYPE_ALIASES).join(', ')})`);
  const root = path.resolve(dirOpt || path.join(__dirname, 'store', pkg));
  const META = path.join(root, 'metadata'), IMG = path.join(root, 'images'), PREVIEW = path.join(root, 'remote-preview');
  const langs = d => fs.existsSync(d) ? fs.readdirSync(d).filter(x => fs.statSync(path.join(d, x)).isDirectory()).sort() : [];
  const imgs = d => fs.existsSync(d) ? fs.readdirSync(d).filter(f => /\.(png|jpe?g)$/i.test(f)).sort() : [];
  const A = require('./playapi').shared();
  const TEXTS = { title: 'title', short_description: 'shortDescription', full_description: 'fullDescription', video: 'video' };

  function check() {
    const problems = [];
    for (const l of langs(META)) for (const [f, max] of Object.entries(LIMITS)) {
      const p = path.join(META, l, f + '.txt'); if (!fs.existsSync(p)) { problems.push(`${l}/${f}: missing`); continue; }
      const n = [...fs.readFileSync(p, 'utf8').trim()].length;
      if (!n) problems.push(`${l}/${f}: empty`); else if (n > max) problems.push(`${l}/${f}: ${n} chars > ${max}`);
    }
    for (const l of langs(IMG)) for (const t of langs(path.join(IMG, l))) {
      if (!TYPES[t]) { problems.push(`${l}/${t}: unknown image type folder`); continue; }
      const list = imgs(path.join(IMG, l, t));
      if (list.length > TYPES[t].max) problems.push(`${l}/${t}: ${list.length} images > max ${TYPES[t].max}`);
      for (const f of list) problems.push(...checkImage(path.join(IMG, l, t, f), t));
      if (t === 'phoneScreenshots' && list.length === 1) problems.push(`${l}/phoneScreenshots: at least 2 are needed`);
    }
    return problems;
  }

  switch (sub) {
    case 'init':
    case 'pull': {
      fs.mkdirSync(root, { recursive: true });
      log(`■ ${pkg} → ${root}`);
      fs.rmSync(PREVIEW, { recursive: true, force: true });
      await A.edit(pkg, async id => {
        for (const L of await A.listings(pkg, id)) {
          const d = path.join(META, L.language); fs.mkdirSync(d, { recursive: true });
          for (const [f, k] of Object.entries(TEXTS)) if (L[k]) fs.writeFileSync(path.join(d, f + '.txt'), L[k].trim() + '\n');
          for (const t of Object.keys(TYPES)) {
            const list = await A.images(pkg, id, L.language, t).catch(() => []);
            for (const [i, im] of list.entries()) {   // small previews only: Google's image servers resize with a =w suffix
              const r = await fetch(im.url + '=w480').catch(() => null); if (!r || !r.ok) continue;
              const od = path.join(PREVIEW, L.language, t); fs.mkdirSync(od, { recursive: true });
              fs.writeFileSync(path.join(od, (i + 1) + '.png'), Buffer.from(await r.arrayBuffer()));
            }
          }
        }
      }, { commit: false });
      for (const l of langs(META)) fs.mkdirSync(path.join(IMG, l), { recursive: true });
      log(`  text: ${META}\n  current graphics (preview only, downscaled): ${PREVIEW}\n  put original graphics in: ${IMG}/<lang>/<type>/  (types: ${Object.keys(TYPES).join(', ')})`);
      return;
    }
    case 'set': {
      if (!lang) die('listing set: --lang required (en-GB, en-US, id, ...)');
      const d = path.join(META, lang); fs.mkdirSync(d, { recursive: true });
      const w = (f, v) => { if (v == null) return; fs.writeFileSync(path.join(d, f + '.txt'), v.trim() + '\n'); log(`  ${lang}/${f}: ${[...v.trim()].length} chars`); };
      w('title', title); w('short_description', short); w('full_description', fullFile ? fs.readFileSync(fullFile, 'utf8') : full); w('video', video);
      if ([title, short, full, fullFile, video].every(v => v == null)) die('listing set: give --title, --short, --full / --full-file or --video');
      const p = check().filter(x => x.startsWith(lang + '/')); p.forEach(x => log('  ! ' + x));
      return;
    }
    case 'add-image': {
      if (!lang || !type || !files.length) die('usage: listing add-image <pkg> --lang <l> --type <type> <file...>');
      const d = path.join(IMG, lang, type); fs.mkdirSync(d, { recursive: true });
      if (TYPES[type].max === 1) for (const f of imgs(d)) fs.rmSync(path.join(d, f));
      let n = imgs(d).length, bad = 0;
      for (const f of files) {
        const errs = checkImage(f, type);
        if (errs.length) { bad++; errs.forEach(e => log('  ✗ ' + e.replace(/^.*?: /, path.basename(f) + ': '))); if (!FORCE) continue; }
        const dest = path.join(d, String(++n).padStart(2, '0') + (imageInfo(f).format === 'png' ? '.png' : '.jpg'));
        fs.copyFileSync(f, dest); log(`  + ${lang}/${type}/${path.basename(dest)}  (${path.basename(f)})`);
      }
      if (imgs(d).length > TYPES[type].max) log(`  ! ${lang}/${type} now has ${imgs(d).length} images, Play allows ${TYPES[type].max}`);
      if (bad && !FORCE) die(`${bad} file(s) skipped: they do not meet Play's requirements (use --force to copy anyway)`);
      return;
    }
    case 'copy-images': {
      if (!from || !to) die('usage: listing copy-images <pkg> --from en-GB --to en-US,id [--type <type>]');
      for (const l of to.split(',')) for (const t of (type ? [type] : langs(path.join(IMG, from)))) {
        const src = path.join(IMG, from, t), dst = path.join(IMG, l, t); if (!imgs(src).length) continue;
        fs.rmSync(dst, { recursive: true, force: true }); fs.mkdirSync(dst, { recursive: true });
        for (const f of imgs(src)) fs.copyFileSync(path.join(src, f), path.join(dst, f));
        log(`  ${from}/${t} → ${l}/${t} (${imgs(src).length})`);
      }
      return;
    }
    case 'check': {
      const p = check();
      log(`■ ${pkg} (${root})`);
      for (const l of [...new Set([...langs(META), ...langs(IMG)])]) {
        const t = f => { const p = path.join(META, l, f + '.txt'); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : ''; };
        log(`  ${l}: "${t('title')}" · short ${[...t('short_description')].length}/80 · full ${[...t('full_description')].length}/4000`);
        for (const ty of langs(path.join(IMG, l))) log(`      ${ty}: ${imgs(path.join(IMG, l, ty)).length}`);
      }
      if (p.length) { p.forEach(x => log('  ✗ ' + x)); die(`${p.length} problem(s)`); }
      log('  ✓ ready to push'); return;
    }
    case 'push': {
      const p = check().filter(x => !lang || x.startsWith(lang + '/'));
      if (p.length && !FORCE) { p.forEach(x => log('  ✗ ' + x)); die(`${p.length} problem(s); fix them or pass --force`); }
      log(`■ ${pkg}${DRY ? ' (dry run)' : ''}`);
      const textLangs = IMAGES_ONLY ? [] : langs(META).filter(x => !lang || x === lang);
      const imgJobs = [];
      if (!TEXT_ONLY) for (const l of langs(IMG).filter(x => !lang || x === lang)) for (const t of langs(path.join(IMG, l)).filter(x => !type || x === type)) {
        // only language/type folders that hold images are synced, so empty folders never wipe what is on Play
        const fl = imgs(path.join(IMG, l, t)); if (fl.length) imgJobs.push({ l, t, files: fl.map(f => path.join(IMG, l, t, f)) });
      }
      if (AI) log('  note: --ai-generated cannot be sent through the API; mark AI graphics in Play Console');
      textLangs.forEach(l => log(`  text ${l}`)); imgJobs.forEach(j => log(`  images ${j.l}/${j.t}: ${j.files.length}${APPEND ? ' (append)' : ' (replace)'}`));
      if (!DRY && (textLangs.length || imgJobs.length)) {
        await A.edit(pkg, async id => {
          for (const l of textLangs) {
            const b = { language: l }, d = path.join(META, l);
            for (const [f, k] of Object.entries(TEXTS)) { const p = path.join(d, f + '.txt'); if (fs.existsSync(p)) b[k] = fs.readFileSync(p, 'utf8').trim(); }
            await A.setListing(pkg, id, l, b);
          }
          for (const j of imgJobs) { if (!APPEND) await A.deleteImages(pkg, id, j.l, j.t); for (const f of j.files) await A.uploadImage(pkg, id, j.l, j.t, f); }
        });
      }
      log(DRY ? '  (nothing changed)' : '  ✓ pushed; changes go to review (managed publishing apps: publish with "gpc-cli publish ' + pkg + '")');
      return;
    }
    case 'frame': {
      const cfg = path.resolve(captions || path.join(root, 'captions.json'));
      if (!fs.existsSync(cfg)) die(`listing frame: ${cfg} not found (see "python3 ${path.join(__dirname, 'frame.py')} --help" or presets/captions-example.json)`);
      const args = [path.join(__dirname, 'frame.py'), cfg, root];
      if (lang) args.push('--only-lang', lang);
      args.push('--preview', path.resolve(previewOpt || path.join(root, 'frame-preview.png')));
      log(`■ ${pkg} frame ${path.relative(process.cwd(), cfg) || cfg}`);
      const r = spawnSync('python3', args, { encoding: 'utf8' });
      if (r.stdout) log(r.stdout.trimEnd());
      if (r.status !== 0) die((r.stderr || '').trim().split('\n').pop() || `frame.py failed (exit ${r.status})`);
      const p = check();
      log(p.length ? '  problems:\n' + p.map(x => '    ✗ ' + x).join('\n') : '  ✓ check: all images and texts within Play limits');
      if (p.length) process.exitCode = 1;
      break;
    }
    default: help(); die('unknown listing command ' + sub);
  }

  function help() {
    log(`gpc-cli listing <command> <pkg> [options]     store listing text + graphics (folder: ./store/<pkg> or --dir)
  init|pull <pkg>                         download current text (metadata/) and graphics preview (remote-preview/)
  set <pkg> --lang <l> [--title T] [--short S] [--full T | --full-file F] [--video URL]
  add-image <pkg> --lang <l> --type <type> <file...>   validate and copy into images/<l>/<type>/ (icon/feature: replaces)
  copy-images <pkg> --from <l> --to <l1,l2> [--type <type>]
  frame <pkg> [--captions file.json] [--lang l] [--preview out.png]
                                          standard screenshots: raw capture in a phone frame + caption per language
                                          (+ feature graphic), from <store>/captions.json and <store>/raw/ (see frame.py --help)
  check <pkg>                             lengths (title 30, short 80, full 4000) and image specs
  push <pkg> [--lang <l>] [--type <type>] [--text-only|--images-only] [--append] [--ai-generated] [--dry-run]
image types: ${Object.keys(TYPES).join(', ')}
aliases: ${Object.entries(TYPE_ALIASES).map(([a, b]) => a + '=' + b).join(', ')}
Each images/<lang>/<type>/ folder that holds files replaces that slot on Play (same files, same order);\n--append only adds new images. Types/languages without local files are left untouched.`);
  }
};
