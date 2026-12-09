/**
 * Full UI test of Index.html in real Chromium.
 * The page runs against a simulated google.script.run backend (mock.js, 150ms latency).
 * Uses CDP synthesizeScrollGesture to send REAL touch scroll gestures.
 */
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8899/test.html';
const IMG = path.join(__dirname, 'img.png');
const IMG2 = path.join(__dirname, 'img2.png');
const IMG3 = path.join(__dirname, 'img3.png');

let pass = 0, fail = 0;
const failures = [];
function check(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; failures.push(msg); console.log('  ❌ ' + msg); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function clickSafe(loc) {
  await loc.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await loc.click();
}
// real finger drag: trusted touch events via CDP
async function touchDrag(cdp, x0, y0, x1, y1) {
  const R = Math.round;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: R(x0), y: R(y0) }] });
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: R(x0 + (x1 - x0) * i / steps), y: R(y0 + (y1 - y0) * i / steps) }]
    });
    await sleep(25);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

(async () => {
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ============================================================ MOBILE
  console.log('\n===== MOBILE (390x740, touch) =====');
  const ctx = await browser.newContext({ viewport: { width: 390, height: 740 }, hasTouch: true });
  // the header logo lives on aramega.com.my — no internet in the test box,
  // so abort it fast (the app's onerror fallback hides it) instead of
  // letting a hanging request delay every page load
  await ctx.route('**aramega.com.my**', r => r.abort());
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  // ---- simplified-UI helpers: header actions live in ☰, card actions in ⋯ ----
  async function viaMenu(sel) {
    await page.click('#menu-btn'); await sleep(250);
    await page.click(sel); await sleep(250);
  }
  async function menuItemVisible(sel) {
    await page.click('#menu-btn'); await sleep(250);
    const vis = await page.locator(sel).isVisible();
    await page.evaluate(() => closeMenu()); await sleep(150);
    return vis;
  }
  async function openOpts() { // Ready by + Instruction fold behind "More"
    if (!(await page.locator('#opt-wrap').isVisible())) { await page.click('#more-row'); await sleep(200); }
  }
  async function viaMore(cardLoc, itemSel) {
    await clickSafe(cardLoc.locator('.more-btn').first()); await sleep(250);
    await page.click('#jobmenu-list ' + itemSel); await sleep(250);
  }
  async function moreCount(cardLoc, itemSel) {
    await clickSafe(cardLoc.locator('.more-btn').first()); await sleep(250);
    const n = await page.locator('#jobmenu-list ' + itemSel).count();
    const txts = await page.locator('#jobmenu-list ' + itemSel).allTextContents();
    await page.evaluate(() => closeJobMenu()); await sleep(150);
    return { n, txts };
  }
  page.on('pageerror', e => { fail++; failures.push('JS error: ' + e.message); console.log('  ❌ PAGE JS ERROR: ' + e.message); });
  await page.goto(URL);
  await sleep(400);

  console.log('\n-- structure: internal scroller (iOS iframe fix) --');
  check((await page.locator('#scroller').count()) === 1, 'app scrolls inside #scroller, not the iframe document');
  check(await page.evaluate(() => getComputedStyle(document.body).overflow) === 'hidden', 'body scroll disabled');

  await page.click('#role-overlay .x-close');
  await sleep(150);

  console.log('\n-- one round trip on startup + branding --');
  const calls = await page.evaluate(() => window.__mockcalls.map(c => c.name));
  check(calls.indexOf('getAllData') >= 0, 'startup uses combined getAllData call (all 3 tabs at once)');
  check(calls.indexOf('getJobs') < 0 && calls.indexOf('getCounts') < 0 && calls.indexOf('getInitData') < 0, 'no separate per-tab calls');
  check((await page.locator('header h1').textContent()).replace(/\s+/g, ' ').indexOf('ARAMEGA') >= 0,
    'ARAMEGA branding in header (one word)');
  check((await page.locator('header h1 img.logo').count()) === 1 &&
    (await page.locator('header h1 img.logo').getAttribute('src')).indexOf('aramega.com.my') > 0,
    'ARAMEGA company logo in header');
  check((await page.locator('#refresh-btn').textContent()).indexOf('Refresh') >= 0, "refresh button shows the word 'Refresh'");

  console.log('\n-- post multi-photo job --');
  await page.click('#nav-post');
  await sleep(150);
  await page.setInputFiles('#photos-file', [IMG, IMG2]);
  await sleep(700);
  await openOpts();
  await page.fill('#upload-note', 'Baju batik 50pcs');
  await page.click('#btn-submit');
  await sleep(600);
  check((await page.locator('#topcard').count()) === 1, 'job posted, stack showing');
  check(await page.evaluate(() => window.__mockdb.jobs[0].thumbIds.length === 2), 'thumbnails uploaded alongside photos');

  console.log('\n-- tap ENLARGES the jobsheet (finger tap on multi-photo card) --');
  let tb = await page.locator('#topcard').boundingBox();
  const firstPhoto = await page.locator('#topcard img[data-img]').getAttribute('data-img');
  const nPhotos = (await page.locator('#topcard').getAttribute('data-photos')).split(',').length;
  await page.touchscreen.tap(tb.x + tb.width * 0.5, tb.y + tb.height * 0.4);
  await sleep(300);
  check(await page.locator('#viewer').isVisible(), 'finger tap opens the full-screen viewer');
  check((await page.locator('#viewer-img').getAttribute('data-img')) === firstPhoto, 'viewer starts on the photo that was showing');
  check((await page.locator('#viewer-count').textContent()).indexOf('1 / ' + nPhotos) >= 0, 'viewer shows 1 / ' + nPhotos);
  await page.click('#viewer-next'); await sleep(200);
  check((await page.locator('#viewer-count').textContent()).indexOf('2 / ' + nPhotos) >= 0, '› goes to the next photo inside the viewer');
  await page.keyboard.press('Escape'); await sleep(200);
  check(!await page.locator('#viewer').isVisible(), 'Escape closes it');
  check((await page.locator('#topcard').count()) === 1, 'tap does not swipe the card away');
  check((await page.locator('#topcard img[data-img]').getAttribute('data-img')) === firstPhoto, 'the card itself did not flip');

  // second job so the page has enough content to scroll
  await page.click('#nav-post');
  await sleep(150);
  await page.setInputFiles('#photos-file', IMG3);
  await sleep(500);
  await page.click('#btn-submit');
  await sleep(600);

  console.log('\n-- THE BUG: vertical touch scroll starting ON the swipe card --');
  let box = await page.locator('#topcard').boundingBox();
  const st0 = await page.evaluate(() => document.getElementById('scroller').scrollTop);
  await touchDrag(cdp, box.x + box.width / 2, box.y + box.height / 2, box.x + box.width / 2, box.y + box.height / 2 - 160);
  await sleep(500);
  const st1 = await page.evaluate(() => document.getElementById('scroller').scrollTop);
  check(st1 > st0 + 20, 'page scrolls with finger on the card (scrollTop ' + st0 + ' → ' + st1 + ') — was STUCK before');
  check((await page.locator('#topcard').count()) === 1, 'vertical scroll did NOT swipe the card away');
  check(await page.evaluate(() => window.__mockdb.jobs.every(j => j.status === 'pending')), 'no accidental ❤️/❌ from scrolling');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(200);

  console.log('\n-- horizontal touch drag still swipes the card --');
  box = await page.locator('#topcard').boundingBox();
  await touchDrag(cdp, box.x + box.width / 2, box.y + box.height / 2, box.x + box.width / 2 - 250, box.y + box.height / 2);
  await sleep(800);
  const notSeen = await page.evaluate(() => window.__mockdb.jobs.filter(j => j.status === 'notseen').length);
  check(notSeen === 1, 'horizontal touch drag = ❌ decision swipe (direction lock works both ways)');

  console.log('\n-- mouse swipe still fine --');
  box = await page.locator('#topcard').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width / 2 + i * 25, box.y + box.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(700);
  check((await page.locator('#want-responded').textContent()).indexOf('Got it') >= 0, 'mouse drag right = ❤️');

  console.log('\n-- status list separated by swipe result --');
  const respHtml = await page.locator('#want-responded').innerHTML();
  check(respHtml.indexOf('Not Seen (1)') >= 0, "'❌ Not Seen (1)' section present");
  check(respHtml.indexOf('Got It (1)') >= 0, "'❤️ Got It (1)' section present");
  check(respHtml.indexOf('Not Seen') < respHtml.indexOf('Got It'), 'Not Seen shown first (needs follow-up)');


  console.log('\n-- cards use small thumbnails, not full images --');
  const cardImgs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#want-responded img[data-img]')).map(el => el.getAttribute('data-img')));
  check(cardImgs.length > 0 && cardImgs.every(id => id.indexOf('th') === 0), 'status cards load thumb ids (' + cardImgs.join(',') + ')');
  await sleep(600);
  const thumbCached = await page.evaluate(() => {
    for (var i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i).indexOf('ki_') === 0) return true;
    }
    return false;
  });
  check(thumbCached, 'thumbnails cached in localStorage (no re-download next visit)');

  console.log('\n-- vertical touch scroll over a photo carousel (tab 2) --');
  await viaMenu('#role-btn');
  await sleep(150);
  await page.click('#role-admin-btn');
  await page.fill('#pin-input', '1234');
  await page.click('#pin-wrap .btn.blue');
  await sleep(500);
  await page.evaluate(() => {
    for (let i = 0; i < 4; i++) {
      window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Job ' + i, photos: ['x', 'y'], thumbs: ['x', 'y'] });
    }
  });
  await page.click('#nav-delivery');
  await sleep(600);
  check((await page.locator('#delivery-list .car-track').count()) === 4, '4 carousel cards rendered');
  const carBox = await page.locator('#delivery-list .car-track').first().boundingBox();
  const dst0 = await page.evaluate(() => document.getElementById('scroller').scrollTop);
  await touchDrag(cdp, carBox.x + carBox.width / 2, carBox.y + carBox.height / 2, carBox.x + carBox.width / 2, carBox.y + carBox.height / 2 - 250);
  await sleep(500);
  const dst1 = await page.evaluate(() => document.getElementById('scroller').scrollTop);
  check(dst1 > dst0 + 50, 'page scrolls smoothly with finger on a carousel (' + dst0 + ' → ' + dst1 + ')');
  const horizBefore = await page.locator('#delivery-list .car-track').first().evaluate(el => el.scrollLeft);
  check(horizBefore < 10, 'vertical scroll did not slide the photos sideways');

  console.log('\n-- horizontal touch swipe INSIDE carousel changes photo --');
  await page.locator('#delivery-list .car-track').first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  await sleep(300);
  const carBox2 = await page.locator('#delivery-list .car-track').first().boundingBox();
  await touchDrag(cdp, carBox2.x + carBox2.width / 2, carBox2.y + carBox2.height / 2, carBox2.x + carBox2.width / 2 - 250, carBox2.y + carBox2.height / 2);
  await sleep(600);
  const slid = await page.locator('#delivery-list .car-track').first().evaluate(el => el.scrollLeft);
  check(slid > 100, 'horizontal swipe slides to next photo (scrollLeft=' + Math.round(slid) + ')');

  console.log('\n-- proof + reset regression --');
  await clickSafe(page.locator('#delivery-list .btn.green').first());
  await page.setInputFiles('#proof-file', IMG);
  await sleep(250);
  check(!await page.locator('#spinner').isVisible(), 'proof upload does NOT block with a spinner');
  check((await page.locator('#delivery-list .proof').count()) === 1, 'job marked done instantly (optimistic)');
  await sleep(600);
  check((await page.locator('#delivery-list .proof').count()) === 1, 'proof photo flow works');
  check(await page.evaluate(() => window.__mockdb.jobs.some(j => j.proofThumbId)), 'proof thumbnail stored too');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await viaMenu('#reset-btn');
  await sleep(150);
  check(await page.locator('#reset-overlay').isVisible(), 'RESET opens a SAFETY MENU first — no more one-tap wipe');
  check(await page.locator('#reset-overlay .btn.green').isVisible() &&
        await page.locator('#reset-overlay .btn.red').isVisible() &&
        await page.locator('#reset-overlay .btn.gray').isVisible(),
    'menu offers CLEAR DONE, RESET ALL and UNDO');
  await page.locator('#reset-overlay .btn.green').click(); // CLEAR DONE path
  await sleep(150);
  check((await page.locator('#confirm-msg').textContent()).indexOf('FINISHED') >= 0,
    'menu CLEAR DONE leads to the clear-done confirm');
  await page.locator('#confirm-overlay .btn.gray').click(); // cancel it
  await sleep(150);
  await viaMenu('#reset-btn');
  await sleep(150);
  await page.locator('#reset-overlay .btn.red').click(); // RESET ALL
  await sleep(150);
  check(await page.locator('#confirm-overlay').isVisible(), 'RESET ALL still asks are-you-sure on top');
  await page.click('#confirm-yes');
  await sleep(500);
  check(await page.evaluate(() => window.__mockdb.jobs.every(j => j.status === 'archived')), 'reset archives everything');
  check((await page.locator('#delivery-list .empty').count()) === 1, 'tab cleared');

  console.log('\n-- UNDO: the last reset can be taken back --');
  const preUndo = await page.evaluate(() => window.__mockdb.jobs.length);
  await viaMenu('#reset-btn');
  await sleep(150);
  await page.locator('#reset-overlay .btn.gray').click(); // UNDO
  await sleep(600);
  check(await page.evaluate(() => window.__mockdb.jobs.filter(j => j.status !== 'archived').length > 0),
    'archived jobs are back on the server');
  check((await page.locator('#delivery-list .card').count()) > 0, 'cards reappear on screen after undo');
  check(await page.evaluate(() => window.__mockdb.jobs.some(j => j.status === 'done' && j.proofPhotoId)),
    'a done job returned as done WITH its proof photo');
  // put everything back to archived so later sections start clean
  await viaMenu('#reset-btn');
  await sleep(150);
  await page.locator('#reset-overlay .btn.red').click();
  await sleep(150);
  await page.click('#confirm-yes');
  await sleep(500);
  check(preUndo === await page.evaluate(() => window.__mockdb.jobs.length), 'undo/reset never deletes records');

  console.log('\n-- proof photo: STAFF can retake and remove --');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'delivery', category: 'pickup', note: 'Proof fix', photos: ['pf1'], thumbs: ['pft1'] });
    setRole('staff', ''); // these tools must work for STAFF, not just admin
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  const pfCard = page.locator('#delivery-list .card').filter({ hasText: 'Proof fix' });
  await clickSafe(pfCard.locator('.btn.green').first());
  await page.setInputFiles('#proof-file', IMG);
  await sleep(800);
  const pfTools = await moreCount(pfCard, '.jm-reproof, .jm-delproof');
  check(pfTools.n === 2, "staff sees 📷 Retake Proof + 🗑️ Remove Proof in the card's ⋯ menu");
  await viaMore(pfCard, '.jm-reproof');
  await page.setInputFiles('#proof-file', IMG2);
  await sleep(800);
  check(await page.evaluate(() => window.__mockdb.jobs.some(j => j.note === 'Proof fix' && j.proofPhotoId.indexOf('reproof') === 0)),
    'retake stores the NEW proof photo on the server');
  check(await page.evaluate(() => window.__mockdb.jobs.find(j => j.note === 'Proof fix').status === 'done'),
    'job stays done after a retake');
  await viaMore(pfCard, '.jm-delproof');
  await sleep(150);
  await page.click('#confirm-yes');
  await sleep(600);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Proof fix');
    return j.status === 'pending' && !j.proofPhotoId;
  }), 'remove proof sends the job BACK to To Do (server too)');
  check((await pfCard.locator('.btn.green').count()) === 1, "card shows 'Done! Take Proof Photo' again");
  await page.evaluate(() => setRole('admin', '1234'));
  await sleep(300);

  console.log('\n-- CLEAR DONE: only finished work archived, rest carried forward --');
  await page.evaluate(() => {
    const g = window.__mockapi.addJob({ tab: 'want', category: '', note: 'CD-got', photos: ['cg1'], thumbs: ['cgt1'] });
    window.__mockapi.updateStatus(g.id, 'got', null, null, null);
    const ns = window.__mockapi.addJob({ tab: 'want', category: '', note: 'CD-notseen', photos: ['cn1'], thumbs: ['cnt1'] });
    window.__mockapi.updateStatus(ns.id, 'notseen', null, null, null);
    const dd = window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'CD-done', photos: ['cd1'], thumbs: ['cdt1'] });
    window.__mockapi.updateStatus(dd.id, 'done', 'p', 'pt', null);
    window.__mockapi.markDelivered(dd.id, 'bus', 'ZH'); // big ✔ — Clear Done may take it
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  check((await menuItemVisible('#reset-btn')) &&
    (await page.locator('#reset-btn').textContent()).indexOf('Clear / Reset') >= 0,
    "admin sees ONE '🧹 Clear / Reset ▾' item in the ☰ menu");
  check((await page.locator('#cleardone-btn').count()) === 0, 'the separate CLEAR DONE button is gone');
  await viaMenu('#reset-btn');
  await sleep(150);
  check(await page.locator('#reset-overlay').isVisible(), 'dropdown menu opens with both choices');
  await page.locator('#reset-overlay .btn.green').click(); // CLEAR DONE
  await sleep(150);
  check((await page.locator('#confirm-msg').textContent()).indexOf('STAY') >= 0,
    'confirm explains ready-but-not-delivered jobs stay');
  await page.click('#confirm-yes');
  await sleep(600);
  const cd = await page.evaluate(() => ({
    done: window.__mockdb.jobs.find(j => j.note === 'CD-done').status,
    got: window.__mockdb.jobs.find(j => j.note === 'CD-got').status,
    ns: window.__mockdb.jobs.find(j => j.note === 'CD-notseen').status,
    pf: window.__mockdb.jobs.find(j => j.note === 'Proof fix').status
  }));
  check(cd.done === 'archived' && cd.got === 'archived', '✔ delivered job + ❤️ Got It jobsheet archived');
  check(cd.ns === 'notseen' && cd.pf === 'pending', '❌ Not Seen + To Do jobs carried forward');
  check((await pfCard.count()) === 1, 'carried-forward job still on screen');
  await page.evaluate(() => setRole('staff', ''));
  await sleep(200);
  check(!(await menuItemVisible('#reset-btn')), 'staff does NOT see Clear / Reset');
  check(await menuItemVisible('#history-btn'), 'staff DOES see the History button');
  await viaMenu('#history-btn');
  await sleep(600);
  check(await page.locator('#history-overlay').isVisible() &&
    (await page.locator('#history-results .h-card').count()) > 0,
    'staff can open History and see the evidence');
  await page.evaluate(() => closeHistory());
  await sleep(200);
  await page.evaluate(() => { // restore admin + tidy the carried notseen job for later sections
    setRole('admin', '1234');
    const ns = window.__mockdb.jobs.find(j => j.note === 'CD-notseen');
    ns.status = 'archived';
  });
  await page.evaluate(() => refresh());
  await sleep(500);

  console.log('\n-- 🗂️ History: find evidence even after CLEAR DONE / RESET --');
  check(await menuItemVisible('#history-btn'), 'admin sees the History button');
  await viaMenu('#history-btn');
  await sleep(600);
  check(await page.locator('#history-overlay').isVisible(), 'history window opens');
  check((await page.locator('#history-results .h-card').count()) > 0, 'recent jobs listed right away');
  await page.fill('#history-q', 'CD-done');
  await page.click('#history-overlay .btn.blue');
  await sleep(500);
  check((await page.locator('#history-results .h-card').count()) === 1, 'search narrows to the matching job');
  check((await page.locator('#history-results .h-card').first().textContent()).indexOf('Archived') >= 0,
    'ARCHIVED job (cleared from the tabs) is still findable');
  check((await page.locator('#history-results .proof-pic').count()) === 1, 'its PROOF photo is shown, marked PROOF');
  await clickSafe(page.locator('#history-results .proof-pic img'));
  await sleep(300);
  check(await page.locator('#viewer').isVisible(), 'tapping the proof opens the fullscreen viewer');
  await page.locator('.viewer-x').click();
  await sleep(200);

  // page + sub-type filters, and Drive folder links
  check(await page.locator('#hist-tabs').isVisible(), 'history has page filter pills');
  await page.evaluate(() => {
    // evidence = proof photo, so each seeded job gets one
    const h1 = window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'HF-bus', photos: ['hb1'], thumbs: ['hbt1'] });
    const h2 = window.__mockapi.addJob({ tab: 'delivery', category: 'lalamove', note: 'HF-lala', photos: ['hl1'], thumbs: ['hlt1'] });
    const h3 = window.__mockapi.addJob({ tab: 'postage', category: '', note: 'HF-post', photos: ['hp1', 'hp2'], thumbs: ['hpt1', 'hpt2'], jsCount: 1 });
    [h1, h2, h3].forEach(h => window.__mockapi.updateStatus(h.id, 'done', 'p', 'pt', null));
  });
  await page.fill('#history-q', 'HF-');
  await page.click('#history-overlay .btn.blue');
  await sleep(400);
  check((await page.locator('#history-results .h-card').count()) === 3, 'search finds all 3 seeded jobs');
  await page.click('#hist-tabs button[data-t="delivery"]');
  await sleep(400);
  check(await page.locator('#hist-cats').isVisible(), 'Delivery shows its sub-choices (Lalamove/Bus/Pickup)');
  check((await page.locator('#history-results .h-card').count()) === 2, 'Delivery filter narrows to 2');
  await page.click('#hist-cats button[data-c="bus"]');
  await sleep(400);
  check((await page.locator('#history-results .h-card').count()) === 1 &&
        (await page.locator('#history-results').textContent()).indexOf('HF-bus') >= 0,
    'Bus sub-choice → only the bus job');
  await page.click('#hist-tabs button[data-t="postage"]');
  await sleep(400);
  check(!await page.locator('#hist-cats').isVisible(), 'sub-choices hide for Postage');
  check((await page.locator('#history-results .h-card').count()) === 1, 'Postage filter → 1 result');
  check((await page.locator('#history-results .h-card .h-drive').count()) === 1,
    "job card has an 'Open this job in Drive' link");
  check((await page.locator('#history-results .h-card .h-drive').getAttribute('href')).indexOf('drive.google.com/drive/folders/') >= 0,
    'link points to the Drive folder');
  check((await page.locator('#history-results .h-drive.master').count()) === 1,
    "master 'Delivery Check' Drive link shown on top");
  await page.click('#hist-tabs button[data-t=""]');
  await sleep(300);
  await page.fill('#history-q', '');
  await page.evaluate(() => { // tidy the seeded filter jobs so later sections see their expected state
    window.__mockdb.jobs.forEach(j => { if (j.note && j.note.indexOf('HF-') === 0) j.status = 'archived'; });
  });
  await page.click('#history-overlay .x-close');
  await sleep(200);
  await page.evaluate(() => setRole('staff', ''));
  await sleep(200);
  check(await menuItemVisible('#history-btn'), 'staff sees the History button too (read-only evidence)');
  // staff never sees the 🗑️ Deleted record
  await viaMenu('#history-btn');
  await sleep(400);
  check(!(await page.locator('#hist-del-btn').isVisible()), 'staff does NOT see the 🗑️ Deleted tab');
  await page.click('#history-overlay .x-close');
  await sleep(200);
  await page.evaluate(() => setRole('admin', '1234'));
  await sleep(200);

  console.log('\n-- 🗑️ Deleted record: soft delete + undo --');
  const delJob = await page.evaluate(() => {
    const j = window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Oops deleted', customer: 'OOPS CO', photos: ['od1'], thumbs: ['od1'] });
    window.__mockapi.deleteJob(j.id, '1234');
    refresh();
    return j;
  });
  await sleep(500);
  check((await page.locator('#delivery-list').textContent()).indexOf('Oops deleted') < 0,
    'deleted job is OFF the board');
  await viaMenu('#history-btn');
  await sleep(400);
  check(await page.locator('#hist-del-btn').isVisible(), 'admin sees the 🗑️ Deleted tab in Evidence History');
  await page.click('#hist-del-btn');
  await sleep(500);
  const delCard = page.locator('#history-results .h-card').filter({ hasText: 'Oops deleted' });
  check((await delCard.count()) === 1, 'the deleted job is on record there');
  check((await delCard.textContent()).indexOf('🗑️ Deleted') >= 0, 'marked 🗑️ Deleted with when');
  check((await delCard.locator('button:has-text("Restore")').count()) === 1, 'with a ↩️ Restore button');
  await delCard.locator('button:has-text("Restore")').click();
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Oops deleted');
    return j && j.status === 'pending';
  }), 'Restore puts the job back to its old status on the server');
  check((await page.locator('#history-results').textContent()).indexOf('Oops deleted') < 0,
    'and it leaves the Deleted record');
  await page.click('#hist-tabs button[data-t=""]'); // back to All for later sections
  await sleep(300);
  await page.click('#history-overlay .x-close');
  await sleep(400);
  check((await page.locator('#delivery-list').textContent()).indexOf('Oops deleted') >= 0,
    'the job is BACK on its board');
  await page.evaluate(() => { // tidy
    const j = window.__mockdb.jobs.find(x => x.note === 'Oops deleted');
    if (j) j.status = 'archived';
    refresh();
  });
  await sleep(400);

  console.log('\n-- 📊 admin stats: all 4 pages at a glance --');
  check(await menuItemVisible('#stats-btn'), 'admin sees the Stats button');
  await viaMenu('#stats-btn');
  await sleep(300);
  check(await page.locator('#stats-overlay').isVisible(), 'stats window opens');
  check((await page.locator('#stats-body .st-card').count()) === 5, 'one card per page (Checking, Delivery, Postage, Defect, Test)');
  const stTxt = await page.locator('#stats-body').textContent();
  check(stTxt.indexOf('Checking') >= 0 && stTxt.indexOf('Delivery') >= 0 &&
        stTxt.indexOf('Postage') >= 0 && stTxt.indexOf('Defect') >= 0, 'all 4 sections named');
  const stExpect = await page.evaluate(() => {
    const d = window.__kilang.jobs.delivery;
    return {
      pend: String(d.filter(j => j.status === 'pending').length),
      done: String(d.filter(j => j.status === 'done').length)
    };
  });
  const dNums = await page.locator('#stats-body .st-card').nth(1).locator('.st-cell .n').allTextContents();
  check(dNums[0] === stExpect.pend && dNums[1] === stExpect.done,
    'delivery numbers match the live board (' + dNums.join('/') + ')');
  check((await page.locator('#stats-body .st-bar').count()) === 5, 'progress bar on every page');
  await page.click('#stats-overlay .x-close');
  await sleep(200);
  await page.evaluate(() => setRole('staff', ''));
  await sleep(200);
  check(!(await menuItemVisible('#stats-btn')), 'staff does NOT see the Stats button');
  await page.evaluate(() => setRole('admin', '1234'));
  await sleep(200);

  console.log('\n-- 👤 customer name field (delivery & postage) --');
  await page.click('#nav-delivery');
  await sleep(400);
  await page.click('#nav-post');
  await sleep(200);
  check(await page.locator('#customer-wrap').isVisible(), 'customer field shows for delivery');
  await page.setInputFiles('#photos-file', IMG);
  await sleep(500);
  await page.click('#upload-cats button[data-cat="pickup"]');
  await page.fill('#upload-customer', 'Nurul Syifa');
  await openOpts();
  await page.fill('#upload-note', 'Cust-test 2 jersey');
  await page.click('#btn-submit');
  await sleep(800);
  check(await page.evaluate(() => window.__mockdb.jobs.some(j => j.note === 'Cust-test 2 jersey' && j.customer === 'Nurul Syifa')),
    'customer stored on the server');
  const custCard = page.locator('#delivery-list .card').filter({ hasText: 'Cust-test' });
  check((await custCard.locator('.chip.cust').textContent()).indexOf('Nurul Syifa') >= 0,
    'card shows the 👤 customer chip');
  await page.click('#nav-post');
  await sleep(200);
  await page.setInputFiles('#photos-file', IMG2);
  await sleep(500);
  await page.click('#upload-cats button[data-cat="bus"]');
  await openOpts();
  await page.fill('#upload-note', 'Blank-cust');
  await page.click('#btn-submit');
  await sleep(400);
  check((await page.locator('#toast').textContent()).indexOf('customer name') >= 0 &&
        await page.locator('#upload-overlay').isVisible(),
    'posting with NO name is blocked — must tap an agent or type a customer');
  await page.fill('#upload-customer', 'Kak Ros');
  await page.click('#btn-submit');
  await sleep(800);
  check(await page.evaluate(() => window.__mockdb.jobs.some(j => j.note === 'Blank-cust' && j.customer === 'Kak Ros')),
    'typed customer name saves the post');
  await viaMore(custCard, '.jm-edit');
  await sleep(300);
  check((await page.locator('#upload-customer').inputValue()) === 'Nurul Syifa', 'edit window prefills the customer');
  await page.click('#upload-overlay .x-close');
  await sleep(200);
  await page.click('#nav-want');
  await sleep(300);
  await page.click('#nav-post');
  await sleep(200);
  check(!await page.locator('#customer-wrap').isVisible(), 'no customer field on Checking');
  await page.click('#upload-overlay .x-close');
  await sleep(200);
  await page.click('#nav-delivery');
  await sleep(300);
  await viaMenu('#history-btn');
  await sleep(500);
  await page.fill('#history-q', 'nurul syifa');
  await page.click('#history-overlay .btn.blue');
  await sleep(500);
  check((await page.locator('#history-results .h-card').count()) === 0,
    'a job WITHOUT a proof photo is NOT evidence (not listed)');
  await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Cust-test 2 jersey');
    window.__mockapi.updateStatus(j.id, 'done', 'p', 'pt', null);
  });
  await page.click('#history-overlay .btn.blue');
  await sleep(500);
  check((await page.locator('#history-results .h-card').count()) === 1 &&
        (await page.locator('#history-results .h-card').first().textContent()).indexOf('👤 Nurul Syifa') >= 0,
    'once the proof is taken, History finds it by CUSTOMER name');
  await page.click('#history-overlay .x-close');
  await sleep(200);

  console.log('\n-- ⚡ agent quick-pick chips --');
  await page.click('#nav-delivery');
  await sleep(300);
  await page.click('#nav-post');
  await sleep(250);
  check((await page.locator('#agent-chips .agent-chip').count()) >= 6, 'agent buttons show in the post window');
  check((await page.locator('#agent-chips .agent-chip').first().textContent()) === 'SN', 'first agent is SN');
  await page.locator('#agent-chips .agent-chip', { hasText: 'Lanyard Malaya' }).click();
  check((await page.locator('#upload-customer').inputValue()) === 'Lanyard Malaya', 'one tap fills the name');
  check((await page.locator('#agent-chips .agent-chip.active').textContent()) === 'Lanyard Malaya', 'tapped chip highlights');
  await page.locator('#agent-chips .agent-chip.active').click();
  check((await page.locator('#upload-customer').inputValue()) === '', 'tapping the same chip again clears it');
  await page.locator('#agent-chips .agent-chip', { hasText: 'SN' }).first().click();
  await page.setInputFiles('#photos-file', IMG);
  await sleep(500);
  await page.click('#upload-cats button[data-cat="bus"]');
  await openOpts();
  await page.fill('#upload-note', 'Agent-test');
  await page.click('#btn-submit');
  await sleep(800);
  check(await page.evaluate(() => window.__mockdb.jobs.some(j => j.note === 'Agent-test' && j.customer === 'SN')),
    'posted with the tapped agent (SN)');
  await page.click('#nav-post');
  await sleep(250);
  check((await page.locator('#agent-chips .agent-chip').count()) === 6,
    'ONLY the 6 agents are buttons — customers are typed, not picked');
  await page.fill('#upload-customer', 'Walk-in Customer');
  check((await page.locator('#agent-chips .agent-chip.active').count()) === 0,
    'typing a customer name deselects all agent buttons');
  await page.click('#upload-overlay .x-close');
  await sleep(200);

  console.log('\n-- 🔗 check-first pipeline: prepare → ❤️ → auto-push --');
  await page.click('#nav-want');
  await sleep(400);
  await page.click('#nav-post');
  await sleep(250);
  check(await page.locator('#next-wrap').isVisible(), "Checking post has 'After check ✅ send to'");
  check(!await page.locator('#customer-wrap').isVisible(), 'plain check: no customer section');
  await page.click('#next-chips button[data-next="delivery"]');
  await sleep(200);
  check(await page.locator('#next-cats').isVisible(), 'choosing Delivery reveals the method choices');
  await openOpts();
  check(await page.locator('#customer-wrap').isVisible() && await page.locator('#due-wrap').isVisible(),
    'customer + Ready-by appear for the pipeline');
  await page.setInputFiles('#photos-file', [IMG, IMG2]);
  await sleep(600);
  await openOpts();
  await page.fill('#upload-note', 'Pipe-test 30 jersey');
  await page.click('#btn-submit');
  await sleep(300);
  check((await page.locator('#toast').textContent()).indexOf('method') >= 0, 'blocked without a delivery method');
  await page.click('#next-cats button[data-ncat="bus"]');
  await page.click('#btn-submit');
  await sleep(300);
  check((await page.locator('#toast').textContent()).indexOf('customer name') >= 0, 'blocked without agent/customer');
  await page.locator('#agent-chips .agent-chip', { hasText: 'SN' }).first().click();
  await page.click('#btn-submit');
  await sleep(900);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Pipe-test 30 jersey');
    return !!(j && j.tab === 'want' && j.nextTab === 'delivery' && j.nextCategory === 'bus' && j.customer === 'SN');
  }), 'prepared check stored with its next step');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('after ✅') >= 0,
    'swipe deck shows where the job goes after the check');
  check(await page.evaluate(() => window.__mockdb.jobs.filter(j => j.tab === 'delivery' && j.note === 'Pipe-test 30 jersey').length === 0),
    'nothing on Delivery before the check');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(200);
  let pb = await page.locator('#topcard').boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(pb.x + pb.width / 2 + i * 25, pb.y + pb.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(800);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.tab === 'delivery' && x.note === 'Pipe-test 30 jersey');
    return !!(j && j.status === 'pending' && j.fromCheck && j.customer === 'SN' && j.category === 'bus');
  }), '❤️ auto-pushed the job to Delivery with the prepared details');
  await page.click('#nav-delivery');
  await sleep(500);
  check((await page.locator('#delivery-list .card').filter({ hasText: 'Pipe-test' }).locator('.meta').textContent()).indexOf('passed check') >= 0,
    "Delivery card wears '✅ passed check'");
  await page.click('#nav-want');
  await sleep(400);
  check(await page.locator('#undo-bar').isVisible(), 'undo bar available after the swipe');
  await clickSafe(page.locator('#undo-bar button'));
  await sleep(700);
  check(await page.evaluate(() => window.__mockdb.jobs.filter(j => j.tab === 'delivery' && j.note === 'Pipe-test 30 jersey').length === 0),
    'UNDO pulled the pushed job back off Delivery');
  check((await page.locator('#topcard').count()) === 1, 'jobsheet back in the deck');
  pb = await page.locator('#topcard').boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(pb.x + pb.width / 2 + i * 25, pb.y + pb.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(800);
  check(await page.evaluate(() => window.__mockdb.jobs.filter(j => j.tab === 'delivery' && j.note === 'Pipe-test 30 jersey' && j.status === 'pending').length === 1),
    're-swipe ❤️ pushes a fresh job again');
  await page.evaluate(() => { // tidy for later sections
    window.__mockdb.jobs.forEach(j => { if (j.note === 'Pipe-test 30 jersey') j.status = 'archived'; });
  });

  console.log('\n-- 🏷️ Checking → Postage: waybill up front, carried through the check --');
  await page.click('#nav-want');
  await sleep(400);
  await page.click('#nav-post');
  await sleep(250);
  check(await page.locator('#generic-photos').isVisible() && !await page.locator('#postage-groups').isVisible(),
    'plain check: ONE photo list, no waybill group');
  await page.setInputFiles('#photos-file', [IMG]);
  await sleep(600);
  await page.click('#next-chips button[data-next="postage"]');
  await sleep(250);
  check(await page.locator('#postage-groups').isVisible() && !await page.locator('#generic-photos').isVisible(),
    'choosing 📦 Postage reveals the 📄 Jobsheet | 🏷️ Waybill groups');
  check((await page.locator('#js-thumbs .thumb').count()) === 1,
    'the photo already picked moved to the Jobsheet side (not lost)');
  check((await page.locator('#wb-label').textContent()).indexOf('optional') >= 0,
    'waybill is marked optional here — the sticker may not be printed yet');
  await page.setInputFiles('#wb-file', [IMG2]);
  await sleep(600);
  check((await page.locator('#wb-thumbs .thumb').count()) === 1, 'waybill sticker added on the Checking post');
  await page.locator('#agent-chips .agent-chip', { hasText: 'Affa' }).first().click();
  await openOpts();
  await page.fill('#upload-note', 'WB-pipe 12 tee');
  check((await page.locator('#btn-submit').textContent()).indexOf('📦 Postage') >= 0,
    'the Post button SAYS it goes to Postage — the choice is confirmed before posting');
  // the "send to" choice sits ABOVE the photos: picking it must not move it
  check(await page.evaluate(() =>
    document.getElementById('next-wrap').compareDocumentPosition(document.getElementById('postage-groups')) & Node.DOCUMENT_POSITION_FOLLOWING),
    'send-to chips come BEFORE the photo groups (no jump under the finger)');
  await page.click('#btn-submit');
  await sleep(1100);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'WB-pipe 12 tee');
    return !!(j && j.tab === 'want' && j.nextTab === 'postage' && j.jsCount === 1 && j.photoIds.length === 2);
  }), 'check stored with jobsheet + waybill and the split remembered');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('👤 Affa') >= 0,
    'the swipe deck shows the customer name (it used to show nothing)');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(200);
  pb = await page.locator('#topcard').boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(pb.x + pb.width / 2 + i * 25, pb.y + pb.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(900);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.tab === 'postage' && x.note === 'WB-pipe 12 tee');
    return !!(j && j.jsCount === 1 && j.photoIds.length === 2 && j.fromCheck);
  }), '❤️ carried the waybill AND the split forward to Postage');
  check((await page.locator('#want-responded .card').filter({ hasText: 'WB-pipe' }).locator('.chip.cust').textContent()).indexOf('Affa') >= 0,
    'the ❤️ Got It card on Checking shows the customer too');

  console.log('\n-- ⏱️ a refresh already in flight must not flip back a change made after it left --');
  await page.click('#nav-post'); await sleep(250);
  await page.setInputFiles('#photos-file', [IMG]); await sleep(600);
  await openOpts();
  await page.fill('#upload-note', 'Race jobsheet');
  await page.click('#btn-submit'); await sleep(1000);
  const raceId = await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Race jobsheet').id);
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  // fire a refresh (150 ms mock latency), then swipe ❤️ 30 ms later — the
  // refresh answer still says 'pending' and lands AFTER the local change
  await page.evaluate(id => {
    refresh();
    setTimeout(() => markJob(id, 'got'), 30);
  }, raceId);
  await sleep(1200);
  check(await page.evaluate(id => window.__kilang.jobs.want.find(j => j.id === id).status === 'got', raceId),
    'the ❤️ survived the stale refresh answer (no flip back to pending)');
  check((await page.locator('#topcard').count()) === 0 || (await page.locator('#topcard').getAttribute('data-id')) !== raceId,
    'the jobsheet did NOT reappear on the swipe deck');
  await page.evaluate(id => { window.__mockdb.jobs.forEach(j => { if (j.id === id) j.status = 'archived'; }); }, raceId);

  console.log('\n-- ⏱️ a refresh must WAIT for a ❤️ still saving (the "pushed job missing" race) --');
  const race2Id = await page.evaluate(() => {
    const j = window.__mockapi.addJob({ tab: 'want', category: '', note: 'Race2 pipeline job',
      customer: 'SN', photos: ['r2p'], thumbs: ['r2t'], jsCount: 1, nextTab: 'postage' });
    return j.id;
  });
  await page.evaluate(() => refresh()); await sleep(800);
  // the ❤️ takes 2.5s to commit on the server; a refresh fires right after
  // the swipe and its answer arrives long before the commit
  await page.evaluate(id => {
    window.__mocklat = Object.assign(window.__mocklat || {}, { updateStatus: 2500, getAllData: 100 });
    markJob(id, 'got');
    refresh();
  }, race2Id);
  await sleep(4500); // let the deferred refresh re-ask after the commit
  await page.evaluate(() => { delete window.__mocklat.updateStatus; delete window.__mocklat.getAllData; });
  check(await page.evaluate(id => window.__kilang.jobs.want.find(j => j.id === id).status === 'got', race2Id),
    'the ❤️ survived a refresh whose answer arrived before the server committed');
  check(await page.evaluate(() =>
    window.__kilang.jobs.postage.some(j => j.note === 'Race2 pipeline job') &&
    window.__mockdb.jobs.some(j => j.tab === 'postage' && j.note === 'Race2 pipeline job')),
    'the pushed parcel is on the Postage board locally AND on the server');
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => { if (j.note === 'Race2 pipeline job') j.status = 'archived'; }); });
  await page.evaluate(() => refresh()); await sleep(500);

  console.log('\n-- 🚨 Checking → Defect AND Postage (one job, two boards) --');
  await page.click('#nav-want'); await sleep(300);
  await page.click('#nav-post'); await sleep(250);
  await page.click('#next-chips button[data-next="postage"]'); await sleep(200);
  check(!await page.locator('#deftype-wrap').isVisible(), 'no Designer/Production question while the job is not a defect');
  await page.click('#also-defect-btn'); await sleep(200);
  check(await page.locator('#also-defect-btn').evaluate(b => b.classList.contains('active')), 'the "+ Also check for Defect" toggle lights up');
  check(await page.locator('#deftype-wrap').isVisible() && (await page.locator('#deftype-row .deftype-btn').count()) === 2,
    '🚨 ticking Defect asks "Whose defect?" — 🎨 Designer | 🏭 Production');
  check((await page.locator('#deftype-row .deftype-btn.active').count()) === 0, 'neither is pre-selected (it must be a real choice)');
  check((await page.locator('#btn-submit').textContent()).indexOf('📦 Postage + 🚨 Defect') >= 0, 'Post button names BOTH destinations');
  await page.setInputFiles('#js-file', [IMG]); await sleep(600);
  await page.setInputFiles('#wb-file', [IMG2]); await sleep(600);
  await page.locator('#agent-chips .agent-chip', { hasText: 'SN' }).first().click();
  await openOpts();
  await page.fill('#upload-note', 'Both-boards 8 polo');
  await page.click('#btn-submit'); await sleep(300);
  check(await page.locator('#upload-overlay').isVisible() && (await page.locator('#toast').textContent()).indexOf('Designer or') >= 0,
    'cannot post a defect without saying whose it is');
  await page.click('#deftype-row .deftype-btn[data-dtype="production"]'); await sleep(150);
  check(await page.locator('#deftype-row .deftype-btn[data-dtype="production"]').evaluate(b => b.classList.contains('active')) &&
    (await page.locator('#deftype-row .deftype-btn.active').count()) === 1, '🏭 Production lights up (one choice at a time)');
  await page.click('#btn-submit'); await sleep(1100);
  check(await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Both-boards 8 polo' && x.tab === 'want').defectType === 'production'),
    'the check is saved as a 🏭 Production defect');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('→📦🚨🏭 after ✅') >= 0, 'swipe deck shows →📦🚨🏭');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; }); await sleep(200);
  pb = await page.locator('#topcard').boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(pb.x + pb.width / 2 + i * 25, pb.y + pb.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(900);
  check(await page.evaluate(() => {
    const js = window.__mockdb.jobs.filter(x => x.note === 'Both-boards 8 polo');
    const p = js.find(x => x.tab === 'postage'), d = js.find(x => x.tab === 'defect');
    return !!(p && d && p.photoIds.length === 2 && d.photoIds.length === 1 && d.jsCount === 1 && d.fromCheck);
  }), '❤️ created BOTH: the parcel (jobsheet + waybill) and the Defect check (jobsheet only)');
  check(await page.evaluate(() => {
    const js = window.__mockdb.jobs.filter(x => x.note === 'Both-boards 8 polo');
    return js.find(x => x.tab === 'defect').defectType === 'production' && !js.find(x => x.tab === 'postage').defectType;
  }), 'the Defect job inherits 🏭 Production (the parcel carries no label)');
  check((await page.locator('#toast').textContent()).indexOf('Postage + Defect') >= 0, 'toast says sent to Postage + Defect');
  await page.click('#nav-defect'); await sleep(600);
  const dCard = page.locator('#defect-list .card').filter({ hasText: 'Both-boards' }).first();
  check((await dCard.count()) === 1, 'the job shows on the Defect board');
  check((await dCard.locator('.chip.dt-production').count()) === 1, 'its card wears the 🏭 Production chip');
  check((await dCard.locator('.lost-photo.waiting').textContent()).indexOf('Check it') >= 0, 'its Defect side reads "Check it — proof when done"');
  await page.click('#nav-postage'); await sleep(500);
  check((await page.locator('#postage-list .card').filter({ hasText: 'Both-boards' }).count()) === 1, 'and on the Postage board too');
  await page.click('#nav-want'); await sleep(400);
  const bbMeta = await page.locator('#want-responded .card').filter({ hasText: 'Both-boards' }).locator('.meta').textContent();
  check(bbMeta.indexOf('Postage: ⏳ To Do') >= 0 && bbMeta.indexOf('+ Defect') >= 0,
    'Got It card shows the pushed parcel LIVE state (Postage: ⏳ To Do · + Defect)');
  // the pushed parcel finishes, goes by bus, or leaves the board — the
  // Got It card must SAY so instead of a frozen "sent to Postage"
  await page.evaluate(() => {
    const d = window.__mockdb.jobs.find(x => x.tab === 'postage' && x.note === 'Both-boards 8 polo');
    window.__mockapi.updateStatus(d.id, 'done', 'p', 'pt', null);
    window.__mockapi.markSentJnt(d.id);
  });
  await page.evaluate(() => refresh()); await sleep(600);
  check((await page.locator('#want-responded .card').filter({ hasText: 'Both-boards' }).locator('.meta').textContent()).indexOf('✔ Sent to J&T') >= 0,
    '…and updates to ✔ Sent to J&T once the parcel goes out');
  await page.evaluate(() => {
    const d = window.__mockdb.jobs.find(x => x.tab === 'postage' && x.note === 'Both-boards 8 polo');
    d.status = 'archived'; // cleared / hidden
  });
  await page.evaluate(() => refresh()); await sleep(600);
  check((await page.locator('#want-responded .card').filter({ hasText: 'Both-boards' }).locator('.meta').textContent()).indexOf('no longer on the board') >= 0,
    '…and says "no longer on the board" when the parcel was cleared or hidden');
  // put the parcel back exactly as pushed, for the UNDO test below
  await page.evaluate(() => {
    const d = window.__mockdb.jobs.find(x => x.tab === 'postage' && x.note === 'Both-boards 8 polo');
    d.status = 'pending'; d.doneAt = ''; d.proofPhotoId = ''; d.proofThumbId = ''; d.sentAt = '';
  });
  await page.evaluate(() => refresh()); await sleep(600);
  await clickSafe(page.locator('#undo-bar button')); await sleep(800);
  check(await page.evaluate(() => window.__mockdb.jobs.filter(x => x.note === 'Both-boards 8 polo' && x.tab !== 'want').length === 0),
    'UNDO pulled back BOTH pushed jobs');
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => { if (j.note === 'Both-boards 8 polo') j.status = 'archived'; }); });

  console.log('\n-- 🏷️ both photos under Jobsheet by mistake → the form ASKS before posting --');
  await page.click('#nav-want'); await sleep(300);
  await page.click('#nav-post'); await sleep(250);
  await page.click('#next-chips button[data-next="postage"]'); await sleep(200);
  await page.setInputFiles('#js-file', [IMG, IMG2]); await sleep(900); // multi-select: both under Jobsheet
  await page.locator('#agent-chips .agent-chip', { hasText: 'SN' }).first().click();
  await openOpts();
  await page.fill('#upload-note', 'Mis-filed 3 tee');
  await page.click('#btn-submit'); await sleep(300);
  check(await page.locator('#confirm-overlay').isVisible(), 'Post asks: is the LAST photo the waybill sticker?');
  check((await page.locator('#confirm-no').textContent()).indexOf('all jobsheet') >= 0, 'the other answer reads "all jobsheet" (not Cancel)');
  await page.click('#confirm-yes'); await sleep(1300);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Mis-filed 3 tee');
    return !!(j && j.jsCount === 1 && j.photoIds.length === 2);
  }), '"Yes" moved the last photo to Waybill — saved as Jobsheet 1 + Waybill 1');
  check((await page.locator('#confirm-no').textContent()) === 'Cancel', 'confirm box is back to a plain Cancel for the next use');
  // change of mind: Postage → Delivery → Postage must NOT collapse the split
  await page.click('#nav-post'); await sleep(250);
  await page.click('#next-chips button[data-next="postage"]'); await sleep(200);
  await page.setInputFiles('#js-file', [IMG]); await sleep(600);
  await page.setInputFiles('#wb-file', [IMG2]); await sleep(600);
  await page.click('#next-chips button[data-next="delivery"]'); await sleep(200);
  check((await page.locator('#upload-thumbs .thumb').count()) === 2, 'switching to Delivery shows both in one list');
  await page.click('#next-chips button[data-next="postage"]'); await sleep(200);
  check((await page.locator('#js-thumbs .thumb').count()) === 1 && (await page.locator('#wb-thumbs .thumb').count()) === 1,
    'switching back to Postage restores Jobsheet 1 | Waybill 1 (no collapse)');
  // "No — all jobsheet" posts as-is, once, without asking again
  await page.click('#wb-thumbs .thumb-move'); await sleep(200); // ⬆️ To Jobsheet → 2 | 0
  await page.locator('#agent-chips .agent-chip', { hasText: 'SN' }).first().click();
  await openOpts();
  await page.fill('#upload-note', 'Two pages 4 cap');
  await page.click('#btn-submit'); await sleep(300);
  check(await page.locator('#confirm-overlay').isVisible(), 'asks again for a fresh post');
  await page.click('#confirm-no'); await sleep(1300);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Two pages 4 cap');
    return !!(j && j.jsCount === 2 && j.photoIds.length === 2);
  }), '"No — all jobsheet" posts both as jobsheet pages');
  check(!await page.locator('#upload-overlay').isVisible(), 'and the post window closed (no re-ask loop)');
  // an already-misfiled parcel on the Postage board says how to fix it
  await page.evaluate(() => {
    const src = window.__mockdb.jobs.find(j => j.note === 'Two pages 4 cap');
    window.__mockdb.jobs.push(Object.assign({}, src, { id: 'misf1', tab: 'postage', note: 'Misfiled parcel 9', nextTab: '', alsoDefect: false }));
  });
  await page.evaluate(() => refresh()); await sleep(700);
  await page.click('#nav-postage'); await sleep(500);
  const mfCard = page.locator('#postage-list .card').filter({ hasText: 'Misfiled parcel' }).first();
  check((await mfCard.locator('.lost-photo.waiting').textContent()).indexOf('To Waybill') >= 0,
    'its empty Waybill side says "2 photos under Jobsheet — ✏️ Edit → ⬇️ To Waybill"');
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => {
    if (j.note === 'Mis-filed 3 tee' || j.note === 'Two pages 4 cap' || j.note === 'Misfiled parcel 9') j.status = 'archived';
  }); });
  await page.click('#nav-postage');
  await sleep(600);
  const wbCard = page.locator('#postage-list .card').filter({ hasText: 'WB-pipe' }).first();
  check((await wbCard.locator('.photo-pair .lbl').allTextContents()).join('|').indexOf('Waybill') >= 0,
    'the pushed parcel shows the 📄 Jobsheet | 🏷️ Waybill split on its card');
  // sticker not printed yet: every photo is a jobsheet — the waybill side
  // must SAY so, not look like a photo that failed to upload
  await page.evaluate(() => {
    const src = window.__mockdb.jobs.find(j => j.tab === 'postage' && j.note === 'WB-pipe 12 tee');
    window.__mockdb.jobs.push(Object.assign({}, src, {
      id: 'nowb1', note: 'No-sticker-yet 5 cap', jsCount: 2, nextJobId: ''
    }));
  });
  await page.evaluate(() => refresh());
  await sleep(700);
  const nwCard = page.locator('#postage-list .card').filter({ hasText: 'No-sticker-yet' }).first();
  check((await nwCard.locator('.lost-photo.waiting').count()) === 1,
    'a parcel with no sticker yet shows the empty waybill side');
  check((await nwCard.locator('.lost-photo.waiting').textContent()).indexOf('waybill sticker') >= 0,
    "it reads 'No waybill sticker yet', not 'Photo didn't upload'");
  await page.evaluate(() => {
    window.__mockdb.jobs.forEach(j => {
      if (j.note === 'WB-pipe 12 tee' || j.note === 'No-sticker-yet 5 cap') j.status = 'archived';
    });
  });
  await page.evaluate(() => refresh());
  await sleep(500);
  await page.click('#nav-delivery');
  await sleep(300);

  console.log('\n-- stat boxes: Balance To Do vs Completed --');
  check((await page.locator('#delivery-list .stat-row').count()) === 1, 'delivery has the slim counter bar');
  check(await page.evaluate(() => document.getElementById('delivery-list').firstElementChild.className.indexOf('stat-row') >= 0),
    'boxes sit at the top, directly below the Lalamove/Bus pills');
  const st = await page.evaluate(() => {
    const d = window.__kilang.jobs.delivery;
    return { t: d.filter(j => j.status === 'pending').length, d: d.filter(j => j.status === 'done').length };
  });
  let nums = await page.locator('#delivery-list .stat-box .num').allTextContents();
  check(nums[0] === String(st.t) && nums[1] === String(st.d), 'counts correct (' + nums.join(' / ') + ')');
  const bcCard = page.locator('#delivery-list .card').filter({ hasText: 'Blank-cust' });
  await clickSafe(bcCard.locator('.btn.green').first());
  await page.setInputFiles('#proof-file', IMG3);
  await sleep(900);
  nums = await page.locator('#delivery-list .stat-box .num').allTextContents();
  check(nums[0] === String(st.t - 1) && nums[1] === String(st.d + 1),
    'finishing a job moves the counters instantly (balance -1, completed +1)');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'postage', category: '', note: 'Stat-post', photos: ['sp1', 'sp2'], thumbs: ['spt1', 'spt2'], jsCount: 1 });
  });
  await page.evaluate(() => refresh());
  await sleep(500);
  await page.click('#nav-postage');
  await sleep(500);
  const ph = await page.locator('#postage-list').innerHTML();
  check(ph.indexOf('stat-row') >= 0 && ph.indexOf('stat-row') < ph.indexOf('To Do ('),
    'postage boxes sit ABOVE the To Do section');
  // tidy the helper job so later postage sections see their expected state
  await page.evaluate(() => { window.__mockdb.jobs.find(j => j.note === 'Stat-post').status = 'archived'; });
  await page.click('#nav-delivery');
  await sleep(400);

  console.log('\n-- upload reliability: automatic retry, no lost photos --');
  await page.evaluate(() => { window.__mockfail = { addJob: 1 }; });
  await page.click('#nav-post');
  await sleep(200);
  await page.setInputFiles('#photos-file', IMG);
  await sleep(500);
  await page.click('#upload-cats button[data-cat="bus"]');
  await openOpts();
  await page.fill('#upload-note', 'Retry-post');
  await page.fill('#upload-customer', 'RT');
  await page.click('#btn-submit');
  await sleep(3000); // first try fails; the automatic retry fires at 1.5s
  check(await page.evaluate(() => window.__mockdb.jobs.filter(j => j.note === 'Retry-post').length === 1),
    'failed post retried automatically — exactly ONE job created (no duplicate)');
  await page.evaluate(() => { window.__mockfail = { addPhotoToJob: 1 }; });
  await page.click('#nav-post');
  await sleep(200);
  await page.setInputFiles('#photos-file', [IMG, IMG2]);
  await sleep(600);
  await page.click('#upload-cats button[data-cat="bus"]');
  await openOpts();
  await page.fill('#upload-note', 'Retry-photo');
  await page.fill('#upload-customer', 'RT');
  await page.click('#btn-submit');
  await sleep(3500);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Retry-photo');
    return !!(j && j.photoIds.length === 2 && j.photoIds[1]);
  }), 'failed background photo retried automatically — no need to re-upload');
  await page.evaluate(() => { window.__mockfail = {}; });

  console.log('\n-- refresh button: all 3 tabs, word label, updated-at time --');
  // seed jobs in OTHER tabs; one Refresh must pick them all up
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'want', category: '', note: 'W-seed', photos: ['w1'], thumbs: ['wt1'] });
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'D-seed', photos: ['d1'], thumbs: ['dt1'] });
    window.__mockapi.addJob({ tab: 'postage', category: '', note: 'G-seed', photos: ['g1', 'g2'], thumbs: ['gt1', 'gt2'] });
  });
  const allCalls0 = await page.evaluate(() => window.__mockcalls.filter(c => c.name === 'getAllData').length);
  await page.click('#menu-btn');
  await sleep(250);
  await page.click('#refresh-btn');
  await sleep(60); // before the mock latency elapses
  check(await page.locator('#sync-row').isVisible(), 'status row appears under the header');
  check((await page.locator('#sync-row').textContent()).indexOf('Updating') >= 0, 'shows Updating…');
  check((await page.locator('#refresh-btn').textContent()).indexOf('Refreshing') >= 0, "button reads 'Refreshing…' while working");
  await sleep(600);
  const allCalls1 = await page.evaluate(() => window.__mockcalls.filter(c => c.name === 'getAllData').length);
  check(allCalls1 === allCalls0 + 1, 'ONE server call refreshes everything');
  const allTabs = await page.evaluate(() => ({
    w: window.__kilang.jobs.want.length, d: window.__kilang.jobs.delivery.length, g: window.__kilang.jobs.postage.length
  }));
  check(allTabs.w >= 1 && allTabs.d >= 1 && allTabs.g >= 1,
    'Checking + Delivery + Postage ALL updated together (' + allTabs.w + '/' + allTabs.d + '/' + allTabs.g + ')');
  check(await page.locator('#badge-delivery').isVisible() && await page.locator('#badge-postage').isVisible(),
    'other tabs\' badges updated without visiting them');
  check((await page.locator('#refresh-btn').textContent()).indexOf('Refresh') >= 0, "button back to 'Refresh'");
  await sleep(1200);
  const syncTxt = await page.locator('#sync-row').textContent();
  check(syncTxt.indexOf('Updated at') >= 0 && /\d{1,2}:\d{2}\s(AM|PM)/.test(syncTxt),
    "shows the actual time: '" + syncTxt.trim() + "'");
  await sleep(2600);
  let staysOk = false; // photo-loading status may briefly take the row over — wait it out
  for (let t = 0; t < 12 && !staysOk; t++) {
    staysOk = await page.locator('#sync-row').isVisible() &&
      (await page.locator('#sync-row').textContent()).indexOf('Updated at') >= 0;
    if (!staysOk) await sleep(500);
  }
  check(staysOk, 'updated-at time STAYS visible (does not disappear)');

  console.log('\n-- due time: post with Ready by --');
  await page.click('#nav-delivery');
  await sleep(500);
  await page.click('#nav-post');
  await sleep(150);
  await openOpts();
  check(await page.locator('#due-wrap').isVisible(), 'Ready-by time field shows for delivery');
  await page.setInputFiles('#photos-file', IMG);
  await sleep(500);
  await page.click('#upload-cats button[data-cat="bus"]');
  await openOpts();
  await page.fill('#upload-due', '23:58');
  await openOpts();
  await page.fill('#upload-note', 'Due tonight');
  await page.fill('#upload-customer', 'DT');
  await page.click('#btn-submit');
  await sleep(700);
  check((await page.locator('#delivery-list .chip.due, #delivery-list .chip.soon, #delivery-list .chip.late').count()) >= 1,
    'Ready-by chip shows on the card');
  check(await page.evaluate(() => !!window.__mockdb.jobs.find(j => j.note === 'Due tonight' && j.dueAt)), 'deadline stored on server');

  // NEW: a deadline on ANOTHER DAY — simple Day + Month pickers, no year
  await page.click('#nav-post');
  await sleep(150);
  await openOpts();
  check(await page.locator('#upload-due-day').isVisible() && await page.locator('#upload-due-month').isVisible(),
    'Day + Month dropdowns show next to the time (no year)');
  await page.setInputFiles('#photos-file', IMG2);
  await sleep(500);
  await page.click('#upload-cats button[data-cat="bus"]');
  const tmr = await page.evaluate(() => {
    const d = new Date(Date.now() + 86400000);
    return { d: String(d.getDate()), m: String(d.getMonth()) };
  });
  await openOpts();
  await page.selectOption('#upload-due-day', tmr.d);
  await page.selectOption('#upload-due-month', tmr.m);
  await openOpts();
  await page.fill('#upload-due', '16:30');
  await openOpts();
  await page.fill('#upload-note', 'Tomorrow bus');
  await page.fill('#upload-customer', 'TB');
  await page.click('#btn-submit');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Tomorrow bus');
    return !!(j && j.dueAt > Date.now() + 12 * 3600000);
  }), "deadline stored with TOMORROW's date (year chosen automatically)");
  const tCard = page.locator('#delivery-list .card').filter({ hasText: 'Tomorrow bus' });
  check(/(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d/.test(await tCard.locator('.chip.due').textContent()),
    'chip shows the DAY for deadlines not today');
  await viaMore(tCard, '.jm-edit');
  await sleep(300);
  check((await page.locator('#upload-due-day').inputValue()) === tmr.d &&
        (await page.locator('#upload-due-month').inputValue()) === tmr.m, 'edit prefills day + month');
  check((await page.locator('#upload-due').inputValue()) === '16:30', 'edit prefills the time');
  await page.click('#upload-overlay .x-close');
  await sleep(200);

  // THE BUG: date picked but NO time — must still save and survive a re-edit
  await page.click('#nav-post');
  await sleep(150);
  await page.setInputFiles('#photos-file', IMG3);
  await sleep(500);
  await page.click('#upload-cats button[data-cat="pickup"]');
  const tod = await page.evaluate(() => {
    const d = new Date();
    return { d: String(d.getDate()), m: String(d.getMonth()) };
  });
  await openOpts();
  await page.selectOption('#upload-due-day', tod.d);
  await page.selectOption('#upload-due-month', tod.m);
  await openOpts();
  await page.fill('#upload-note', 'Date only job');
  await page.fill('#upload-customer', 'DO');
  await page.click('#btn-submit');
  await sleep(700);
  const doCard = page.locator('#delivery-list .card').filter({ hasText: 'Date only job' });
  check((await doCard.locator('.chip.due, .chip.soon').count()) === 1,
    'date WITHOUT time still saves and shows a Ready-by chip');
  check((await doCard.locator('.chip.due, .chip.soon').first().textContent()).indexOf('today') >= 0,
    "chip reads 'Ready by today'");
  await viaMore(doCard, '.jm-edit');
  await sleep(300);
  check((await page.locator('#upload-due-day').inputValue()) === tod.d &&
        (await page.locator('#upload-due-month').inputValue()) === tod.m,
    'the date is STILL there when editing again (was disappearing)');
  check((await page.locator('#upload-due').inputValue()) === '', 'no time was invented');
  await page.click('#upload-overlay .x-close');
  await sleep(200);
  // Checking tab must NOT have a due field
  await page.click('#nav-want');
  await sleep(300);
  await page.click('#nav-post');
  await sleep(150);
  check(!await page.locator('#due-wrap').isVisible(), 'no due field on the Checking tab');
  await page.click('#upload-overlay .x-close');
  await sleep(150);
  await page.click('#nav-delivery');
  await sleep(400);

  console.log('\n-- due time: LATE chip + urgency sorting --');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'No deadline', photos: ['x1'], thumbs: ['xt1'] });
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Overdue job', photos: ['x2'], thumbs: ['xt2'], dueAt: Date.now() - 3600000 });
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Soon job', photos: ['x3'], thumbs: ['xt3'], dueAt: Date.now() + 1800000 });
  });
  await viaMenu('#refresh-btn');
  await sleep(500);
  check((await page.locator('#delivery-list .chip.late').count()) === 1, 'overdue job shows red LATE chip');
  check((await page.locator('#delivery-list .chip.soon').count()) >= 1, 'due-soon job shows countdown chip');
  const firstNote = await page.locator('#delivery-list .grid .card .note').first().textContent();
  check(firstNote.indexOf('Overdue job') >= 0, 'most urgent job sorted to the top');

  console.log('\n-- ASK AGAIN: send a swiped jobsheet back to staff --');
  await page.click('#nav-want');
  await sleep(500);
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(200);
  // swipe the pending seeded jobsheet to ❤️, and seed a ❌ one on the server
  let askBox = await page.locator('#topcard').boundingBox();
  await page.mouse.move(askBox.x + askBox.width / 2, askBox.y + askBox.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(askBox.x + askBox.width / 2 + i * 25, askBox.y + askBox.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(700);
  await page.evaluate(() => {
    const jj = window.__mockapi.addJob({ tab: 'want', category: '', note: 'NS-seed', photos: ['n1'], thumbs: ['nt1'] });
    window.__mockapi.updateStatus(jj.id, 'notseen', null, null, null);
  });
  await viaMenu('#refresh-btn');
  await sleep(600);
  check((await page.locator('#want-stack-area .empty').count()) === 1, 'swipe deck empty (all jobsheets answered)');
  const askBtns = await page.locator('#want-responded .ask-btn').count();
  check(askBtns === 2, 'admin sees 🔁 Ask Again on Got It AND Not Seen cards');
  await clickSafe(page.locator('#want-responded .ask-btn').first());
  await sleep(300);
  check((await page.locator('#topcard').count()) === 1, 'jobsheet returns to the swipe deck instantly');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('📌') >= 0, 'asked-again card pinned to the FRONT of the deck');
  check((await page.locator('#badge-want').textContent()) === '1', 'Checking badge counts it as pending again');
  await sleep(300);
  check(await page.evaluate(() => window.__mockdb.jobs.filter(j => j.tab === 'want' && j.status === 'pending').length === 1),
    'server put it back to pending');
  check((await page.locator('#want-responded .ask-btn').count()) === 1, 'only 1 answered card left in status list');
  // staff must answer again — swipe it once more
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(200);
  askBox = await page.locator('#topcard').boundingBox();
  await page.mouse.move(askBox.x + askBox.width / 2, askBox.y + askBox.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(askBox.x + askBox.width / 2 + i * 25, askBox.y + askBox.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(700);
  check((await page.locator('#want-stack-area .empty').count()) === 1, 'staff answered again — deck empty');

  console.log('\n-- UNDO a wrong swipe (staff, no PIN) --');
  check((await page.locator('#nav-want .ico').textContent()) === '🔍', 'Checking tab icon is a magnifying glass');
  check(await page.locator('#undo-bar').isVisible(), 'after swiping, an UNDO bar appears');
  await page.evaluate(() => setRole('staff', '')); // undo must work WITHOUT admin
  await sleep(300);
  check(await page.locator('#undo-bar').isVisible(), 'staff sees the UNDO bar too');
  const undoCalls0 = await page.evaluate(() => window.__mockcalls.filter(c => c.name === 'undoSwipe').length);
  await clickSafe(page.locator('#undo-bar button'));
  await sleep(500);
  check((await page.locator('#topcard').count()) === 1, 'jobsheet comes BACK to the swipe deck');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('📌') >= 0,
    'returned card is at the FRONT of the deck (pinned)');
  check((await page.locator('#undo-bar').count()) === 0, 'undo bar disappears after use');
  check(await page.evaluate(() => window.__mockcalls.filter(c => c.name === 'undoSwipe').length) === undoCalls0 + 1,
    'undoSwipe called on the server (no PIN)');
  check(await page.evaluate(() => window.__mockdb.jobs.filter(j => j.tab === 'want' && j.status === 'pending').length === 1),
    'server put it back to pending');
  check((await page.locator('#badge-want').textContent()) === '1', 'Checking badge counts it again');
  // swipe it away once more so later sections start from the expected state
  await page.evaluate(() => setRole('admin', '1234'));
  await sleep(200);
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(200);
  const ub = await page.locator('#topcard').boundingBox();
  await page.mouse.move(ub.x + ub.width / 2, ub.y + ub.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(ub.x + ub.width / 2 + i * 25, ub.y + ub.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(700);
  check((await page.locator('#want-stack-area .empty').count()) === 1, 'deck empty again after re-swipe');
  await page.click('#nav-delivery');
  await sleep(500);

  console.log('\n-- photo REORDER + bigger previews in the post window --');
  await page.click('#nav-post');
  await sleep(150);
  await page.setInputFiles('#photos-file', [IMG, IMG2, IMG3]);
  await sleep(900);
  const tw = await page.locator('#upload-thumbs .thumb').first().evaluate(el => el.offsetWidth);
  check(tw >= 100, 'photo previews are bigger (' + tw + 'px) so admin can verify');
  check((await page.locator('#upload-thumbs .thumb-arrows').count()) === 3, '◀ ▶ reorder buttons on every photo');
  const order0 = await page.evaluate(() => window.__kilang.upload.photos.map(pp => pp.b64.slice(30, 50)));
  await page.locator('#upload-thumbs .thumb-wrap').first().locator('.thumb-arrows button').first().click();
  await sleep(200);
  const order1 = await page.evaluate(() => window.__kilang.upload.photos.map(pp => pp.b64.slice(30, 50)));
  check(order1[0] === order0[1] && order1[1] === order0[0], '▶ swaps photo 1 and photo 2');
  await page.locator('#upload-thumbs .thumb-wrap').nth(1).locator('.thumb-arrows button').first().click();
  await sleep(200);
  const order2 = await page.evaluate(() => window.__kilang.upload.photos.map(pp => pp.b64.slice(30, 50)));
  check(order2[0] === order0[0], '◀ moves it back — order fully controllable');
  await page.click('#upload-overlay .x-close');
  await sleep(200);

  console.log('\n-- NON-BLOCKING upload with progress pill --');
  await page.click('#nav-post');
  await sleep(150);
  await page.setInputFiles('#photos-file', [IMG, IMG2, IMG3]);
  await sleep(900);
  await page.click('#upload-cats button[data-cat="lalamove"]');
  await openOpts();
  await page.fill('#upload-note', 'Background upload');
  await page.fill('#upload-customer', 'BG');
  await page.evaluate(() => { window.__mocklat = { addJob: 400, addPhotoToJob: 400 }; });
  await page.click('#btn-submit');
  await sleep(120); // long before the 400ms server latency
  check(!await page.locator('#upload-overlay').isVisible(), 'form closes INSTANTLY');
  check(!await page.locator('#spinner').isVisible(), 'no blocking spinner during upload');
  check(await page.locator('#upload-pill').isVisible(), 'progress pill appears');
  check((await page.locator('#upload-pill').textContent()).indexOf('Uploading 3') >= 0, 'pill counts 3 photos');
  check((await page.locator('#delivery-list .chip.up').count()) === 1, 'card appears immediately with Uploading badge');
  await sleep(1500); // create(400ms) + parallel photo 2&3 (400ms) ≈ 800ms total
  check((await page.locator('#delivery-list .chip.up').count()) === 0, 'Uploading badge cleared when finished');
  const bg = await page.evaluate(() => window.__mockdb.jobs.find(j => j.note === 'Background upload'));
  check(bg && bg.photoIds.length === 3 && bg.photoIds.every(x => x), 'all 3 photos on server via PARALLEL upload (~0.8s, not 1.2s serial)');
  await page.evaluate(() => { window.__mocklat = {}; });

  console.log('\n-- tab 3: Jobsheet & Waybill groups, each multi + swipeable --');
  await page.click('#nav-postage');
  await sleep(500);
  await page.click('#nav-post');
  await sleep(150);
  check(await page.locator('#postage-groups').isVisible(), 'TWO photo groups shown: Jobsheet and Waybill');
  check(!await page.locator('#generic-photos').isVisible(), 'single picker hidden for postage');
  await page.click('#btn-submit');
  await sleep(150);
  check((await page.locator('#toast').textContent()).indexOf('Jobsheet') >= 0, 'blocked without a jobsheet photo');
  await page.setInputFiles('#js-file', [IMG, IMG2]);
  await sleep(700);
  check((await page.locator('#js-thumbs .thumb').count()) === 2, 'MULTIPLE jobsheet photos added');
  check((await page.locator('#js-thumbs .thumb-arrows').count()) === 2, 'jobsheet photos reorderable with ◀ ▶');
  await page.click('#btn-submit');
  await sleep(150);
  check((await page.locator('#toast').textContent()).indexOf('Waybill') >= 0, 'blocked without a waybill photo');
  await page.setInputFiles('#wb-file', IMG3);
  await sleep(500);
  check((await page.locator('#wb-thumbs .thumb').count()) === 1, 'waybill photo added in its own group');

  console.log('\n-- move photos BETWEEN Jobsheet and Waybill (wrong upload fix) --');
  check((await page.locator('#js-thumbs .thumb-move').count()) === 2, "jobsheet photos have '⬇️ To Waybill' buttons");
  check((await page.locator('#wb-thumbs .thumb-move').count()) === 1, "waybill photos have '⬆️ To Jobsheet' buttons");
  await page.locator('#js-thumbs .thumb-move').last().click();
  await sleep(250);
  check((await page.locator('#js-thumbs .thumb').count()) === 1 && (await page.locator('#wb-thumbs .thumb').count()) === 2,
    'one tap moves a jobsheet photo into the Waybill group');
  await page.locator('#wb-thumbs .thumb-move').last().click();
  await sleep(250);
  check((await page.locator('#js-thumbs .thumb').count()) === 2 && (await page.locator('#wb-thumbs .thumb').count()) === 1,
    'and one tap moves it back to Jobsheet');
  await page.fill('#upload-customer', 'PG');
  await page.click('#btn-submit');
  await sleep(900);
  check((await page.locator('#postage-list .photo-pair').count()) >= 1, 'card shows Jobsheet | Waybill side by side');
  check((await page.locator('#postage-list .photo-pair .lbl').first().textContent()).indexOf('Jobsheet') >= 0, 'Jobsheet label on the left');
  check((await page.locator('#postage-list .photo-pair .lbl').nth(1).textContent()).indexOf('Waybill') >= 0, 'Waybill label on the right');
  check((await page.locator('#postage-list .photo-pair .car-track').count()) === 1, 'jobsheet side is its own mini-carousel (2 pages)');
  check((await page.locator('#postage-list .photo-pair .car-dots span').count()) === 2, 'dots show 2 jobsheet pages');
  const bgJob = await page.evaluate(() => window.__mockdb.jobs.find(jj => jj.tab === 'postage' && jj.jsCount && jj.status !== 'archived'));
  check(bgJob && bgJob.jsCount === 2 && bgJob.photoIds.length === 3, 'server stored the split (2 jobsheet + 1 waybill)');
  // swipe inside the jobsheet half only
  const mini = page.locator('#postage-list .photo-pair .car-track').first();
  await mini.evaluate(el => { el.scrollLeft = el.clientWidth; });
  await sleep(400);
  check((await page.locator('#postage-list .photo-pair .car-dots span').nth(1).getAttribute('class')) === 'on',
    'swiping the jobsheet half flips to its page 2');
  // edit re-opens with the groups split correctly
  await viaMore(page.locator('#postage-list .card').first(), '.jm-edit');
  await sleep(300);
  check((await page.locator('#js-thumbs .thumb').count()) === 2 && (await page.locator('#wb-thumbs .thumb').count()) === 1,
    'editing splits photos back into their groups');
  await page.click('#upload-overlay .x-close');
  await sleep(200);
  await clickSafe(page.locator('#postage-list .btn.green').first());
  await page.setInputFiles('#proof-file', IMG);
  await sleep(800);
  check((await page.locator('#postage-list .proof').count()) === 1, 'postage proof photo works');

  console.log('\n-- 🚌 Sent bus: postage parcel goes by bus → moves to Delivery --');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'postage', category: '', note: 'Bus-instead', customer: 'RT',
      photos: ['sb1', 'sb2'], thumbs: ['sb1', 'sb2'], jsCount: 1 });
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  const sbCard = page.locator('#postage-list .card').filter({ hasText: 'Bus-instead' });
  check((await moreCount(sbCard, '.jm-sentbus')).n === 1, "pending postage card offers '🚌 Sent bus' in its ⋯ menu");
  await page.click('#nav-delivery');
  await sleep(400);
  check(await page.evaluate(() => jobMenuHtml_({ id: 'x', tab: 'delivery', status: 'pending', problem: '', photoIds: [] }).indexOf('jm-sentbus') < 0),
    'Delivery cards do NOT offer Sent bus');
  await page.click('#nav-postage');
  await sleep(400);
  await viaMore(sbCard, '.jm-sentbus');
  await page.setInputFiles('#proof-file', IMG);
  await sleep(300);
  check((await page.locator('#toast').textContent()).indexOf('bus') >= 0, 'toast says it moved to Delivery');
  check((await sbCard.count()) === 0, 'job leaves the Postage board instantly');
  await sleep(700);
  const sbJob = await page.evaluate(() => window.__mockdb.jobs.find(j => j.note === 'Bus-instead'));
  check(!!sbJob && sbJob.tab === 'delivery' && sbJob.category === 'bus' && sbJob.status === 'done' && !!sbJob.proofPhotoId,
    'server: now a DONE Delivery → Bus job WITH its proof photo');
  await page.click('#nav-delivery');
  await sleep(500);
  const sbDone = page.locator('#delivery-list .card').filter({ hasText: 'Bus-instead' });
  check((await sbDone.count()) === 1, 'job appears on the Delivery board');
  check((await sbDone.locator('.chip.bus').count()) === 1, 'with the Bus category chip');
  check((await sbDone.locator('.proof').count()) === 1, 'and its proof photo attached');
  // archive it so later sections start clean
  await page.evaluate(() => { window.__mockdb.jobs.find(x => x.note === 'Bus-instead').status = 'archived'; });
  await page.evaluate(() => refresh());
  await sleep(400);
  await page.click('#nav-postage');
  await sleep(300);

  console.log('\n-- 📦 Delivered? how + by whom, no photo → big ✔ --');
  await page.evaluate(() => {
    const d = window.__mockapi.addJob({ tab: 'delivery', category: 'lalamove', note: 'Deliv-confirm', customer: 'SN', photos: ['dc1'], thumbs: ['dc1'] });
    window.__mockapi.updateStatus(d.id, 'done', 'p', 'pt', null);
    setRole('staff', ''); // staff must be able to confirm too
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  await page.click('#nav-delivery');
  await sleep(400);
  const dcCard = page.locator('#delivery-list .card').filter({ hasText: 'Deliv-confirm' });
  check((await dcCard.locator('.btn.green').count()) === 1 &&
    (await dcCard.locator('.btn.green').textContent()).indexOf('Delivered?') >= 0,
    "done delivery card asks '📦 Delivered? Tap to confirm' (staff too)");
  await clickSafe(dcCard.locator('.btn.green'));
  await sleep(300);
  check(await page.locator('#deliv-overlay').isVisible(), 'the Delivered sheet opens');
  check((await page.locator('#deliv-via button').count()) === 4,
    'four methods: Lalamove / Bus / Self pickup / Sent personally');
  await page.click('#deliv-overlay .btn.green');
  await sleep(200);
  check((await page.locator('#toast').textContent()).indexOf('HOW') >= 0, 'blocked without choosing HOW');
  await page.click('#deliv-via button[data-v="lalamove"]');
  await page.click('#deliv-overlay .btn.green');
  await sleep(200);
  check((await page.locator('#toast').textContent()).indexOf('Bos (ZH) or Bob') >= 0, 'blocked without choosing WHO');
  await page.click('#deliv-by button[data-b="ZH"]');
  await page.click('#deliv-overlay .btn.green');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Deliv-confirm');
    return !!j.deliveredAt && j.deliveredVia === 'lalamove' && j.deliveredBy === 'ZH';
  }), 'server records how + who + timestamp — no photo anywhere');
  check((await dcCard.locator('.media-sealed .seal-tick').count()) === 1,
    'a green tick is stamped OVER the photos');
  const tickTxt = await dcCard.locator('.delivered-big').textContent();
  check((await dcCard.locator('.delivered-big .tick').count()) === 1 &&
    tickTxt.indexOf('DELIVERED') >= 0 && tickTxt.indexOf('Lalamove') >= 0 &&
    tickTxt.indexOf('Bos (ZH)') >= 0,
    'card shows the BIG ✔ with method, person and time');
  check((await dcCard.locator('.btn.green').count()) === 0, 'the Delivered button is gone — nothing left to think about');
  // the job moved into its OWN "Done & Delivered" section
  check((await page.locator('#sec-delivered-delivery').count()) === 1 &&
    (await page.locator('#sec-delivered-delivery').textContent()).indexOf('Done & Delivered') >= 0,
    "delivery has a separate '✔ Done & Delivered' section");
  check(await page.evaluate(() => {
    const sec = document.getElementById('sec-delivered-delivery');
    const grid = sec && sec.nextElementSibling;
    return !!grid && grid.textContent.indexOf('Deliv-confirm') >= 0;
  }), 'the confirmed job sits inside it, not in plain Done');
  const dcTools = await moreCount(dcCard, '.jm-deldeliv');
  check(dcTools.n === 1, '⋯ offers ↩️ Undo Delivered for wrong taps');
  await viaMore(dcCard, '.jm-deldeliv');
  await sleep(200);
  await page.click('#confirm-yes');
  await sleep(600);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Deliv-confirm');
    return j.deliveredAt === '' && j.deliveredBy === '';
  }), 'Undo clears the record');
  check((await dcCard.locator('.btn.green').count()) === 1, "the 'Delivered?' button returns");
  check((await dcCard.locator('.seal-tick').count()) === 0, 'the photo tick disappears after Undo');
  check((await page.locator('#sec-delivered-delivery').count()) === 0,
    'the Done & Delivered section empties out after Undo');
  check((await page.locator('#postage-list .delivered-big').count()) === 0, 'postage cards have no Delivered stage');
  await page.evaluate(() => {
    setRole('admin', '1234');
    window.__mockdb.jobs.find(x => x.note === 'Deliv-confirm').status = 'archived';
  });
  await page.evaluate(() => refresh());
  await sleep(400);
  await page.click('#nav-postage');
  await sleep(300);

  console.log('\n-- 📮 J&T ready count + Sent button --');
  await page.evaluate(() => {
    setRole('staff', '');
    const a = window.__mockapi.addJob({ tab: 'postage', category: '', note: 'Jnt-A', customer: 'SN', photos: ['ja1', 'ja2'], thumbs: ['ja1', 'ja2'], jsCount: 1 });
    const b = window.__mockapi.addJob({ tab: 'postage', category: '', note: 'Jnt-B', customer: 'CG', photos: ['jb1', 'jb2'], thumbs: ['jb1', 'jb2'], jsCount: 1 });
    window.__mockapi.updateStatus(a.id, 'done', 'p', 'pt', null);
    window.__mockapi.updateStatus(b.id, 'done', 'p', 'pt', null);
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  const jntReady0 = await page.evaluate(() =>
    window.__kilang.jobs.postage.filter(j => j.status === 'done' && !j.sentAt).length);
  check((await page.locator('#postage-list .jnt-bar b').textContent()) === String(jntReady0),
    'the J&T bar shows how many parcels are ready RIGHT NOW (' + jntReady0 + ')');
  const jaCard = page.locator('#postage-list .card').filter({ hasText: 'Jnt-A' });
  check((await jaCard.locator('.btn.green').count()) === 1 &&
    (await jaCard.locator('.btn.green').textContent()).indexOf('Sent') >= 0,
    "ready parcel shows '📮 Sent — given to J&T' (staff too)");
  await clickSafe(jaCard.locator('.btn.green'));
  await sleep(200);
  await page.click('#confirm-yes');
  await sleep(700);
  check(await page.evaluate(() => !!window.__mockdb.jobs.find(x => x.note === 'Jnt-A').sentAt),
    'server stamps the Sent time');
  check((await jaCard.locator('.delivered-big').textContent()).indexOf('SENT TO J&T') >= 0,
    'big ✔ SENT TO J&T appears on the job');
  check((await jaCard.locator('.media-sealed .seal-tick').count()) === 1,
    'the jobsheet + waybill photos get the green tick stamp too');
  // postage also splits into THREE sections: To Do · Done · Done & Sent
  check((await page.locator('#sec-delivered-postage').count()) === 1 &&
    (await page.locator('#sec-delivered-postage').textContent()).indexOf('Done & Sent to J&T') >= 0,
    "postage has its own '✔ Done & Sent to J&T' section");
  check(await page.evaluate(() => {
    const sec = document.getElementById('sec-delivered-postage');
    const grid = sec && sec.nextElementSibling;
    return !!grid && grid.querySelectorAll('.delivered-big').length >= 1;
  }), 'sent parcels sit inside it, clearly separated from plain Done');
  check((await page.locator('#postage-list .jnt-bar b').textContent()) === String(jntReady0 - 1),
    'the ready count drops — sent parcels are OUT of the next count');
  const jaTools = await moreCount(jaCard, '.jm-delsent');
  check(jaTools.n === 1, '⋯ offers ↩️ Undo Sent');
  await viaMore(jaCard, '.jm-delsent');
  await sleep(200);
  await page.click('#confirm-yes');
  await sleep(600);
  check((await page.locator('#postage-list .jnt-bar b').textContent()) === String(jntReady0),
    'Undo Sent puts it back in the ready count');
  await page.evaluate(() => {
    setRole('admin', '1234');
    ['Jnt-A', 'Jnt-B'].forEach(n => { const j = window.__mockdb.jobs.find(x => x.note === n); if (j) j.status = 'archived'; });
  });
  await page.evaluate(() => refresh());
  await sleep(400);

  console.log('\n-- 📷 lost photo slot: pair layout survives + Edit heals --');
  await page.evaluate(() => {
    const j = window.__mockapi.addJob({ tab: 'postage', category: '', note: 'Lost-slot', customer: 'DO',
      photos: ['q1', 'q2', 'q3'], thumbs: ['q1', 'q2', 'q3'], jsCount: 2 });
    const dbj = window.__mockdb.jobs.find(x => x.id === j.id);
    dbj.photoIds[1] = ''; dbj.thumbIds[1] = ''; // a background upload that died mid-way
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  const lsCard = page.locator('#postage-list .card').filter({ hasText: 'Lost-slot' });
  check((await lsCard.locator('.photo-pair').count()) === 1, 'card STILL shows the Jobsheet | Waybill split');
  check((await lsCard.locator('.lost-photo').count()) === 1, "empty slot shows a 'photo didn't upload' tile");
  check((await lsCard.locator('.chip.old').count()) === 1, 'warning chip points them to Edit');
  let noHang = false; // the photo-loading counter must not get stuck on the ghost id
  for (let t = 0; t < 8 && !noHang; t++) {
    noHang = (await page.locator('#sync-row').textContent()).indexOf('photos') < 0;
    if (!noHang) await sleep(500);
  }
  check(noHang, "header does NOT hang on 'Loading photos… (1 left)'");
  await viaMore(lsCard, '.jm-edit');
  await sleep(300);
  check((await page.locator('#js-thumbs .thumb').count()) === 1 && (await page.locator('#wb-thumbs .thumb').count()) === 1,
    'Edit shows only the REAL photos — no eternal Loading slot');
  await page.click('#btn-submit');
  await sleep(900);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Lost-slot');
    return j.photoIds.length === 2 && j.photoIds.every(Boolean) && j.jsCount === 1;
  }), '💾 Save heals the job on the server (ghost slot gone)');
  check((await lsCard.locator('.lost-photo').count()) === 0 && (await lsCard.locator('.photo-pair').count()) === 1,
    'card back to a clean Jobsheet | Waybill pair');
  await page.evaluate(() => { window.__mockdb.jobs.find(x => x.note === 'Lost-slot').status = 'archived'; });
  await page.evaluate(() => refresh());
  await sleep(400);

  console.log('\n-- 🔁 stuck photo auto-retry (bad Wi-Fi never loses a photo) --');
  await page.evaluate(() => { window.__UP_RETRY_BASE = 300; window.__mockfail = { addPhotoToJob: 3 }; }); // three tries in a row fail
  await page.click('#nav-post');
  await sleep(150);
  await page.setInputFiles('#js-file', IMG);
  await sleep(500);
  await page.setInputFiles('#wb-file', IMG2);
  await sleep(500);
  await page.fill('#upload-customer', 'BG');
  await openOpts();
  await page.fill('#upload-note', 'Sticky-photo');
  await page.click('#btn-submit');
  await sleep(4500); // initial try + 2 quick retries all fail → parked in the queue
  // (the ambient 25s retry timer may already have healed it — that's the
  // feature working; only nudge the queue if the photo is still missing)
  check(await page.evaluate(() => !!window.__mockdb.jobs.find(x => x.note === 'Sticky-photo')),
    'job posted despite the failed photo');
  check((await page.locator('#postage-list .card').filter({ hasText: 'Sticky-photo' }).count()) === 1,
    'job still on screen with its local preview');
  await page.evaluate(() => upKick_()); // "signal is back" — retry now
  await sleep(800);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Sticky-photo');
    return !!j && !!j.photoIds[1];
  }), 'retry queue re-uploads the stuck photo by itself');
  await page.evaluate(() => {
    window.__mockfail = null;
    window.__mockdb.jobs.find(x => x.note === 'Sticky-photo').status = 'archived';
  });
  await page.evaluate(() => refresh());
  await sleep(400);

  console.log('\n-- 🐕 an upload that NEVER answers is retried, and nothing stays stuck --');
  await page.evaluate(() => {
    window.__UP_TIMEOUT = 1000; // watchdog (2 min in real life)
    window.__mocklat = Object.assign(window.__mocklat || {}, { addPhotoToJob: 10 * 60 * 1000 }); // the call hangs
  });
  await page.click('#nav-post');
  await sleep(150);
  await page.setInputFiles('#js-file', IMG);
  await sleep(500);
  await page.setInputFiles('#wb-file', IMG2);
  await sleep(500);
  await page.fill('#upload-customer', 'HG');
  await openOpts();
  await page.fill('#upload-note', 'Hang-photo');
  await page.click('#btn-submit');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Hang-photo');
    return !!j && !j.photoIds[1];
  }), 'photo 2 is hanging — no answer, no error');
  await page.evaluate(() => { delete window.__mocklat.addPhotoToJob; }); // the network is fine again
  await sleep(2600); // watchdog gives up on the silent call → retry → lands
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Hang-photo');
    return !!j && !!j.photoIds[1];
  }), 'the watchdog retried the silent call — photo 2 arrived by itself');
  check(await page.evaluate(() => upCount_() === 0 && uploadsPending === 0 && !holdImages()),
    'nothing left pending: the pill clears and photo loading is not frozen');
  await page.evaluate(() => {
    window.__UP_TIMEOUT = 0;
    window.__mockdb.jobs.find(x => x.note === 'Hang-photo').status = 'archived';
  });
  await page.evaluate(() => refresh());
  await sleep(400);

  console.log('\n-- 📸 a PROOF photo is never thrown away on bad network --');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Proof-keep', customer: 'PK', photos: ['pk1'], thumbs: ['pk1'] });
    refresh();
  });
  await sleep(600);
  await page.click('#nav-delivery');
  await sleep(400);
  await page.evaluate(() => { window.__mockfail = { updateStatus: 4 }; }); // one more failure than the old code survived
  await clickSafe(page.locator('#delivery-list .card').filter({ hasText: 'Proof-keep' }).locator('.btn.green').first());
  await page.setInputFiles('#proof-file', IMG);
  await sleep(2200); // three failures in — the old code gave up here and put the job back in To Do
  check((await page.locator('#delivery-list .card').filter({ hasText: 'Proof-keep' }).locator('.proof').count()) === 1,
    'after 3 failed tries the job is STILL shown Done with its proof (not bounced back to To Do)');
  await sleep(5000); // 4th failure, then it gets through
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Proof-keep');
    return j.status === 'done' && !!j.proofPhotoId;
  }), 'the proof reached the server on the 5th try — no retake needed');
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Proof-keep');
    const first = j.doneAt;
    const r = window.__mockapi.updateStatus(j.id, 'done', 'again', 'again', null);
    return r.duplicate === true && r.doneAt === first && j.doneAt === first;
  }), 'a repeated Done keeps the first proof and its original time (KPI cannot move)');
  await page.evaluate(() => {
    window.__mockfail = null;
    window.__mockdb.jobs.find(x => x.note === 'Proof-keep').status = 'archived';
  });
  await page.evaluate(() => refresh());
  await sleep(400);

  console.log('\n-- 🚨 Problem page: report → office prints → solved --');
  await page.evaluate(() => { // start from a clean problem slate
    window.__mockdb.jobs.forEach(j => { if (j.status === 'notseen') j.status = 'archived'; });
    window.__mockapi.addJob({ tab: 'delivery', category: 'lalamove', note: 'Prob-deliv', customer: 'SN', photos: ['pd1'], thumbs: ['pd1'] });
    const w = window.__mockapi.addJob({ tab: 'want', category: '', note: 'Prob-check', photos: ['pw1'], thumbs: ['pw1'] });
    window.__mockapi.updateStatus(w.id, 'notseen', null, null, null);
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  await page.click('#nav-delivery');
  await sleep(400);
  const pdCard = page.locator('#delivery-list .card').filter({ hasText: 'Prob-deliv' });
  check((await moreCount(pdCard, '.jm-warn')).n === 1, "delivery card offers '❓ Haven't received' in its ⋯ menu");
  check(await page.evaluate(() => {
    const mk = t => jobMenuHtml_({ id: 'x', tab: t, status: 'pending', problem: '', photoIds: [] });
    return mk('want').indexOf('jm-warn') < 0 && mk('defect').indexOf('jm-warn') >= 0;
  }), 'checking cards do NOT (defect cards DO now)');
  await viaMore(pdCard, '.jm-warn');
  await sleep(600);
  check((await pdCard.locator('.prob-line').textContent()).indexOf('Reported at') >= 0, "card shows '🚨 Reported at <time>'");
  check((await moreCount(pdCard, '.jm-warn, .jm-sticker')).n === 0, 'report actions gone after reporting');
  check(await page.evaluate(() => window.__mockdb.jobs.find(j => j.note === 'Prob-deliv').problem === 'reported'),
    'server flagged the job');
  check((await page.locator('#problem-btn').textContent()).indexOf('(2)') > 0,
    'Problem button counts 2 (the report + the ❌ Not Seen check)');
  await page.click('#problem-btn');
  await sleep(400);
  check(await page.locator('#problem-overlay').isVisible(), 'Problem page opens');
  check((await page.locator('#problem-list .prob-card').count()) === 2, 'both problems listed');
  check(await page.evaluate(() => {
    const im = document.querySelector('#problem-list img[data-img]');
    return !!im && im.getAttribute('data-vis') === '1';
  }), 'problem photos are marked visible (overlay sits outside the lazy-load scroller)');
  await sleep(700);
  check(await page.evaluate(() => {
    const ims = document.querySelectorAll('#problem-list img[data-img]');
    return [...ims].every(im => im.src.indexOf('Loading') < 0); // placeholder says "Loading…"
  }), "problem thumbnails really download — no eternal 'Loading…'");
  check(await page.evaluate(() => {
    const bg = el => getComputedStyle(document.getElementById(el)).backgroundColor;
    return bg('upload-pill') !== 'rgb(255, 255, 255)' && bg('toast') !== 'rgb(255, 255, 255)';
  }), 'upload pill + toast are dark-on-light — never white text on a white pill');
  const probDeliv = page.locator('#problem-list .prob-card').filter({ hasText: 'Prob-deliv' });
  await probDeliv.locator('.btn.green').click();
  await page.setInputFiles('#print-file', IMG);
  await sleep(900);
  check((await page.locator('#problem-list .prob-card').count()) === 1, '✅ Solved removes the job from the Problem page');
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Prob-deliv');
    return j.problem === 'printed' && !!j.printedAt && !!j.printPhotoId;
  }), 'server: printed stamp + printing photo stored');
  await page.evaluate(() => document.getElementById('problem-overlay').classList.remove('show'));
  await sleep(200);
  check((await pdCard.locator('.proof.printed .txt').textContent()).indexOf('Printed at') >= 0,
    "delivery card now shows '🖨️ Printed at <time>'");
  check((await pdCard.locator('.proof.printed img').count()) === 1,
    'WITH the printing-status photo (tappable thumbnail)');
  await clickSafe(pdCard.locator('.proof.printed img'));
  await sleep(300);
  check(await page.locator('#viewer').isVisible(), 'tapping the printing photo opens the viewer');
  await page.evaluate(() => closeViewer());
  await sleep(200);
  await page.click('#problem-btn');
  await sleep(300);
  await page.locator('#problem-list .prob-card .btn.green').first().click();
  await page.setInputFiles('#print-file', IMG2);
  await sleep(900);
  check((await page.locator('#problem-list .empty').count()) === 1, 'Problem page empty — no problems left');
  await page.evaluate(() => document.getElementById('problem-overlay').classList.remove('show'));
  await sleep(200);
  check((await page.locator('#problem-btn').textContent()).indexOf('(') < 0, 'Problem badge cleared');

  console.log('\n-- 📝 problem info: staff write, both sides read --');
  await page.evaluate(() => {
    setRole('staff', ''); // writing info must NOT need the PIN
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Note-prob', customer: 'CG', photos: ['np1'], thumbs: ['np1'] });
  });
  await page.evaluate(() => refresh());
  await sleep(500);
  await page.click('#nav-delivery');
  await sleep(400);
  const npCard = page.locator('#delivery-list .card').filter({ hasText: 'Note-prob' });
  await viaMore(npCard, '.jm-warn'); // report it
  await sleep(500);
  await page.click('#problem-btn');
  await sleep(400);
  const npProb = page.locator('#problem-list .prob-card').filter({ hasText: 'Note-prob' });
  check((await npProb.locator('.prob-edit').count()) === 1 &&
    (await npProb.locator('.prob-edit').textContent()).indexOf('Write Problem Info') >= 0,
    "problem card has '✏️ Write Problem Info'");
  await npProb.locator('.prob-edit').click();
  await sleep(300);
  await npProb.locator('.prob-note-edit').fill('Jobsheet with Kak Ros — reprint page 2 only');
  await npProb.locator('.btn.green.small').first().click();
  await sleep(600);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Note-prob');
    return j.problemNote.indexOf('Kak Ros') >= 0;
  }), 'staff saved the info on the server (no PIN)');
  check((await npProb.locator('.prob-note').textContent()).indexOf('Kak Ros') >= 0,
    'info shows on the Problem page');
  check((await npProb.locator('.prob-edit').textContent()).indexOf('Edit Problem Info') >= 0,
    "button now reads 'Edit Problem Info'");
  await page.evaluate(() => document.getElementById('problem-overlay').classList.remove('show'));
  await sleep(300);
  check((await npCard.locator('.prob-note').textContent()).indexOf('Kak Ros') >= 0,
    'the SAME info shows on the job card — both sides read it');
  await page.evaluate(() => { // cleanup
    setRole('admin', '1234');
    window.__mockdb.jobs.find(x => x.note === 'Note-prob').status = 'archived';
  });
  await page.evaluate(() => refresh());
  await sleep(400);
  await page.click('#nav-want');
  await sleep(400);
  check((await page.locator('#want-responded .proof.printed').count()) >= 1 &&
    (await page.locator('#want-responded .proof.printed img').count()) >= 1,
    "solved ❌ Not Seen card shows '🖨️ Printed at' WITH the photo on the Checking page");
  console.log('\n-- 🏷️ No sticker: the second postage problem type --');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'postage', category: '', note: 'NoStick-test', customer: 'CG',
      photos: ['nst1', 'nst2'], thumbs: ['nst1', 'nst2'], jsCount: 1 });
  });
  await page.evaluate(() => refresh());
  await sleep(600);
  await page.click('#nav-postage');
  await sleep(400);
  const nsCard = page.locator('#postage-list .card').filter({ hasText: 'NoStick-test' });
  const nsTools = await moreCount(nsCard, '.jm-warn, .jm-sticker');
  check(nsTools.n === 2, "postage ⋯ menu has BOTH: Haven't received + No sticker");
  check(nsTools.txts.some(t => t.indexOf('No sticker') >= 0), "one of them reads 'No sticker'");
  await page.click('#nav-delivery');
  await sleep(300);
  check(await page.evaluate(() => jobMenuHtml_({ id: 'x', tab: 'delivery', status: 'pending', problem: '', photoIds: [] }).indexOf('jm-sticker') < 0),
    'delivery cards do NOT get the sticker action');
  await page.click('#nav-postage');
  await sleep(300);
  await viaMore(nsCard, '.jm-sticker');
  await sleep(600);
  check((await nsCard.locator('.prob-line').textContent()).indexOf('No sticker') >= 0,
    "card shows '🏷️ No sticker — reported at <time>'");
  check((await moreCount(nsCard, '.jm-warn, .jm-sticker')).n === 0, 'both report actions gone once reported');
  check(await page.evaluate(() => window.__mockdb.jobs.find(j => j.note === 'NoStick-test').problem === 'nosticker'),
    'server flagged it as no-sticker');
  await page.click('#problem-btn');
  await sleep(400);
  const nsProb = page.locator('#problem-list .prob-card').filter({ hasText: 'NoStick-test' });
  check((await nsProb.count()) === 1 && (await nsProb.textContent()).indexOf('No sticker') >= 0,
    "listed on the Problem page as '🏷️ No sticker'");
  await nsProb.locator('.btn.green').click();
  await page.setInputFiles('#print-file', IMG3);
  await sleep(900);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'NoStick-test');
    return j.problem === 'printed' && !!j.printedAt;
  }), 'office solves it with the printing photo, same as always');
  await page.evaluate(() => document.getElementById('problem-overlay').classList.remove('show'));
  await sleep(200);

  console.log('\n-- 🚨 typed problems: raise → edit → delete (and no more jm-nojob) --');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'postage', category: '', note: 'NoJob-test', customer: 'SN',
      photos: ['njt1', 'njt2'], thumbs: ['njt1', 'njt2'], jsCount: 1 });
    refresh();
  });
  await sleep(600);
  await page.click('#nav-postage');
  await sleep(400);
  const njCard = page.locator('#postage-list .card').filter({ hasText: 'NoJob-test' });
  check((await moreCount(njCard, '.jm-nojob')).n === 0,
    "'Got sticker, No Job' is GONE from the ⋯ menu — top button only");
  const rTools = await moreCount(njCard, '.jm-problem');
  check(rTools.n === 1 && rTools.txts.some(t => t.indexOf('Problem') >= 0),
    '⋯ menu has the 🚨 Problem button instead');
  check(await page.evaluate(() => jobMenuHtml_({ id: 'x', tab: 'want', status: 'pending', problem: '', photoIds: [] }).indexOf('jm-problem') >= 0),
    'Checking jobsheets get the 🚨 Problem button too');
  await viaMore(njCard, '.jm-problem');
  await sleep(300);
  check(await page.locator('#raise-overlay').isVisible(), 'a text box opens to type the problem');
  await page.fill('#raise-text', 'Kain salah warna');
  await page.click('#raise-save');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'NoJob-test');
    return j.problem === 'custom' && j.probLog[0].text === 'Kain salah warna';
  }), 'typed problem saved on the server');
  check((await njCard.locator('.prob-line').textContent()).indexOf('Kain salah warna') >= 0,
    'the card shows the typed problem in red (P1: …)');
  await page.click('#problem-btn');
  await sleep(400);
  const rProb = page.locator('#problem-list .prob-card').filter({ hasText: 'Kain salah warna' });
  check((await rProb.count()) === 1, 'the typed problem waits on the Problem page');
  check((await rProb.locator('button:has-text("Edit Problem")').count()) === 1 &&
        (await rProb.locator('button:has-text("Delete")').count()) === 1,
    'staff get ✏️ Edit + 🗑️ Delete on a raised problem');
  await rProb.locator('button:has-text("Edit Problem")').click();
  await sleep(300);
  check((await page.inputValue('#raise-text')) === 'Kain salah warna', 'edit opens with the current text');
  await page.fill('#raise-text', 'Kain salah warna — tukar biru');
  await page.click('#raise-save');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'NoJob-test');
    return j.probLog[0].text.indexOf('tukar biru') >= 0;
  }), 'edited text saved on the server');
  await page.locator('#problem-list .prob-card').filter({ hasText: 'tukar biru' })
    .locator('button:has-text("Delete")').click();
  await sleep(250);
  await page.click('#confirm-yes');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'NoJob-test');
    return j.problem === '' && j.probLog.length === 0;
  }), 'deleting the raise withdraws it completely');
  check((await page.locator('#problem-list .prob-card').filter({ hasText: 'NoJob-test' }).count()) === 0,
    'gone from the Problem page');

  // one-tap reports (haven't received / no sticker) get 🗑️ Delete too
  await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'NoJob-test');
    window.__mockapi.reportProblem(j.id, 'sticker');
    refresh();
  });
  await sleep(600);
  await page.evaluate(() => renderProblems());
  await sleep(300);
  const nsDel = page.locator('#problem-list .prob-card').filter({ hasText: 'NoJob-test' });
  check((await nsDel.locator('button:has-text("Delete")').count()) === 1,
    "a one-tap 'No sticker' report gets 🗑️ Delete too");
  check((await nsDel.locator('button:has-text("Edit Problem")').count()) === 0,
    '…but ✏️ Edit stays typed-problems-only');
  await nsDel.locator('button:has-text("Delete")').click();
  await sleep(250);
  await page.click('#confirm-yes');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'NoJob-test');
    return j.problem === '' && j.probLog.length === 0;
  }), 'deleted — flag cleared on the server');
  await page.evaluate(() => document.getElementById('problem-overlay').classList.remove('show'));
  await sleep(200);

  console.log('\n-- 📄 the special TOP button → red-? postage form --');
  check((await page.locator('#postage-list .sticker-bar').count()) === 1,
    'Postage page has the "Got sticker, No Job?" button at the top');
  check((await page.locator('#postage-list').textContent()).indexOf('Got sticker, No Job') >= 0,
    'button reads "Got sticker, No Job"');
  const preStick = await page.evaluate(() => window.__mockdb.jobs.length);
  await page.locator('#postage-list .sticker-bar').click();
  await sleep(400);
  check(await page.locator('#upload-overlay').isVisible(), 'the button opens a special postage form');
  check(await page.locator('#js-missing').isVisible(), 'the Jobsheet side shows the BIG RED ?');
  check(!(await page.locator('#js-add-btn').isVisible()), 'no jobsheet photo button — it does not exist yet');
  check((await page.locator('#upload-title').textContent()).indexOf('Got sticker') >= 0,
    'form title says what this report is');
  check(await page.locator('#customer-wrap').isVisible(), 'ADMIN sees the agent/customer section');
  await page.evaluate(() => closeUpload());
  await page.evaluate(() => setRole('staff', ''));
  await sleep(250);
  await page.locator('#postage-list .sticker-bar').click();
  await sleep(400);
  check(!(await page.locator('#customer-wrap').isVisible()), 'STAFF sees photos ONLY — no agent/customer');
  check(!(await page.locator('#more-row').isVisible()), '…and no Ready-by / Instruction row for staff');
  await page.setInputFiles('#wb-file', IMG2);
  await sleep(700);
  await page.click('#btn-submit');
  await sleep(900);
  check((await page.evaluate(() => window.__mockdb.jobs.length)) === preStick + 1,
    'submitting creates the job');
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs[window.__mockdb.jobs.length - 1];
    return j.tab === 'postage' && j.problem === 'nojob' && j.jsCount === 0 && j.photoIds.length === 1;
  }), 'created job: postage · flagged no-job · sticker on the Waybill side · NO jobsheet');
  check((await page.locator('#postage-list .js-q').count()) >= 1,
    "the job card shows the big red ? where the jobsheet should be");
  check((await page.locator('#postage-list .prob-line').filter({ hasText: 'Got sticker' }).count()) >= 1,
    'its card shows the "Got sticker, no jobsheet" flag');
  await page.click('#problem-btn');
  await sleep(400);
  const spCard = page.locator('#problem-list .prob-card').filter({ hasText: 'Got sticker' }).first();
  check((await spCard.count()) === 1, 'and it waits on the Problem page for the office');
  await spCard.locator('.btn.green').click();
  await page.setInputFiles('#print-file', IMG3);
  await sleep(900);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs[window.__mockdb.jobs.length - 1];
    return j.jsCount === 1 && j.photoIds.length === 2 && j.photoIds[0] === j.printPhotoId;
  }), 'solving ATTACHES the printed photo as the Jobsheet (photo #1)');
  await page.evaluate(() => document.getElementById('problem-overlay').classList.remove('show'));
  await sleep(400);
  check((await page.locator('#postage-list .js-q').count()) === 0,
    'the red ? is GONE — the real jobsheet took its place');

  console.log('\n-- 🚨 red problems, green SOLVED, P-numbers --');
  const solvedBg = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#postage-list .proof.printed')).backgroundColor);
  check(solvedBg === 'rgb(101, 163, 13)', 'the SOLVED photo block is GREEN — fixed (' + solvedBg + ')');
  check((await page.locator('#postage-list .proof.printed .txt').first().textContent()).indexOf('P1 SOLVED') >= 0,
    'the solved block names its problem — "P1 SOLVED"');
  const cycCard = page.locator('#postage-list .card').filter({ has: page.locator('.proof.printed') }).first();
  // report AGAIN — cycles must repeat until both sides are satisfied
  await page.evaluate(() => {
    const j = window.__mockdb.jobs[window.__mockdb.jobs.length - 1];
    window.__mockapi.reportProblem(j.id);
    refresh();
  });
  await sleep(600);
  check((await cycCard.locator('.prob-line').count()) === 2 && (await cycCard.locator('.proof.printed').count()) === 1,
    'history shows report A · solved A · report B — all cycles stay visible');
  const plTexts = await cycCard.locator('.prob-line').allTextContents();
  check(plTexts.some(t => t.indexOf('P1:') >= 0) && plTexts.some(t => t.indexOf('P2:') >= 0),
    'problems are NUMBERED — P1:, P2: …');
  check(plTexts.some(t => t.indexOf('❔') >= 0),
    "the ? on the red line is the WHITE ❔ — visible against red");
  const lineBg = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#postage-list .prob-line')).backgroundColor);
  check(lineBg === 'rgb(220, 38, 38)', 'the report line is BRIGHT RED (' + lineBg + ')');
  // the info note sits ABOVE its solved photo
  const orderOk = await page.evaluate(() => {
    const j = window.__mockdb.jobs[window.__mockdb.jobs.length - 1];
    return j.probLog.map(e => e.k).join(',') === 'report,solve,report';
  });
  check(orderOk, 'the server log reads report → solve → report');

  console.log('\n-- 🗑️ delete a SOLVED picture → problem reopens --');
  check((await cycCard.locator('.solve-x').count()) === 0,
    'no delete on an old solve while a newer problem (P2) is open');
  await page.evaluate(() => {
    const j = window.__mockdb.jobs[window.__mockdb.jobs.length - 1];
    window.__mockapi.solveProblem(j.id, 'pp2', 'pt2');
    refresh();
  });
  await sleep(600);
  check((await cycCard.locator('.proof.printed').count()) === 2, 'P2 solved — two green blocks on the card');
  check((await cycCard.locator('.solve-x').count()) === 1, 'the LATEST solved picture gets a 🗑️ button');
  await cycCard.locator('.solve-x').click();
  await sleep(250);
  await page.click('#confirm-yes');
  await sleep(700);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs[window.__mockdb.jobs.length - 1];
    return j.problem === 'reported' && j.probLog.length === 3;
  }), 'solve deleted on the server — P2 is OPEN again, unsolved');
  check((await cycCard.locator('.proof.printed').count()) === 1, 'back to one green block (P1 history kept)');
  check((await page.locator('#problem-btn').textContent()).indexOf('(') >= 0,
    'the Problem badge counts the reopened problem');

  console.log('\n-- 🕐 chronology lives in the ⋯ menu --');
  check((await cycCard.locator('.chrono').count()) === 0, 'no chronology clutter on the card face');
  const chronoInMenu = await moreCount(cycCard, '.jm-chrono');
  check(chronoInMenu.n === 1 && chronoInMenu.txts.some(t => t.indexOf('Chronology') >= 0),
    'the ⋯ menu has a 🕐 Chronology button');
  await viaMore(cycCard, '.jm-chrono');
  await sleep(300);
  check(await page.locator('#chrono-overlay').isVisible(), 'Chronology opens in its own window');
  const chronoTxt = await page.locator('#chrono-body').textContent();
  check(chronoTxt.indexOf('Posted') >= 0 && chronoTxt.indexOf('Problem solved') >= 0 &&
    (await page.locator('#chrono-body .ch-row').count()) === 4,
    'it lists Posted + report + solved + report, each with its timestamp');
  await page.click('#chrono-overlay .x-close');
  await sleep(250);
  check(!(await page.locator('#chrono-overlay').isVisible()), '✕ closes the chronology window');

  console.log('\n-- tap the header → glide back to the top --');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 600; });
  await page.click('#hello');
  await sleep(700);
  check((await page.evaluate(() => document.getElementById('scroller').scrollTop)) < 50,
    'tapping the top of the screen scrolls back up — no dragging needed');

  console.log('\n-- 📷 image loader self-heals: a stuck batch, a failed batch, a missing file --');
  await page.evaluate(() => {
    const now = Date.now();
    const mk = (i, thumb) => ({ id: 'ldr' + i, tab: 'delivery', category: 'bus', note: 'Loader job ' + i,
      photoIds: ['ldrp' + i], thumbIds: [thumb], status: 'pending', createdAt: now - i * 1000, doneAt: '', proofPhotoId: '', proofThumbId: '',
      dueAt: '', pinnedAt: '', jsCount: 0, customer: 'Ldr', folderId: '', nextTab: '', nextCategory: '', nextDueAt: '', nextJobId: '',
      problem: '', problemAt: '', printedAt: '', printPhotoId: '', printThumbId: '', deliveredAt: '', deliveredPhotoId: '', deliveredThumbId: '',
      problemNote: '', deliveredVia: '', deliveredBy: '', sentAt: '', probLog: [] });
    for (let i = 0; i < 6; i++) window.__mockdb.jobs.push(mk(i, 'ldrt' + i));
    window.__mockdb.jobs.push(mk(9, 'ldrt-missing-file')); // Drive file gone → server answers null
    // the first image batches HANG (a google.script.run call that never comes
    // back); watchdog + retry are sped up for the test
    window.__IMG_TIMEOUT = 1200; window.__IMG_RETRY_BASE = 200;
    window.__mocklat = Object.assign(window.__mocklat || {}, { getImagesData: 10 * 60 * 1000 });
  });
  await page.click('#nav-delivery'); await sleep(800); // refresh → render
  // like the TV: mark these photos visible by hand, then fire — the batches hang
  await page.evaluate(() => {
    document.querySelectorAll('#delivery-list img[data-img^="ldrt"]').forEach(im => im.setAttribute('data-vis', '1'));
    loadImages();
  });
  await sleep(300);
  await page.evaluate(() => { window.__mocklat.getImagesData = 150; window.__mockfail = { getImagesData: 1 }; }); // then ONE fails outright
  await sleep(5000);
  const loaderState = await page.evaluate(() => {
    const ims = Array.from(document.querySelectorAll('#delivery-list img[data-img^="ldrt"]'));
    return {
      n: ims.length,
      loaded: ims.filter(im => im.getAttribute('data-img') !== 'ldrt-missing-file' && im.src.indexOf('Loading') < 0 && im.src.indexOf('missing') < 0).length,
      missingTile: (ims.find(im => im.getAttribute('data-img') === 'ldrt-missing-file') || {}).src || '',
      missingAsked: window.__imgRequests.filter(x => x === 'ldrt-missing-file').length
    };
  });
  check(loaderState.n === 7 && loaderState.loaded === 6,
    'after a hung batch AND a failed batch, every photo still loaded by itself (' + loaderState.loaded + '/6)');
  check(decodeURIComponent(loaderState.missingTile).indexOf('Photo missing in Drive') >= 0,
    "a photo whose Drive file is gone shows 'Photo missing in Drive', not 'Loading…' forever");
  await page.evaluate(() => loadImages()); await sleep(400);
  const askedAgain = await page.evaluate(() => window.__imgRequests.filter(x => x === 'ldrt-missing-file').length);
  check(askedAgain === loaderState.missingAsked && askedAgain >= 1, 'the missing file is asked for once, never re-requested (' + askedAgain + 'x)');
  await page.evaluate(() => {
    window.__IMG_TIMEOUT = 0; window.__IMG_RETRY_BASE = 0; delete window.__mocklat.getImagesData; window.__mockfail = null;
    window.__mockdb.jobs.forEach(j => { if (String(j.id).indexOf('ldr') === 0) j.status = 'archived'; });
  });
  await page.evaluate(() => refresh()); await sleep(500);

  console.log('\n-- 🏷️ Job Name: keyed in on post, shown on card / deck / TV, carried forward --');
  await page.click('#nav-want'); await sleep(300);
  await page.click('#nav-post'); await sleep(250);
  check(await page.locator('#upload-jobname').isVisible(), 'the post window has a Job Name field');
  await page.click('#next-chips button[data-next="postage"]'); await sleep(200);
  await page.setInputFiles('#js-file', [IMG]); await sleep(600);
  await page.fill('#upload-jobname', 'JERSEY MEGA FC 30 PCS');
  await page.locator('#agent-chips .agent-chip', { hasText: 'SN' }).first().click();
  await openOpts();
  await page.fill('#upload-note', 'siap cepat');
  await page.click('#btn-submit'); await sleep(1100);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.jobName === 'JERSEY MEGA FC 30 PCS');
    return !!(j && j.tab === 'want' && j.note === 'siap cepat');
  }), 'Job Name saved on the server next to the instruction');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('JERSEY MEGA FC 30 PCS') >= 0,
    'the swipe deck caption leads with the Job Name');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('siap cepat') >= 0,
    '…and STILL shows the instruction beside it (the note must never be hidden by the name)');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; }); await sleep(200);
  pb = await page.locator('#topcard').boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(pb.x + pb.width / 2 + i * 25, pb.y + pb.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(900);
  check(await page.evaluate(() =>
    window.__mockdb.jobs.some(x => x.tab === 'postage' && x.jobName === 'JERSEY MEGA FC 30 PCS')),
    '❤️ carried the Job Name to the Postage board');
  await page.click('#nav-postage'); await sleep(500);
  const jnCard = page.locator('#postage-list .card').filter({ hasText: 'JERSEY MEGA FC' }).first();
  check((await jnCard.locator('.note').first().textContent()).indexOf('🏷️ JERSEY MEGA FC 30 PCS') >= 0,
    'the card shows the Job Name bold above the instruction');
  await viaMenu('#prodview-btn'); await sleep(400);
  check((await page.locator('#pv-postage .pv-note').allTextContents()).some(t => t.indexOf('JERSEY MEGA FC 30 PCS · siap cepat') >= 0),
    'the TV card shows the Job Name AND the instruction');
  await page.evaluate(() => closeProdView());
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => { if (j.jobName === 'JERSEY MEGA FC 30 PCS') j.status = 'archived'; }); });
  await page.evaluate(() => refresh()); await sleep(500);

  console.log('\n-- ✏️ editing a Checking job must KEEP its customer + Ready-by (the wipe bug) --');
  const prevRole = await page.evaluate(() => window.__kilang.role);
  await page.evaluate(() => setRole('admin', '1234')); await sleep(300);
  await page.click('#nav-want'); await sleep(300);
  await page.click('#nav-post'); await sleep(250);
  await page.click('#next-chips button[data-next="postage"]'); await sleep(200);
  await page.setInputFiles('#js-file', [IMG]); await sleep(600);
  await page.locator('#agent-chips .agent-chip', { hasText: 'Affa' }).first().click();
  await openOpts();
  await page.selectOption('#upload-due-day', '25'); await page.selectOption('#upload-due-month', '11');
  await page.fill('#upload-note', 'Edit-keep test');
  await page.click('#btn-submit'); await sleep(1100);
  const ekId = await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Edit-keep test').id);
  // edit WITHOUT touching the customer: nothing must be lost
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; }); await sleep(200);
  await clickSafe(page.locator('#topcard .more-btn').first()); await sleep(250);
  await page.click('#jobmenu-list .jm-edit'); await sleep(400);
  check((await page.inputValue('#upload-customer')) === 'Affa', 'Edit window prefills the customer');
  check((await page.inputValue('#upload-due-day')) === '25' && (await page.inputValue('#upload-due-month')) === '11',
    'Edit window prefills the prepared Ready-by (lives in nextDueAt for a check)');
  await page.fill('#upload-note', 'Edit-keep test v2');
  await page.click('#btn-submit'); await sleep(900);
  check(await page.evaluate(id => {
    const j = window.__mockdb.jobs.find(x => x.id === id);
    return j.customer === 'Affa' && !!j.nextDueAt;
  }, ekId), 'plain edit KEEPS customer and the prepared Ready-by (both used to be wiped)');
  // edit AND change the customer: the new name must save
  await clickSafe(page.locator('#topcard .more-btn').first()); await sleep(250);
  await page.click('#jobmenu-list .jm-edit'); await sleep(400);
  await page.fill('#upload-customer', 'Siti Baru');
  await page.click('#btn-submit'); await sleep(900);
  check(await page.evaluate(id => window.__mockdb.jobs.find(x => x.id === id).customer === 'Siti Baru', ekId),
    'typing a NEW customer in Edit actually saves it');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('👤 Siti Baru') >= 0,
    'and the deck caption shows it straight away');
  // accidentally CLEARING the customer field in an edit must not wipe it
  await clickSafe(page.locator('#topcard .more-btn').first()); await sleep(250);
  await page.click('#jobmenu-list .jm-edit'); await sleep(400);
  await page.fill('#upload-customer', '');
  await page.click('#btn-submit'); await sleep(900);
  check(await page.evaluate(id => window.__mockdb.jobs.find(x => x.id === id).customer === 'Siti Baru', ekId),
    'a blanked customer field on Save keeps the existing customer (no silent Unassigned)');
  // editing an all-jobsheet parcel must NOT re-ask the sticker question
  await clickSafe(page.locator('#topcard .more-btn').first()); await sleep(250);
  await page.click('#jobmenu-list .jm-edit'); await sleep(400);
  await page.setInputFiles('#js-file', [IMG2]); await sleep(600); // now 2 jobsheet pages, no waybill
  await page.click('#btn-submit'); await sleep(900);
  check(!await page.locator('#confirm-overlay').isVisible(), "an EDIT never re-asks 'is the last photo the sticker?'");
  check(await page.evaluate(id => {
    const j = window.__mockdb.jobs.find(x => x.id === id);
    return j.jsCount === 2 && j.photoIds.length === 2;
  }, ekId), 'both pages stay jobsheet pages after the edit');
  await page.evaluate(id => { window.__mockdb.jobs.forEach(j => { if (j.id === id) j.status = 'archived'; }); }, ekId);
  // a legacy want→delivery job with NO method stored must still be editable
  await page.evaluate(() => {
    window.__mockdb.jobs.push({ id: 'legacyD', tab: 'want', category: '', note: 'Legacy no-method',
      photoIds: ['ph-legacyD'], thumbIds: ['th-legacyD'], status: 'pending', createdAt: Date.now(),
      doneAt: '', proofPhotoId: '', proofThumbId: '', dueAt: '', pinnedAt: Date.now(), jsCount: 0,
      customer: 'OldCo', folderId: '', nextTab: 'delivery', nextCategory: '', nextDueAt: '', nextJobId: '',
      problem: '', problemAt: '', printedAt: '', printPhotoId: '', printThumbId: '', deliveredAt: '',
      deliveredPhotoId: '', deliveredThumbId: '', problemNote: '', deliveredVia: '', deliveredBy: '',
      sentAt: '', probLog: [] });
  });
  await page.evaluate(() => refresh()); await sleep(600);
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; }); await sleep(200);
  await clickSafe(page.locator('#topcard .more-btn').first()); await sleep(250);
  await page.click('#jobmenu-list .jm-edit'); await sleep(400);
  await page.fill('#upload-note', 'Legacy no-method v2');
  await page.click('#btn-submit'); await sleep(900);
  check(await page.evaluate(() => window.__mockdb.jobs.some(x => x.note === 'Legacy no-method v2')),
    'a want→delivery job with no stored method can still be SAVED (chooser is hidden in edits)');
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => { if (j.id === 'legacyD') j.status = 'archived'; }); });
  // ⏰ YEAR-ROLLOVER GUARD: editing a LATE job without touching the date keeps it LATE
  await page.evaluate(() => {
    const now = Date.now();
    window.__mockdb.jobs.push({ id: 'lateE', tab: 'delivery', category: 'bus', note: 'Late edit test',
      photoIds: ['ph-lateE'], thumbIds: ['th-lateE'], status: 'pending', createdAt: now - 2 * 86400000,
      doneAt: '', proofPhotoId: '', proofThumbId: '', dueAt: now - 86400000, pinnedAt: '', jsCount: 0,
      customer: 'LateCo', folderId: '', nextTab: '', nextCategory: '', nextDueAt: '', nextJobId: '',
      problem: '', problemAt: '', printedAt: '', printPhotoId: '', printThumbId: '', deliveredAt: '',
      deliveredPhotoId: '', deliveredThumbId: '', problemNote: '', deliveredVia: '', deliveredBy: '',
      sentAt: '', probLog: [] });
  });
  await page.evaluate(() => refresh()); await sleep(600);
  await page.click('#nav-delivery'); await sleep(400);
  await viaMore(page.locator('#delivery-list .card').filter({ hasText: 'Late edit test' }).first(), '.jm-edit');
  await sleep(300);
  await page.fill('#upload-note', 'Late edit test v2');
  await page.click('#btn-submit'); await sleep(900);
  check(await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Late edit test v2').dueAt < Date.now()),
    'editing a LATE job without touching the date KEEPS the deadline (no silent +1 year)');
  check((await page.locator('#delivery-list .card').filter({ hasText: 'Late edit test v2' }).locator('.chip.late').count()) === 1,
    'the 🚨 LATE chip survives the edit');
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => { if (j.id === 'lateE') j.status = 'archived'; }); });
  await page.click('#nav-want'); await sleep(300);
  await page.evaluate(r => setRole(r, r === 'admin' ? '1234' : ''), prevRole); await sleep(300);
  await page.evaluate(() => refresh()); await sleep(500);

  console.log('\n-- ⏰ a deadline outranks the "Over 1 day" age warning --');
  await page.evaluate(() => {
    const now = Date.now(), day = 86400000;
    const eod = new Date(); eod.setHours(23, 59, 59, 0); // date-only "due today"
    const mk = (id, note, createdAgo, due) => ({
      id, tab: 'delivery', category: 'bus', note, photoIds: ['ph-' + id], thumbIds: ['th-' + id],
      status: 'pending', createdAt: now - createdAgo, doneAt: '', proofPhotoId: '', proofThumbId: '',
      dueAt: due, pinnedAt: '', jsCount: 0, customer: 'Chip ' + id, folderId: '', nextTab: '', nextCategory: '',
      nextDueAt: '', nextJobId: '', problem: '', problemAt: '', printedAt: '', printPhotoId: '', printThumbId: '',
      deliveredAt: '', deliveredPhotoId: '', deliveredThumbId: '', problemNote: '', deliveredVia: '', deliveredBy: '', sentAt: '', probLog: []
    });
    window.__mockdb.jobs.push(
      mk('chipA', 'Posted 2 days ago, due TODAY', 2 * day, eod.getTime()),
      mk('chipB', 'Posted 2 days ago, no deadline', 2 * day, ''),
      mk('chipC', 'Posted 2 days ago, deadline PASSED', 2 * day, now - 3600000));
  });
  await page.evaluate(() => refresh()); await sleep(700);
  await page.click('#nav-delivery'); await sleep(400);
  const chipOf = async id => (await page.locator('#delivery-list .card').filter({ hasText: 'Chip ' + id })
    .locator('.chip.due, .chip.soon, .chip.late, .chip.old').first().textContent());
  check((await chipOf('chipA')).indexOf('Ready by today') >= 0,
    'posted 2 days ago but due TODAY → shows "🕒 Ready by today", NOT "Over 1 day!"');
  check((await chipOf('chipB')).indexOf('Over 1 day') >= 0,
    'an old job with NO deadline still warns "⚠️ Over 1 day!"');
  check((await chipOf('chipC')).indexOf('LATE') >= 0,
    'a passed deadline shows "🚨 LATE", not the age warning');
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => { if (String(j.id).indexOf('chip') === 0) j.status = 'archived'; }); });
  await page.evaluate(() => refresh()); await sleep(500);

  console.log('\n-- 📺 TV sorts To Do by Ready-by, most urgent first (not newest first) --');
  await page.evaluate(() => {
    const now = Date.now(), day = 86400000;
    const mk = (id, note, createdAgo, due) => ({
      id, tab: 'delivery', category: 'bus', note, photoIds: ['ph-' + id], thumbIds: ['th-' + id],
      status: 'pending', createdAt: now - createdAgo, doneAt: '', proofPhotoId: '', proofThumbId: '',
      dueAt: due, pinnedAt: '', jsCount: 0, customer: 'Sort ' + id, folderId: '', nextTab: '', nextCategory: '',
      nextDueAt: '', nextJobId: '', problem: '', problemAt: '', printedAt: '', printPhotoId: '', printThumbId: '',
      deliveredAt: '', deliveredPhotoId: '', deliveredThumbId: '', problemNote: '', deliveredVia: '', deliveredBy: '', sentAt: '', probLog: []
    });
    window.__mockdb.jobs.push(
      mk('srtA', 'Due Thursday, posted just now', 10 * 60000, now + 3 * day),
      mk('srtB', 'Due today, posted 4 hr ago', 4 * 3600000, now + 2 * 3600000),
      mk('srtC', 'No due date, posted 1 hr ago', 3600000, ''));
  });
  await page.evaluate(() => refresh()); await sleep(700);
  await viaMenu('#prodview-btn'); await sleep(400);
  const tvOrder = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#pv-delivery .pv-card2 .pv-cust')).map(e => e.textContent.trim()).filter(t => t.indexOf('Sort ') >= 0));
  check(tvOrder.join('|') === '👤 Sort srtB|👤 Sort srtA|👤 Sort srtC',
    'TV To Do order: due today → due Thursday → no due date (was newest-first) — got ' + tvOrder.join(' | '));
  await page.evaluate(() => closeProdView());
  await page.evaluate(() => { window.__mockdb.jobs.forEach(j => { if (String(j.id).indexOf('srt') === 0) j.status = 'archived'; }); });
  await page.evaluate(() => refresh()); await sleep(500);

  console.log('\n-- 📺 Production View: 5 columns for the factory TV --');
  await page.evaluate(() => { // seed content: a defect job + a postage job for the detail-card test
    window.__mockapi.addJob({ tab: 'defect', category: '', note: 'TV-defect', customer: 'CG', photos: ['tvd1', 'tvd2'], thumbs: ['tvd1', 'tvd2'], jsCount: 1 });
    window.__mockapi.addJob({ tab: 'postage', category: '', note: 'TV-detail', customer: 'WAN', photos: ['tvp1', 'tvp2'], thumbs: ['tvp1', 'tvp2'], jsCount: 1 });
    const sd = window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'TV-sealed', customer: 'HB', photos: ['tvs1'], thumbs: ['tvs1'] });
    window.__mockapi.updateStatus(sd.id, 'done', 'p', 'pt', null);
    window.__mockapi.markDelivered(sd.id, 'bus', 'ZH');
    refresh();
  });
  await sleep(500);
  check(await menuItemVisible('#prodview-btn'), '☰ menu has 📺 Production View');
  await viaMenu('#prodview-btn');
  await sleep(500);

  // 🎯 DEFECTS THIS MONTH — the tally the team's reward rides on
  console.log('\n-- 🎯 TV: defects this month + the reward limit --');
  const tallyRole = await page.evaluate(() => window.__kilang.role);
  const tallyOf = () => page.evaluate(() => {
    const n = new Date();
    const from = new Date(n.getFullYear(), n.getMonth(), 1).getTime();
    const to = new Date(n.getFullYear(), n.getMonth() + 1, 1).getTime();
    return window.__mockdb.jobs.filter(j => j.tab === 'defect' && j.status !== 'deleted' &&
      j.defectType !== 'designer' && (j.defectType || !j.fromCheck) &&
      j.createdAt >= from && j.createdAt < to).length;
  });
  const banner = () => page.evaluate(() => {
    const b = document.querySelector('#pv-defect #pv-month');
    if (!b) return null;
    const col = document.getElementById('pv-defect').getBoundingClientRect(), r = b.getBoundingClientRect();
    return { n: b.querySelector('.n').textContent, l: b.querySelector('.l').textContent,
      t: (b.querySelector('.t') || {}).textContent || '', cls: b.className, tip: b.getAttribute('title') || '',
      all: b.textContent.replace(/\s+/g, ' ').trim(),
      fits: r.left >= col.left - 1 && r.right <= col.right + 1 };
  });
  const setLimit = async v => {
    await page.locator('#pv-month').click(); await sleep(250);
    await page.fill('#target-input', String(v));
    await page.click('#target-overlay .btn.green'); await sleep(450);
  };
  await page.evaluate(() => { window.__mockdb.defectTarget = 0; setRole('staff', ''); refresh(); });
  await sleep(500);
  const tally0 = await tallyOf();
  let bn = await banner();
  check(tally0 >= 1 && bn && bn.n === String(tally0), 'Defect column shows this month\'s count (' + tally0 + ')');
  check(bn.all === bn.n + 'Production defects', 'the bar shows ONLY the number and "Production defects" — nothing else ("' + bn.all + '")');
  check(await page.evaluate(() => getComputedStyle(document.querySelector('#pv-month .l')).textTransform) === 'uppercase', 'shown in capitals: PRODUCTION DEFECTS');
  check(bn.fits, 'the tally fits inside the Defect column');
  check(bn.cls.indexOf('tap') < 0 && bn.t === '', 'staff: no limit yet → just the number, not tappable');
  await page.evaluate(() => openDefectTarget()); await sleep(200);
  check(!await page.locator('#target-overlay').isVisible(), 'staff cannot open the limit box');

  await page.evaluate(() => { setRole('admin', '1234'); renderProdView(); }); await sleep(300);
  bn = await banner();
  check(bn.cls.indexOf('tap') >= 0 && bn.tip.indexOf('tap to change the limit') >= 0, 'admin can tap it to set the limit (hover text says so)');
  await page.locator('#pv-month').click(); await sleep(250);
  check(await page.locator('#target-overlay').isVisible(), 'admin taps the tally → limit box opens above the TV');
  await page.fill('#target-input', '-5');
  await page.click('#target-overlay .btn.green'); await sleep(250);
  check(await page.locator('#target-overlay').isVisible() && await page.evaluate(() => !window.__mockdb.defectTarget),
    'a nonsense limit is refused, nothing saved');
  await page.evaluate(() => closeDefectTarget()); await sleep(150);

  await setLimit(tally0 + 10);
  bn = await banner();
  check(bn.cls.indexOf(' ok') >= 0 && bn.tip.indexOf('limit ' + (tally0 + 10)) >= 0 && bn.all === bn.n + 'Production defects',
    'safely under the limit → green, "Reward if under ' + (tally0 + 10) + ' · 10 more loses it"');
  check(await page.evaluate(() => window.__mockdb.defectTarget) === tally0 + 10, 'the limit is saved on the server');
  await page.evaluate(() => refresh()); await sleep(500);
  check((await banner()).tip.indexOf('limit ' + (tally0 + 10)) >= 0, 'the limit survives a refresh');

  await setLimit(tally0 + 1);
  bn = await banner();
  check(bn.cls.indexOf('warn') >= 0 && bn.t === '', 'one defect from losing it → amber (colour only, no extra words)');

  // one more defect gets posted → the count moves, and the limit is hit
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'defect', category: '', note: 'TALLY-designer', customer: 'ZZ', photos: ['tz1'], thumbs: ['tz1'], jsCount: 1, defectType: 'designer' });
    refresh();
  });
  await sleep(500);
  check((await banner()).n === String(tally0), 'a new 🎨 Designer defect does NOT move the number');
  check((await page.locator('#pv-defect .pv-card2').filter({ hasText: 'TALLY-designer' }).locator('.chip.dt-designer').count()) === 1,
    'its TV card says 🎨 Designer');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'defect', category: '', note: 'TALLY-extra', customer: 'ZZ', photos: ['tx1'], thumbs: ['tx1'], jsCount: 1, defectType: 'production' });
    refresh();
  });
  await sleep(500);
  bn = await banner();
  check(bn.n === String(tally0 + 1), 'a new 🏭 Production defect raises it');
  check(bn.cls.indexOf('over') >= 0 && bn.all === bn.n + 'Production defects', 'limit reached → red (colour only)');
  await page.evaluate(() => { // take the extra one out again: later sections count the board
    ['TALLY-extra', 'TALLY-designer'].forEach(n => {
      const i = window.__mockdb.jobs.findIndex(j => j.note === n);
      if (i >= 0) window.__mockdb.jobs.splice(i, 1);
    });
    refresh();
  });
  await sleep(500);
  check((await banner()).n === String(tally0), 'count follows the sheet back down');

  await page.evaluate(() => setRole('staff', '')); await sleep(200);
  await page.evaluate(() => renderProdView()); await sleep(200);
  bn = await banner();
  check(bn.cls.indexOf('tap') < 0 && bn.cls.indexOf('over') < 0 && bn.cls.indexOf('warn') >= 0 && bn.tip.indexOf('tap') < 0, 'staff see the colour but cannot change the limit');
  await page.evaluate(() => { setRole('admin', '1234'); renderProdView(); }); await sleep(300);

  await page.locator('#pv-month').click(); await sleep(250);
  check(await page.inputValue('#target-input') === String(tally0 + 1), 'the box opens with the current limit');
  await page.mouse.click(5, 5); await sleep(250);
  check(!await page.locator('#target-overlay').isVisible(), 'tapping outside closes the box');
  await setLimit('');
  bn = await banner();
  check(await page.evaluate(() => !window.__mockdb.defectTarget) && bn.tip.indexOf('— limit') < 0 && !/ ok| warn| over/.test(bn.cls), 'empty box → limit removed (plain bar again)');
  await page.evaluate(r => { setRole(r, r === 'admin' ? '1234' : ''); renderProdView(); }, tallyRole); await sleep(300);

  // 📺 VIEW A / VIEW B — same four-column board, the 4th column changes
  const pvViewCols = () => page.evaluate(() => {
    const vis = e => !!e && getComputedStyle(e).display !== 'none';
    const grid = getComputedStyle(document.querySelector('#prodview .pv-grid')).gridTemplateColumns.split(' ').map(parseFloat);
    return {
      heads: Array.from(document.querySelectorAll('#prodview .pv-grid > .pv-col')).filter(vis).map(c => c.querySelector('h3').textContent.replace(/[^A-Za-z]/g, '')),
      tiles: Array.from(document.querySelectorAll('#pv-statsbar .pv-sb')).filter(vis).map(c => c.querySelector('h4').textContent.replace(/[^A-Za-z]/g, '')),
      grid: grid, a: document.getElementById('pv-view-a').classList.contains('active'), b: document.getElementById('pv-view-b').classList.contains('active'),
      aligned: Array.from(document.querySelectorAll('#prodview .pv-grid > .pv-col')).filter(vis).every((c, i) => {
        const t = Array.from(document.querySelectorAll('#pv-statsbar .pv-sb')).filter(vis)[i];
        return t && Math.abs(t.getBoundingClientRect().left - c.getBoundingClientRect().left) < 2 && Math.abs(t.getBoundingClientRect().width - c.getBoundingClientRect().width) < 2;
      })
    };
  });
  check((await page.locator('#pv-simple-btn').count()) === 0 && (await page.locator('#pv-view-a').count()) === 1 && (await page.locator('#pv-view-b').count()) === 1,
    'TV header has two buttons — View A and View B (Simple view is gone)');
  let pvVc = await pvViewCols();
  check(pvVc.a && !pvVc.b && pvVc.heads.join() === 'Delivery,Postage,Defect,Problems', 'View A (default): Delivery · Postage · Defect · Problems');
  check(pvVc.tiles.join() === 'Delivery,Postage,Defect,Problems' && pvVc.aligned, 'the top strip shows the same four, each tile above its column');
  check(pvVc.grid.length === 4 && Math.abs(pvVc.grid[0] - pvVc.grid[1]) < 2 && Math.abs(pvVc.grid[2] - pvVc.grid[3]) < 2,
    'four columns: the two wide ones equal, the two slim ones equal');
  await page.click('#pv-view-b'); await sleep(300);
  pvVc = await pvViewCols();
  check(pvVc.b && !pvVc.a && pvVc.heads.join() === 'Delivery,Postage,Defect,Test', 'View B: Delivery · Postage · Defect · Test (Test replaces Problems)');
  check(pvVc.tiles.join() === 'Delivery,Postage,Defect,Test' && pvVc.aligned, 'the top strip follows: a Test tile where Problems was');
  check(pvVc.grid.length === 4 && Math.abs(pvVc.grid[2] - pvVc.grid[3]) < 2, 'same four-column widths in View B');
  check(!await page.locator('#pv-col-problems').isVisible() && await page.locator('#pv-col-test').isVisible(), 'Problems column hidden, Test column shown');
  // the choice survives closing and reopening the TV
  await page.evaluate(() => closeProdView()); await sleep(200);
  await viaMenu('#prodview-btn'); await sleep(400);
  check((await pvViewCols()).heads[3] === 'Test', 'View B is remembered on reopen');
  await page.click('#pv-view-a'); await sleep(300);
  pvVc = await pvViewCols();
  check(pvVc.a && pvVc.heads.join() === 'Delivery,Postage,Defect,Problems', 'View A brings the Problems column back');
  check(await page.locator('#prodview').isVisible(), 'production view opens full screen');
  check((await page.locator('#prodview .pv-col:visible').count()) === 4,
    '4 columns: Delivery · Postage · Defect · Problems (Checking removed)');
  check((await page.locator('#pv-statsbar .pv-sb:visible').count()) === 4,
    'the 📊 stats bar has one tile per column, aligned above it');
  check(/\d{1,2}:\d{2}\s(AM|PM)/.test(await page.locator('#pv-time').textContent()),
    'a BIG live clock ticks in the header');
  check(/\d{4}/.test(await page.locator('#pv-date').textContent()), 'with the full date under it');
  const kpiTxt = await page.locator('#pv-statsbar').textContent();
  check(kpiTxt.indexOf('To Do') >= 0 && kpiTxt.indexOf('Ready') >= 0 && kpiTxt.indexOf('Out') >= 0,
    'KPI tiles label every status in words');
  const kpiSize = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.querySelector('#pv-statsbar .pv-nb b')).fontSize));
  check(kpiSize >= 22, 'KPI numbers are BIG and colour-coded (' + kpiSize + 'px)');
  const sbTxt = await page.locator('#pv-statsbar').textContent();
  check(sbTxt.indexOf('Raised') < 0 && sbTxt.indexOf('Solved') >= 0 && sbTxt.indexOf('Balance') >= 0,
    'the Problems tile counts Balance · Solved (no more Raised)');
  check((await page.locator('#pv-postage .pv-card2').count()) >= 1, 'postage jobs listed in their column');
  check((await page.locator('#pv-postage .pv-sec').count()) >= 1, 'jobs are grouped by status inside the column');
  const pvCols = await page.evaluate(() => {
    const g = document.querySelector('#pv-postage .pv-grid2');
    return g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 0;
  });
  check(pvCols === 2, 'each group lays jobs out 2-up (' + pvCols + ' columns)');
  const pvImgH = await page.evaluate(() => {
    const im = document.querySelector('#pv-postage .pv-card2 .pv-img-wrap img');
    return im ? parseFloat(getComputedStyle(im).height) : 0;
  });
  check(pvImgH >= 100, 'the jobsheet picture leads each card (' + pvImgH + 'px tall)');
  const pvImgPos = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#pv-postage .pv-card2 .pv-img-wrap img')).objectPosition);
  check(pvImgPos === '50% 0%', 'the TOP of the jobsheet shows, not the middle (' + pvImgPos + ')');
  const pvBorder = await page.evaluate(() =>
    getComputedStyle(document.querySelector('#pv-postage .pv-card2:not(.prob)')).borderTopColor);
  check(pvBorder === 'rgb(163, 230, 53)', 'cards have a contrasting green border (' + pvBorder + ')');
  const pvProbBorder = await page.evaluate(() => {
    const el = document.querySelector('#prodview .pv-card2.prob');
    return el ? getComputedStyle(el).borderTopColor : 'none';
  });
  check(pvProbBorder === 'rgb(220, 38, 38)' || pvProbBorder === 'none',
    'problem cards stay red-bordered (' + pvProbBorder + ')');
  check((await page.evaluate(() => {
    const g = getComputedStyle(document.querySelector('#prodview .pv-grid'));
    return g.paddingLeft === '12px' && g.paddingRight === '12px';
  })), 'phones keep the tight 12px board padding (TV-safe gap is big screens only)');
  const pvCount = await page.locator('#pv-postage .pv-count').textContent();
  check(pvCount.indexOf('To Do') >= 0 && pvCount.indexOf('J&T') >= 0 && pvCount.indexOf('Sent') >= 0,
    'column header counts every status: ' + pvCount.trim());
  const colW = await page.evaluate(() => {
    const cols = document.querySelectorAll('#prodview .pv-col');
    const wd = cols[0].getBoundingClientRect().width; // Delivery = 2-card width
    return { postage: cols[1].getBoundingClientRect().width / wd,
             defect: cols[2].getBoundingClientRect().width / wd,
             probs: cols[3].getBoundingClientRect().width / wd };
  });
  check(colW.postage > 0.9, 'Delivery & Postage share 2.5 width each (' + colW.postage.toFixed(2) + 'x)');
  check(colW.defect < 0.55 && colW.probs < 0.55,
    'Defect & Problems are slim 1-width columns (' + colW.defect.toFixed(2) + ' / ' + colW.probs.toFixed(2) + ')');
  check(Math.abs(colW.defect - colW.probs) < 0.03, 'Defect and Problems columns are the SAME width');
  const gridCols = await page.evaluate(() => ({
    defect: (g => g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 0)(document.querySelector('#pv-defect .pv-grid2')),
    probs: (g => g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 0)(document.querySelector('#pv-problems .pv-grid2'))
  }));
  check(gridCols.defect === 1 && gridCols.probs === 1,
    'the slim Defect + Problems columns lay out 1-up');
  const barAligned = await page.evaluate(() => {
    const tiles = document.querySelectorAll('#pv-statsbar .pv-sb');
    const cols = document.querySelectorAll('#prodview .pv-col');
    return Array.from(tiles).every((t, i) =>
      Math.abs(t.getBoundingClientRect().left - cols[i].getBoundingClientRect().left) < 2);
  });
  check(barAligned, 'each stats tile sits exactly above its own column');
  check((await page.locator('#pv-problems .pv-card2').count()) >= 1,
    'the Problems column lists every open problem');
  check((await page.locator('#pv-problems .pv-count').textContent()).indexOf('Balance') >= 0,
    'with the Balance / Solved tally on top');
  // every card identical — symmetrical heights WITHIN each column
  const colCardHs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#prodview .pv-list')).map(col =>
      Array.from(col.querySelectorAll('.pv-card2')).map(e => e.getBoundingClientRect().height)));
  check(colCardHs.some(c => c.length) &&
    colCardHs.every(col => col.every(h => Math.abs(h - col[0]) < 1)),
    'every TV card is EXACTLY the same height within its column');
  // the count bars too — one fixed line, never taller or shorter
  const barHs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#prodview .pv-count')).map(e => e.getBoundingClientRect().height).filter(h => h > 0)); // the hidden view's column has no height
  check(barHs.length >= 4 && barHs.every(h => Math.abs(h - barHs[0]) < 1) && barHs[0] <= 30,
    'every column count bar is one fixed line (' + Math.round(barHs[0]) + 'px) — perfectly aligned');
  // click a card → its DETAIL CARD: fullsize image + customer + info
  await page.locator('#pv-postage .pv-card2').filter({ hasText: 'TV-detail' }).first().click();
  await sleep(500);
  check(await page.locator('#pvd-overlay').isVisible(), 'clicking a card opens its detail card');
  check((await page.locator('#pvd-body .pvd-img-wrap img').count()) === 1, 'with the fullsize picture on top');
  check((await page.locator('#pvd-body .chip.cust').count()) >= 1, 'customer shown on the detail card');
  check((await page.locator('#pvd-body').textContent()).indexOf('Posted') >= 0, 'posting info shown too');
  check((await page.locator('#pvd-body .car-btn').count()) === 2, '‹ › to go next / backward through the photos');
  await page.locator('#pvd-body .car-btn.next').click();
  await sleep(300);
  check((await page.locator('#pvd-body .car-count').textContent()).indexOf('2 /') >= 0, '› moves to photo 2');
  await page.locator('#pvd-body .pvd-img-wrap img').click();
  await sleep(400);
  check(await page.locator('#viewer').isVisible(), 'tapping the picture zooms to fullscreen');
  await page.locator('.viewer-x').click();
  await sleep(200);
  await page.click('#pvd-overlay .x-close');
  await sleep(250);
  check(!(await page.locator('#pvd-overlay').isVisible()), '✕ closes the detail card');
  // a DELIVERED job's detail card: proof picture + the big green tick stamp
  await page.locator('#pv-delivery .pv-card2').filter({ hasText: 'TV-sealed' }).first().click();
  await sleep(500);
  check((await page.locator('#pvd-body .proof img').count()) === 1, 'delivered detail shows the PROOF picture');
  check((await page.locator('#pvd-body .media-sealed .seal-tick').count()) === 1,
    'and the big green ✔ stamp over the photo, like a normal card');
  check((await page.locator('#pvd-body').textContent()).indexOf('Delivered') >= 0, 'delivered status written out');
  await page.click('#pvd-overlay .x-close');
  await sleep(250);
  // the tick shows on the TV CARD itself too, not just the detail
  check((await page.locator('#pv-delivery .pv-card2 .media-sealed .seal-tick').count()) >= 1,
    'delivered / sent TV cards carry the green ✔ stamp on their picture');
  // ⚡ overlay on READY jobs — Production View only
  check((await page.locator('#prodview .ready-flash').count()) >= 1,
    'READY jobs (waiting their final ✔) carry the ⚡ overlay');
  check((await page.evaluate(() => document.querySelectorAll('#prodview .ready-flash').length ===
    document.querySelectorAll('#prodview .pv-card2 .ready-flash').length)),
    '⚡ only sits on cards, never on sealed ones');
  check((await page.locator('#delivery-list .ready-flash, #postage-list .ready-flash').count()) === 0,
    '…and only in Production View, not on the normal boards');
  // 🕒 Ready by … — the due chip shows on TV cards like on the phone boards
  await page.evaluate(() => {
    const api = window.__mockapi, db = window.__mockdb;
    const j = api.addJob({ tab: 'delivery', category: 'bus', note: 'TV-due', customer: 'DUE CO',
      photos: ['dd1'], thumbs: ['dd1'], jsCount: 1, dueAt: Date.now() + 26 * 3600 * 1000 });
    const l = api.addJob({ tab: 'delivery', category: '', note: 'TV-late', customer: 'LATE CO',
      photos: ['dl1'], thumbs: ['dl1'], jsCount: 1, dueAt: Date.now() - 3600 * 1000 });
    refresh();
  });
  await sleep(600);
  check((await page.locator('#pv-delivery .pv-card2').filter({ hasText: 'DUE CO' })
    .locator('.chip.due').textContent()).indexOf('Ready by') >= 0,
    'TV cards show the 🕒 Ready by chip, same as the phone boards');
  check((await page.locator('#pv-delivery .pv-card2').filter({ hasText: 'LATE CO' })
    .locator('.chip.late').textContent()).indexOf('LATE') >= 0,
    'overdue TV cards still show the red LATE chip (now with when it was due)');
  await page.evaluate(() => {
    ['TV-due', 'TV-late'].forEach(n => {
      const j = window.__mockdb.jobs.find(x => x.note === n);
      if (j) j.status = 'archived';
    });
    refresh();
  });
  await sleep(500);
  // 30% light-green wash over the WHOLE ready card
  check((await page.evaluate(() => {
    const el = document.querySelector('#prodview .pv-card2.ready');
    return !!el && getComputedStyle(el, '::after').backgroundColor === 'rgba(134, 239, 172, 0.3)';
  })), 'READY cards wear a 30% light-green wash over the whole card');
  check((await page.evaluate(() => document.querySelectorAll('#prodview .pv-card2.ready .ready-flash').length ===
    document.querySelectorAll('#prodview .pv-card2.ready').length)),
    'every washed card carries the ⚡ too');
  // a SOLVED-problem job that is ready still gets the wash (solved ≠ blocked)
  check((await page.evaluate(() => {
    const api = window.__mockapi, db = window.__mockdb;
    const j = api.addJob({ tab: 'postage', category: '', note: 'TV-solved-ready', customer: 'SR',
      photos: ['sr1'], thumbs: ['sr1'], jsCount: 1 });
    const dbj = db.jobs.find(x => x.id === j.id);
    dbj.status = 'done'; dbj.doneAt = Date.now(); dbj.problem = 'printed';
    dbj.printThumbId = 'sr-print'; dbj.probLog = [
      { k: 'report', kind: 'reported', at: Date.now() - 1000 },
      { k: 'solve', at: Date.now(), photoId: 'sr-print', thumbId: 'sr-print' }];
    refresh();
    return true;
  })), 'seeded a ready job whose problem was already solved');
  await sleep(600);
  check((await page.evaluate(() => {
    const cards = document.querySelectorAll('#pv-postage .pv-card2.solved.ready');
    return cards.length >= 1 &&
      getComputedStyle(cards[0], '::after').backgroundColor === 'rgba(134, 239, 172, 0.3)';
  })), 'a SOLVED job that is ready is washed green too — solved never hides ready');
  await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TV-solved-ready');
    if (j) j.status = 'archived';
    refresh();
  });
  await sleep(500);
  check((await page.evaluate(() => {
    const el = document.querySelector('#prodview .pv-card2:not(.ready):not(.prob):not(.solved)');
    return !!el && getComputedStyle(el, '::after').backgroundColor !== 'rgba(134, 239, 172, 0.3)';
  })), 'To Do / delivered cards stay clean — no wash');
  // hover ‹ › on the card flips its photos WITHOUT opening the detail
  const flipWrap = page.locator('#pv-postage .pv-card2').filter({ hasText: 'TV-detail' }).locator('.pv-img-wrap');
  await flipWrap.hover();
  await sleep(200);
  check(await flipWrap.locator('.pv-nav.next').isVisible(), 'hover shows the ‹ › buttons on the card');
  await flipWrap.locator('.pv-nav.next').click();
  await sleep(300);
  check((await flipWrap.locator('.pv-cnt').textContent()) === '2/2', '› flips to the next photo on the card');
  check(!(await page.locator('#pvd-overlay').isVisible()), '…without opening the detail card');
  // 🏷️ STICKER — one tap shows the waybill sticker, tap again → jobsheet
  check(await flipWrap.locator('.pv-sticker').isVisible(), 'postage TV cards carry a small 🏷️ STICKER button');
  check((await page.locator('#pv-delivery .pv-sticker').count()) === 0, '…postage only — delivery cards have none');
  const tvThumbs = await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TV-detail');
    return j.thumbIds;
  });
  // the ‹ › flip above already landed on the waybill — the button synced itself
  check((await flipWrap.locator('.pv-sticker').textContent()).indexOf('JOB') >= 0,
    'the button stays in sync with ‹ › flips — it now offers 📄 JOB');
  await flipWrap.locator('.pv-sticker').click();
  await sleep(250);
  check((await flipWrap.locator('img').getAttribute('data-img')) === tvThumbs[0],
    '📄 JOB tap → back to the jobsheet');
  check((await flipWrap.locator('.pv-sticker').textContent()).indexOf('STICKER') >= 0,
    'button reads 🏷️ STICKER again');
  await flipWrap.locator('.pv-sticker').click();
  await sleep(250);
  check((await flipWrap.locator('img').getAttribute('data-img')) === tvThumbs[1],
    'one tap → the card jumps straight to the WAYBILL sticker');
  check(!(await page.locator('#pvd-overlay').isVisible()), 'sticker tap does NOT open the detail card');
  await flipWrap.locator('.pv-sticker').click();
  await sleep(250);
  check((await flipWrap.locator('img').getAttribute('data-img')) === tvThumbs[0],
    'tap again → back to the jobsheet for the next person');
  // the TV preloads every card's hidden photos — flipping never shows Loading…
  check((await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TV-defect');
    return j && window.__imgRequests.indexOf(j.thumbIds[1]) >= 0;
  })), 'TV cards preload their hidden photos in the background');
  // a PROBLEM job's detail: the unsolved report AND earlier solved pictures
  await page.locator('#pv-problems .pv-card2').first().click();
  await sleep(500);
  check((await page.locator('#pvd-body .prob-line').count()) >= 1, 'detail shows the UNSOLVED problem line');
  check((await page.locator('#pvd-body .proof.printed img').count()) >= 1,
    'and the earlier SOLVED picture too — full history');
  await page.click('#pvd-overlay .x-close');
  await sleep(250);
  // Balance & Solved: open ones red and waiting, solved ones stay but turn GREEN
  check((await page.locator('#pv-problems .pv-count').textContent()).indexOf('Balance') >= 0,
    'Problems tally reads Balance / Solved — no more confusing Raised');
  check((await page.locator('#pv-problems .pv-card2.prob').count()) >= 1, 'Balance problems show as RED cards, waiting');
  check((await page.locator('#pv-problems .pv-card2.solved').count()) >= 1, 'solved problems stay listed — card turned GREEN');
  await page.locator('#pv-problems .pv-card2.solved').first().click();
  await sleep(500);
  check((await page.locator('#pvd-body .proof.printed img').count()) >= 1,
    'clicking the green card shows the solved picture');
  await page.click('#pvd-overlay .x-close');
  await sleep(250);
  // the TV says the problem and shows the solved picture right on the cards
  check((await page.locator('#pv-problems .pv-probline').count()) >= 1 &&
    (await page.locator('#pv-problems .pv-probline').first().textContent()).trim().length > 3,
    'balance cards SAY the problem on a red strip');
  check((await page.locator('#pv-problems .pv-solvedline img').count()) >= 1,
    'solved cards SHOW the attached solved picture on a green strip');
  // 🚌 / 🛵 / 🤝 — how a delivery job goes out, right on the TV card
  const tvSealedCard = page.locator('#pv-delivery .pv-card2').filter({ hasText: 'TV-sealed' });
  check((await tvSealedCard.locator('.pv-cat').count()) === 1,
    'delivery TV cards carry their way-out badge (🛵 / 🚌 / 🤝)');
  check((await tvSealedCard.locator('.pv-cat').textContent()).indexOf('Bus') >= 0,
    '…naming the actual way out (🚌 Bus)');
  check((await tvSealedCard.locator('.pv-cat.bus').count()) === 1,
    '…colour-coded per way out, same colours as the phone boards');
  check((await page.locator('#pv-postage .pv-card2').filter({ hasText: 'TV-detail' })
    .locator('.pv-cat').count()) === 0, 'postage cards have no way-out badge — postage has no category');
  // ⋯ on every TV card — report straight from the TV
  const tvMoreCard = page.locator('#pv-postage .pv-card2').filter({ hasText: 'TV-detail' });
  check(await tvMoreCard.locator('.pv-more').isVisible(), 'every TV card has a ⋯ button on its picture');
  await tvMoreCard.locator('.pv-more').click();
  await sleep(300);
  check(await page.locator('#jobmenu-overlay').isVisible(), '⋯ opens the job menu ABOVE the TV');
  check(!(await page.locator('#pvd-overlay').isVisible()), '…without opening the detail card');
  check((await page.locator('#jobmenu-list .jm-problem').count()) === 1, 'the TV menu offers 🚨 Problem');
  check((await page.locator('#jobmenu-list .jm-warn').count()) === 1, 'and ❓ Haven\'t received');
  check((await page.locator('#jobmenu-list .jm-sticker').count()) === 1, 'and 🏷️ No sticker (postage job)');
  check((await page.locator('#jobmenu-list .jm-chrono').count()) === 1, 'and 🕐 Chronology');
  check((await page.locator('#jobmenu-list .jm-edit, #jobmenu-list .jm-del, #jobmenu-list .jm-reproof').count()) === 0,
    'TV menu is REPORT-only — no admin / proof actions');
  // chronology reads fine over the TV
  await page.click('#jobmenu-list .jm-chrono');
  await sleep(400);
  check(await page.locator('#chrono-overlay').isVisible(), '🕐 Chronology opens on top of the TV');
  await page.click('#chrono-overlay .x-close');
  await sleep(250);
  // raise a typed problem right from the TV
  await tvMoreCard.locator('.pv-more').click();
  await sleep(300);
  await page.click('#jobmenu-list .jm-problem');
  await sleep(300);
  check(await page.locator('#raise-overlay').isVisible(), '🚨 Problem opens the text box over the TV');
  await page.fill('#raise-text', 'Salah alamat customer');
  await page.click('#raise-save');
  await sleep(800);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TV-detail');
    return j.problem === 'custom' && j.probLog.some(ev => ev.text === 'Salah alamat customer');
  }), 'the typed problem reaches the server');
  check((await page.locator('#pv-problems').textContent()).indexOf('Salah alamat customer') >= 0,
    'and shows up in the Problems column on the TV');
  check(await page.locator('#pv-refresh').isVisible(), 'the TV header has a manual 🔄 Refresh button');
  // refresh shows % progress — manual AND auto
  await page.evaluate(() => refresh());
  const pvup = await page.locator('#pv-upd').textContent();
  check(pvup.indexOf('%') >= 0, 'refresh shows % progress (' + pvup.trim() + ')');
  await sleep(2600);
  check((await page.locator('#pv-upd').textContent()).indexOf('updated') >= 0,
    'back to "updated at" once 100% done');
  check((await page.locator('#prodview').textContent()).indexOf('Auto-refresh') >= 0,
    'auto-refresh indicator in the header');
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'TV-live-test', customer: 'CG', photos: ['tv1'], thumbs: ['tv1'] });
    refresh();
  });
  await sleep(600);
  check((await page.locator('#pv-delivery').textContent()).indexOf('TV-live-test') >= 0,
    'new jobs appear on the TV automatically after a refresh');
  await page.click('#prodview .x-close');
  await sleep(250);
  check(!(await page.locator('#prodview').isVisible()), '✕ leaves production view');
  await page.evaluate(() => {
    ['TV-live-test', 'TV-defect', 'TV-detail', 'TV-sealed', 'TV-solved'].forEach(n => {
      const j = window.__mockdb.jobs.find(x => x.note === n);
      if (j) j.status = 'archived';
    });
    setRole('admin', '1234'); // restore admin for the sections that follow
    refresh();
  });
  await sleep(400);

  await page.evaluate(() => { // archive the sticker job so later sections start clean
    const j = window.__mockdb.jobs[window.__mockdb.jobs.length - 1];
    j.status = 'archived';
  });

  await page.evaluate(() => { // cleanup
    ['Prob-deliv', 'Prob-check', 'NoStick-test', 'NoJob-test'].forEach(n => {
      const j = window.__mockdb.jobs.find(x => x.note === n);
      if (j) j.status = 'archived';
    });
  });
  await page.evaluate(() => refresh());
  await sleep(400);
  await page.click('#nav-postage');
  await sleep(300);

  console.log('\n-- DEFECT tab: jobsheet + defect photos, DONE button --');
  check((await page.locator('#nav-defect').count()) === 1, 'Defect tab in the bottom nav');
  await page.click('#nav-defect');
  await sleep(400);
  check(await page.locator('#page-defect').isVisible(), 'defect page opens');
  await page.click('#nav-post');
  await sleep(200);
  check((await page.locator('#upload-title').textContent()).indexOf('Defect') >= 0, "post window titled 'Record Defect'");
  check((await page.locator('#wb-label').textContent()).indexOf('Defect photos') >= 0,
    "second group is called 'Defect photos' (not Waybill)");
  check((await page.locator('#btn-submit').textContent()).indexOf('DONE') >= 0, "submit button says '✅ DONE'");
  check(!await page.locator('#due-wrap').isVisible(), 'no Ready-by field for defect records');
  check(await page.locator('#deftype-wrap').isVisible(), 'Record Defect asks 🎨 Designer | 🏭 Production');
  await page.setInputFiles('#js-file', IMG);
  await sleep(500);
  await page.click('#btn-submit');
  await sleep(300);
  check((await page.locator('#toast').textContent()).indexOf('Designer or') >= 0, 'blocked until the defect is labelled');
  await page.click('#deftype-row .deftype-btn[data-dtype="production"]'); await sleep(100);
  await page.click('#deftype-row .deftype-btn[data-dtype="designer"]'); await sleep(100);
  check(await page.evaluate(() => Array.from(document.querySelectorAll('#deftype-row .deftype-btn.active')).map(b => b.getAttribute('data-dtype')).join()) === 'designer',
    'changing your mind switches the choice (🎨 Designer now)');
  await page.click('#btn-submit');
  await sleep(300);
  check((await page.locator('#toast').textContent()).indexOf('Defect photo') >= 0, 'blocked without a defect photo');
  await page.setInputFiles('#wb-file', [IMG2, IMG3]);
  await sleep(600);
  await page.fill('#upload-customer', 'Aina');
  await openOpts();
  await page.fill('#upload-note', 'Torn sleeve x3');
  await page.click('#btn-submit');
  await sleep(900);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Torn sleeve x3');
    return !!(j && j.tab === 'defect' && j.status === 'pending' && j.jsCount === 1 && j.photoIds.length === 3);
  }), 'saved with 1 jobsheet + 2 defect photos, waiting in To Do');
  check(await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Torn sleeve x3').defectType === 'designer'),
    'saved as a 🎨 Designer defect');
  const defCard = page.locator('#defect-list .card').filter({ hasText: 'Torn sleeve x3' });
  check((await defCard.count()) === 1, 'card shows on the Defect page');
  check((await defCard.locator('.chip.dt-designer').count()) === 1, 'card wears the 🎨 Designer chip');
  check(await page.evaluate(() => window.__mockapi.getAllData().defectMonth.count ===
    window.__mockdb.jobs.filter(j => j.tab === 'defect' && j.status !== 'deleted' && j.defectType !== 'designer' && (j.defectType || !j.fromCheck)).length),
    'a 🎨 Designer defect is NOT in the month tally');
  // ✏️ the admin can correct the label afterwards
  const dtRole = await page.evaluate(() => window.__kilang.role);
  await page.evaluate(() => setRole('admin', '1234')); await sleep(250);
  const dtBefore = await page.evaluate(() => window.__mockapi.getAllData().defectMonth.count);
  await page.evaluate(() => openUpload(window.__mockdb.jobs.find(x => x.note === 'Torn sleeve x3').id)); await sleep(350);
  check(await page.locator('#deftype-row .deftype-btn[data-dtype="designer"]').evaluate(b => b.classList.contains('active')),
    'Edit opens with the saved label lit');
  await page.click('#deftype-row .deftype-btn[data-dtype="production"]'); await sleep(100);
  await page.click('#btn-submit'); await sleep(900);
  check(await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Torn sleeve x3').defectType === 'production') &&
    (await defCard.locator('.chip.dt-production').count()) === 1, 'Edit → 🏭 Production: saved, chip changes');
  check(await page.evaluate(() => window.__mockapi.getAllData().defectMonth.count) === dtBefore + 1, 're-labelled to Production → now it counts');
  await page.evaluate(() => openUpload(window.__mockdb.jobs.find(x => x.note === 'Torn sleeve x3').id)); await sleep(350);
  await page.click('#deftype-row .deftype-btn[data-dtype="designer"]'); await sleep(100);
  await page.click('#btn-submit'); await sleep(900);
  check(await page.evaluate(() => window.__mockapi.getAllData().defectMonth.count) === dtBefore, 'back to 🎨 Designer → off the tally again');
  await page.evaluate(r => setRole(r, r === 'admin' ? '1234' : ''), dtRole); await sleep(250);

  // ➕ ALSO SEND — a job already on Defect whose Postage / Delivery was forgotten
  console.log('\n-- ➕ Defect job → also send to Postage / Delivery (no double posting) --');
  await page.evaluate(() => {
    setRole('staff', ''); // it is the same as posting a job: no PIN needed
    window.__mockapi.addJob({ tab: 'defect', category: '', note: 'ALSO-post 5 pcs', jobName: 'ALSO JERSEY', customer: 'Zed',
      photos: ['al1', 'al2', 'al3'], thumbs: ['al1', 'al2', 'al3'], jsCount: 1, defectType: 'production' });
    window.__mockapi.addJob({ tab: 'defect', category: '', note: 'ALSO-deliv 2 pcs', customer: 'Yan',
      photos: ['am1', 'am2'], thumbs: ['am1', 'am2'], jsCount: 1, defectType: 'designer' });
    refresh();
  });
  await sleep(600);
  const alsoCard = page.locator('#defect-list .card').filter({ hasText: 'ALSO-post 5 pcs' });
  await alsoCard.locator('.more-btn').click(); await sleep(300);
  check((await page.locator('#jobmenu-list .jm-also').count()) === 1, '⋯ on a Defect card offers "➕ Also send to Postage / Delivery"');
  await page.click('#jobmenu-list .jm-also'); await sleep(300);
  check(await page.locator('#also-overlay').isVisible() && !await page.locator('#jobmenu-overlay').isVisible(), 'it opens the "Also send to…" window');
  check((await page.locator('#also-sub').textContent()).indexOf('Zed') >= 0 && (await page.locator('#also-sub').textContent()).indexOf('ALSO JERSEY') >= 0,
    'the window names the job (customer + job name)');
  check(!await page.locator('#also-deliv').isVisible() && !await page.locator('#also-post').isVisible(), 'nothing is pre-chosen');
  await page.click('#also-send'); await sleep(250);
  check(await page.locator('#also-overlay').isVisible() && (await page.locator('#toast').textContent()).indexOf('Delivery or') >= 0,
    'Send is blocked until a board is chosen');
  await page.click('#also-tabs button[data-also="delivery"]'); await sleep(150);
  check(await page.locator('#also-deliv').isVisible() && !await page.locator('#also-post').isVisible(), '🚚 Delivery → asks the delivery method');
  await page.click('#also-send'); await sleep(250);
  check((await page.locator('#toast').textContent()).indexOf('delivery method') >= 0, 'Delivery is blocked without a method');
  await page.click('#also-tabs button[data-also="postage"]'); await sleep(150);
  check(await page.locator('#also-post').isVisible() && !await page.locator('#also-deliv').isVisible() &&
    (await page.locator('#also-send').textContent()).indexOf('Postage') >= 0, '📦 Postage → offers the waybill photo; button says "Send to 📦 Postage"');
  await page.setInputFiles('#also-file', [IMG2]); await sleep(900);
  check((await page.locator('#also-thumbs .thumb').count()) === 1, 'the waybill picture shows in the window');
  await page.click('#also-send'); await sleep(900);
  check(!await page.locator('#also-overlay').isVisible() && (await page.locator('#toast').textContent()).indexOf('Also on') >= 0, 'sent — "✅ Also on 📦 Postage now"');
  check(await page.evaluate(() => {
    const d = window.__mockdb.jobs.find(x => x.note === 'ALSO-post 5 pcs' && x.tab === 'defect');
    const p = window.__mockdb.jobs.find(x => x.note === 'ALSO-post 5 pcs' && x.tab === 'postage');
    return !!(p && p.customer === 'Zed' && p.jobName === 'ALSO JERSEY' && p.jsCount === 1 && p.photoIds.length === 2 &&
      p.photoIds[0] === d.photoIds[0] && d.alsoTab === 'postage' && d.alsoJobId === p.id && d.status === 'pending');
  }), 'server: a Postage job with the SAME jobsheet + the waybill, same customer and job name; Defect job untouched');
  check(await page.evaluate(() => window.__kilang.jobs.postage.some(x => x.note === 'ALSO-post 5 pcs')), 'the Postage board has it at once (no refresh needed)');
  check((await alsoCard.count()) === 1 && (await alsoCard.locator('.meta').first().textContent()).indexOf('also on 📦 Postage') >= 0,
    'the Defect card stays and says "➡️ also on 📦 Postage"');
  await alsoCard.locator('.more-btn').click(); await sleep(300);
  check((await page.locator('#jobmenu-list .jm-also').count()) === 0, 'it cannot be sent a second time');
  await page.evaluate(() => closeJobMenu()); await sleep(150);
  await page.click('#nav-postage'); await sleep(500);
  const alsoParcel = page.locator('#postage-list .card').filter({ hasText: 'ALSO-post 5 pcs' });
  check((await alsoParcel.count()) === 1, 'the parcel shows on the Postage page');
  check((await alsoParcel.textContent()).indexOf('Edit → add it') < 0, 'with its waybill in place (no "Edit → add it")');
  // 🚚 the Delivery way, with a Ready-by day
  await page.click('#nav-defect'); await sleep(500);
  await page.locator('#defect-list .card').filter({ hasText: 'ALSO-deliv 2 pcs' }).locator('.more-btn').click(); await sleep(300);
  await page.click('#jobmenu-list .jm-also'); await sleep(300);
  check((await page.locator('#also-tabs .deftype-btn.active').count()) === 0 && (await page.locator('#also-thumbs .thumb').count()) === 0,
    'the window opens clean for the next job');
  await page.click('#also-tabs button[data-also="delivery"]'); await sleep(150);
  await page.click('#also-cats button[data-acat="bus"]'); await sleep(100);
  await page.selectOption('#also-due-day', '28');
  await page.click('#also-send'); await sleep(900);
  check(await page.evaluate(() => {
    const d = window.__mockdb.jobs.find(x => x.note === 'ALSO-deliv 2 pcs' && x.tab === 'defect');
    const v = window.__mockdb.jobs.find(x => x.note === 'ALSO-deliv 2 pcs' && x.tab === 'delivery');
    return !!(v && v.category === 'bus' && v.customer === 'Yan' && v.photoIds.length === 1 && v.photoIds[0] === d.photoIds[0] &&
      new Date(Number(v.dueAt)).getDate() === 28 && d.alsoTab === 'delivery');
  }), 'Delivery · 🚌 Bus job created with the jobsheet page only and the Ready-by day');
  await page.click('#nav-delivery'); await sleep(500);
  check((await page.locator('#delivery-list .card').filter({ hasText: 'ALSO-deliv 2 pcs' }).count()) === 1, 'it shows on the Delivery page');
  // tidy up: later sections count the boards
  await page.evaluate(r => {
    for (let i = window.__mockdb.jobs.length - 1; i >= 0; i--) if (String(window.__mockdb.jobs[i].note).indexOf('ALSO-') === 0) window.__mockdb.jobs.splice(i, 1);
    setRole(r, r === 'admin' ? '1234' : '');
    refresh();
  }, dtRole);
  await sleep(600);

  // 🧪 TEST TAB — test prints, proof kept at full camera quality
  console.log('\n-- 🧪 TEST tab: post a test print, proof at full quality --');
  const fsT = require('fs');
  check((await page.locator('#nav-test').count()) === 1 && (await page.locator('#nav-test .nav-lbl').textContent()) === 'Test', 'Test tab in the bottom nav, after Defect');
  check(await page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('nav button')).map(b => b.id);
    return ids.join() === 'nav-want,nav-delivery,nav-postage,nav-defect,nav-test,nav-post';
  }), 'nav order: Checking · Delivery · Postage · Defect · Test · Post');
  check(await page.evaluate(() => {
    const bs = Array.from(document.querySelectorAll('nav button')).map(b => b.getBoundingClientRect());
    const lb = Array.from(document.querySelectorAll('nav .nav-lbl')).map(b => b.getBoundingClientRect());
    let ok = bs[bs.length - 1].right <= window.innerWidth + 1 && bs[0].left >= -1;
    for (let i = 1; i < lb.length; i++) if (lb[i].left < lb[i - 1].right - 0.5) ok = false; // labels never overlap
    return ok;
  }), 'all six buttons fit the phone width, labels do not overlap');
  await page.click('#nav-test'); await sleep(400);
  check(await page.locator('#page-test').isVisible() && !await page.locator('#page-defect').isVisible(), 'the Test page opens');
  await page.click('#nav-post'); await sleep(250);
  check((await page.locator('#upload-title').textContent()).indexOf('Test Print') >= 0, "post window titled '🧪 Post Test Print'");
  check(await page.locator('#generic-photos').isVisible() && !await page.locator('#postage-groups').isVisible() &&
    (await page.locator('#photos-label').textContent()).indexOf('Printed photos') >= 0 &&
    (await page.locator('#photos-add-btn').textContent()).indexOf('Add Printed Photo') >= 0,
    'ONE upload section only: 🖨️ Printed photos (no Jobsheet section)');
  check((await page.locator('#upload-overlay .photo-btn:visible').count()) === 1, 'exactly one "add photo" button in the window');
  check(!await page.locator('#deftype-wrap').isVisible() && !await page.locator('#next-wrap').isVisible() && !await page.locator('#upload-cat-wrap').isVisible(),
    'no defect / pipeline / delivery-method questions');
  check(await page.locator('#test-wrap').isVisible() && (await page.locator('#tg-row .deftype-btn').count()) === 2 &&
    (await page.locator('#tkind-row .deftype-btn').count()) === 2 && await page.locator('#upload-pic').isVisible(),
    'asks: 📨 Telegram Yes/No · 🧵 Sewing or 📷 Picture · 🧑‍💼 Person in charge');
  check((await page.locator('#test-wrap .deftype-btn.active').count()) === 0, 'nothing pre-chosen');
  await page.fill('#upload-customer', 'Tina');
  await page.fill('#upload-jobname', 'TEST JERSEY');
  await openOpts();
  check(await page.locator('#due-wrap').isVisible(), 'a test print can have a Ready-by');
  await page.fill('#upload-note', 'TESTPRINT front only');

  check(await page.evaluate(() => {
    const k = document.getElementById('tkind-row').getBoundingClientRect(), t = document.getElementById('tg-row').getBoundingClientRect();
    const p = document.getElementById('upload-pic').getBoundingClientRect();
    return k.bottom <= t.top && t.bottom <= p.top;
  }), 'order: 🧵 Sewing or Picture FIRST, then 📨 Telegram, then Person in charge');
  await page.click('#btn-submit'); await sleep(300);
  check(await page.locator('#upload-overlay').isVisible() && (await page.locator('#toast').textContent()).indexOf('Sewing or') >= 0,
    'blocked until Sewing or Picture is chosen (asked first)');
  await page.click('#tkind-row .deftype-btn[data-tkind="sewing"]'); await sleep(80);
  await page.click('#btn-submit'); await sleep(300);
  check(await page.locator('#upload-overlay').isVisible() && (await page.locator('#toast').textContent()).indexOf('Telegram') >= 0,
    'then blocked until Telegram Yes/No is chosen');
  await page.click('#tg-row .deftype-btn[data-tg="no"]'); await sleep(80);
  await page.click('#tg-row .deftype-btn[data-tg="yes"]'); await sleep(80);
  check(await page.evaluate(() => Array.from(document.querySelectorAll('#tg-row .deftype-btn.active')).map(b => b.getAttribute('data-tg')).join()) === 'yes',
    'Yes / No is one choice at a time');
  await page.fill('#upload-pic', 'Zhi Hoe');
  // everything else is filled in — only the photo is missing
  await page.click('#btn-submit'); await sleep(300);
  check(await page.locator('#upload-overlay').isVisible() && (await page.locator('#toast').textContent()).indexOf('Printed photo') >= 0 &&
    await page.evaluate(() => !window.__mockdb.jobs.some(x => x.note === 'TESTPRINT front only')),
    'the Printed photo is compulsory — blocked without one, nothing posted');
  await page.setInputFiles('#photos-file', [IMG]); await sleep(700);
  await page.click('#btn-submit'); await sleep(1100);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TESTPRINT front only');
    return !!(j && j.tab === 'test' && j.status === 'pending' && j.customer === 'Tina' && j.jobName === 'TEST JERSEY' && j.photoIds.length === 1 && !Number(j.jsCount));
  }), 'saved on the Test board with its printed photo (no jobsheet pages)');
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TESTPRINT front only');
    return j.telegram === 'yes' && j.testKind === 'sewing' && j.pic === 'Zhi Hoe';
  }), 'Telegram YES · Sewing · person in charge saved');
  const tp_tCard = page.locator('#test-list .card').filter({ hasText: 'TESTPRINT front only' });
  check((await tp_tCard.count()) === 1 && (await tp_tCard.locator('.btn.green').textContent()).indexOf('Take Proof Photo') >= 0, 'card shows with "Done! Take Proof Photo"');
  check((await page.locator('#badge-test').textContent()) === '1', 'red badge counts the waiting test print');
  check((await tp_tCard.locator('.chip.tg-yes').count()) === 1 && (await tp_tCard.locator('.chip.tkind').textContent()).indexOf('Sewing') >= 0 &&
    (await tp_tCard.locator('.chip.pic').textContent()).indexOf('Zhi Hoe') >= 0 &&
    (await tp_tCard.locator('.chip-row .chip').first().textContent()).indexOf('Sewing') >= 0, 'card chips: 🧵 Sewing first · 📨 Telegram: YES · 🧑‍💼 Zhi Hoe');
  check((await tp_tCard.locator('.tg-line').count()) === 1, 'card tells the worker: ALSO upload the printed photo to Telegram');
  check((await tp_tCard.locator('.photo-pair').count()) === 0 && (await tp_tCard.locator('.lost-photo').count()) === 0 &&
    (await tp_tCard.locator('img[data-img]').count()) >= 1, 'card shows the printed photo on its own (no empty Jobsheet / Printed halves)');
  // ✏️ edit: add a printed photo, change the three details
  const tp_role = await page.evaluate(() => window.__kilang.role);
  await page.evaluate(() => setRole('admin', '1234')); await sleep(250);
  await page.evaluate(() => openUpload(window.__mockdb.jobs.find(x => x.note === 'TESTPRINT front only').id)); await sleep(400);
  check(await page.locator('#test-wrap').isVisible() &&
    await page.evaluate(() => document.querySelector('#tg-row .deftype-btn.active').getAttribute('data-tg') === 'yes' &&
      document.querySelector('#tkind-row .deftype-btn.active').getAttribute('data-tkind') === 'sewing' && document.getElementById('upload-pic').value === 'Zhi Hoe'),
    'Edit opens with the saved Telegram / Sewing / person in charge');
  check((await page.locator('#pic-list option').count()) >= 1, 'names used before are offered for Person in charge');
  check(await page.locator('#generic-photos').isVisible() && !await page.locator('#postage-groups').isVisible() &&
    (await page.locator('#upload-thumbs .thumb').count()) === 1, 'Edit shows the same single Printed photos list, with the photo in it');
  await page.setInputFiles('#photos-file', [IMG2]); await sleep(700);
  await page.click('#tg-row .deftype-btn[data-tg="no"]'); await sleep(80);
  await page.click('#tkind-row .deftype-btn[data-tkind="picture"]'); await sleep(80);
  await page.fill('#upload-pic', 'Mei');
  await page.click('#btn-submit'); await sleep(1000);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TESTPRINT front only');
    return j.telegram === 'no' && j.testKind === 'picture' && j.pic === 'Mei' && j.photoIds.length === 2 && !Number(j.jsCount);
  }), 'Edit saved: Telegram no · Picture · Mei, and a second Printed photo added');
  check((await tp_tCard.locator('.chip.tg-no').count()) === 1 && (await tp_tCard.locator('.tg-line').count()) === 0 &&
    (await tp_tCard.locator('.chip.tkind').textContent()).indexOf('Picture') >= 0 && (await tp_tCard.locator('.photo-pair').count()) === 0,
    'card follows: Telegram no (reminder gone) · 📷 Picture · both printed photos in one carousel');
  await page.evaluate(r => setRole(r, r === 'admin' ? '1234' : ''), tp_role); await sleep(250);
  check((await tp_tCard.locator('.orig-link').count()) === 0, 'no full-quality link before the proof');
  // the proof — a "camera" file far bigger than the app's 1100px copy
  const tp_BIG = path.join(__dirname, 'test-big.png');
  await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1800;
    const g = c.getContext('2d');
    for (let i = 0; i < 400; i++) { g.fillStyle = 'hsl(' + (i * 37 % 360) + ',80%,' + (30 + i % 40) + '%)'; g.fillRect((i * 97) % 2400, (i * 61) % 1800, 300, 200); }
    window.__bigPng = c.toDataURL('image/png').split(',')[1];
  });
  fsT.writeFileSync(tp_BIG, Buffer.from(await page.evaluate(() => window.__bigPng), 'base64'));
  const tp_bigSize = fsT.statSync(tp_BIG).size;
  const tp_tId = await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'TESTPRINT front only').id);
  await clickSafe(tp_tCard.locator('.btn.green'));
  await page.setInputFiles('#proof-file', tp_BIG); await sleep(1800);
  check(await page.evaluate(id => window.__mockdb.jobs.find(x => x.id === id).status === 'done', tp_tId), 'proof photo → the test print is Done');
  const tp_oInfo = await page.evaluate(id => {
    const j = window.__mockdb.jobs.find(x => x.id === id);
    return j.proofOrigId ? Object.assign({ id: j.proofOrigId }, window.__mockdb.origs[j.proofOrigId]) : null;
  }, tp_tId);
  check(!!tp_oInfo && tp_oInfo.bytes === tp_bigSize && tp_oInfo.mime === 'image/png',
    'the FULL-QUALITY copy reached the server byte-for-byte (' + tp_bigSize + ' bytes, PNG) — not shrunk');
  check((await tp_tCard.locator('.proof img').count()) === 1, 'the card shows the proof (light copy — fast)');
  const tp_oHref = await tp_tCard.locator('a.orig-link').getAttribute('href').catch(() => null);
  check(!!tp_oHref && tp_oHref.indexOf('drive.google.com/file/d/' + tp_oInfo.id) >= 0 && (await tp_tCard.locator('a.orig-link').getAttribute('target')) === '_blank',
    'the card links to the FULL-QUALITY photo in Drive (opens outside the app)');
  check((await page.locator('#badge-test').isVisible()) === false, 'badge clears once it is printed');
  // a file too big to send in one go is re-saved at FULL size, top quality
  await page.evaluate(() => { window.__ORIG_MAX = 1000; });
  await page.evaluate(id => startReProof(id), tp_tId).catch(() => {});
  await page.setInputFiles('#proof-file', tp_BIG); await sleep(1800);
  const tp_oInfo2 = await page.evaluate(id => {
    const j = window.__mockdb.jobs.find(x => x.id === id);
    return j.proofOrigId ? Object.assign({ id: j.proofOrigId }, window.__mockdb.origs[j.proofOrigId]) : null;
  }, tp_tId);
  check(!!tp_oInfo2 && tp_oInfo2.id !== tp_oInfo.id && tp_oInfo2.mime === 'image/jpeg' && tp_oInfo2.bytes > 20000,
    'Retake: a new full-quality copy replaces the old one (oversized file → full-size JPEG)');
  await page.evaluate(() => { delete window.__ORIG_MAX; });
  check((await tp_tCard.locator('a.orig-link').getAttribute('href')).indexOf(tp_oInfo2.id) >= 0, 'the link follows the retake');
  // other boards are untouched: their proofs stay light, no full-quality upload
  const tp_nOrig = await page.evaluate(() => Object.keys(window.__mockdb.origs || {}).length);
  await page.evaluate(() => { window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'TESTPRINT plain delivery', customer: 'Tina', photos: ['tp1'], thumbs: ['tp1'] }); refresh(); });
  await sleep(500);
  await page.click('#nav-delivery'); await sleep(400);
  const tp_pdId = await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'TESTPRINT plain delivery').id);
  await page.evaluate(id => startProof(id), tp_pdId).catch(() => {});
  await page.setInputFiles('#proof-file', tp_BIG); await sleep(1500);
  check(await page.evaluate(n => Object.keys(window.__mockdb.origs || {}).length === n, tp_nOrig) &&
    (await page.locator('#delivery-list .card').filter({ hasText: 'TESTPRINT plain delivery' }).locator('.orig-link').count()) === 0,
    'a Delivery proof sends NO full-quality copy (only Test prints do)');
  // remove proof → back to To Do, link gone
  await page.click('#nav-test'); await sleep(400);
  await page.evaluate(id => removeProof(id), tp_tId); await sleep(250);
  await page.click('#confirm-yes').catch(() => {}); await sleep(600);
  check(await page.evaluate(id => { const j = window.__mockdb.jobs.find(x => x.id === id); return j.status === 'pending' && !j.proofOrigId; }, tp_tId) &&
    (await tp_tCard.locator('.orig-link').count()) === 0, 'Remove Proof → back to To Do, the full-quality copy goes too');
  // 🔍 → 🧪 the Checking page can send a jobsheet on to Test
  console.log('\n-- 🔍 Checking → 🧪 Test (after ❤️) --');
  await page.click('#nav-want'); await sleep(350);
  await page.click('#nav-post'); await sleep(250);
  check((await page.locator('#next-chips button[data-next="test"]').count()) === 1, '"After check send to" offers 🧪 Test');
  check(!await page.locator('#test-wrap').isVisible(), 'no test questions until Test is chosen');
  await page.click('#next-chips button[data-next="test"]'); await sleep(250);
  check(await page.locator('#test-wrap').isVisible() && await page.locator('#postage-groups').isVisible() &&
    (await page.locator('#wb-label').textContent()).indexOf('Printed photos') >= 0, 'choosing 🧪 Test shows the test questions + Jobsheet | Printed groups');
  check((await page.locator('#btn-submit').textContent()).indexOf('🧪 Test') >= 0, 'Post button says "Post → 🧪 Test"');
  await page.click('#next-chips button[data-next="postage"]'); await sleep(200);
  check(!await page.locator('#test-wrap').isVisible() && (await page.locator('#wb-label').textContent()).indexOf('Waybill') >= 0, 'switching to 📦 Postage puts the Waybill group back');
  await page.click('#next-chips button[data-next="test"]'); await sleep(200);
  await page.setInputFiles('#js-file', [IMG, IMG2]); await sleep(900);
  await page.setInputFiles('#wb-file', [IMG3]); await sleep(700);
  await page.locator('#agent-chips .agent-chip', { hasText: 'SN' }).first().click();
  await page.click('#tg-row .deftype-btn[data-tg="yes"]'); await sleep(80);
  await page.click('#tkind-row .deftype-btn[data-tkind="picture"]'); await sleep(80);
  await page.fill('#upload-pic', 'Bob');
  await openOpts();
  await page.fill('#upload-note', 'TESTPRINT via check');
  await page.click('#btn-submit'); await sleep(1100);
  check(!await page.locator('#confirm-overlay').isVisible(), 'no "is the last photo the waybill sticker?" question for a Test job');
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'TESTPRINT via check' && x.tab === 'want');
    return !!(j && j.nextTab === 'test' && j.jsCount === 2 && j.photoIds.length === 3 && j.telegram === 'yes' && j.testKind === 'picture' && j.pic === 'Bob');
  }), 'the check is saved bound for Test: 2 jobsheet + 1 printed, Telegram yes · Picture · Bob');
  check((await page.locator('#topcard .foot .cap').textContent()).indexOf('→🧪 after ✅') >= 0, 'swipe deck shows →🧪');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; }); await sleep(200);
  pb = await page.locator('#topcard').boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(pb.x + pb.width / 2 + i * 25, pb.y + pb.height / 2, { steps: 2 });
  await page.mouse.up();
  await sleep(900);
  check(await page.evaluate(() => {
    const t = window.__mockdb.jobs.find(x => x.note === 'TESTPRINT via check' && x.tab === 'test');
    return !!(t && t.fromCheck && t.status === 'pending' && t.jsCount === 2 && t.photoIds.length === 3 && t.telegram === 'yes' && t.testKind === 'picture' && t.pic === 'Bob' && t.customer === 'SN');
  }), '❤️ pushed it to the Test board with photos, split and all three details');
  check((await page.locator('#toast').textContent()).indexOf('sent to Test') >= 0, 'toast says "sent to Test"');
  const tp_gotMeta = await page.locator('#want-responded .card').filter({ hasText: 'TESTPRINT via check' }).locator('.meta').textContent();
  check(tp_gotMeta.indexOf('Test: ⏳ To Do') >= 0, 'Got It card shows the Test job live (Test: ⏳ To Do)');
  check((await page.locator('#want-responded .card').filter({ hasText: 'TESTPRINT via check' }).locator('.chip.tg-yes').count()) === 1, '…with its test chips');
  await page.click('#nav-test'); await sleep(450);
  const tp_cCard = page.locator('#test-list .card').filter({ hasText: 'TESTPRINT via check' });
  check((await tp_cCard.count()) === 1 && (await tp_cCard.locator('.tg-line').count()) === 1 &&
    (await tp_cCard.locator('.chip.pic').textContent()).indexOf('Bob') >= 0 && (await tp_cCard.textContent()).indexOf('passed check') >= 0,
    'it shows on the Test page: passed check · Telegram reminder · 🧑‍💼 Bob');
  check((await tp_cCard.locator('.photo-pair .lbl').first().textContent()).indexOf('Jobsheet') >= 0 &&
    (await tp_cCard.locator('.photo-pair .lbl').nth(1).textContent()).indexOf('Printed') >= 0,
    'a Test job that came from Checking still shows 📄 Jobsheet | 🖨️ Printed');
  const tp_role2 = await page.evaluate(() => window.__kilang.role);
  await page.evaluate(() => { setRole('admin', '1234'); openUpload(window.__mockdb.jobs.find(x => x.note === 'TESTPRINT via check' && x.tab === 'test').id); }); await sleep(450);
  check(await page.locator('#postage-groups').isVisible() && (await page.locator('#js-thumbs .thumb').count()) === 2 && (await page.locator('#wb-thumbs .thumb').count()) === 1,
    '…and its Edit window keeps both groups (2 jobsheet + 1 printed)');
  await page.evaluate(r => { closeUpload(); setRole(r, r === 'admin' ? '1234' : ''); }, tp_role2); await sleep(250);

  // 📺 the TV: Test is its own column in View B; View A flags waiting test prints
  await page.setViewportSize({ width: 1600, height: 900 }); await sleep(200);
  await page.evaluate(() => { setPvView('a'); openProdView(); }); await sleep(700);
  check(!await page.locator('#pv-col-test').isVisible() && await page.locator('#pv-view-b-cnt').isVisible() &&
    Number(await page.locator('#pv-view-b-cnt').textContent()) >= 1, 'View A: no Test column, but the View B button shows how many test prints are waiting');
  await page.click('#pv-view-b'); await sleep(500);
  const tp_tv = await page.evaluate(() => {
    const d = document.getElementById('pv-defect').closest('.pv-col').getBoundingClientRect();
    const t = document.getElementById('pv-col-test').getBoundingClientRect();
    const sb = Array.from(document.querySelectorAll('#pv-statsbar .pv-sb')).filter(e => getComputedStyle(e).display !== 'none').map(e => Math.round(e.getBoundingClientRect().height));
    return { right: t.left >= d.right - 1, sameH: Math.abs(d.height - t.height) < 2, sameW: Math.abs(d.width - t.width) < 2,
      rounded: parseFloat(getComputedStyle(document.getElementById('pv-col-test')).borderTopLeftRadius) >= 12,
      card: Array.from(document.querySelectorAll('#pv-test .pv-card2')).some(c => c.textContent.indexOf('TEST JERSEY') >= 0),
      cnt: document.querySelector('#pv-test .pv-count').textContent, sb: sb,
      tile: (document.querySelector('#pv-statsbar .pv-sb.test') || {}).textContent || '',
      imgs: Array.from(document.querySelectorAll('#pv-test img[data-img]')).every(i => i.getAttribute('data-vis') === '1') };
  });
  check(tp_tv.right && tp_tv.sameH && tp_tv.sameW && tp_tv.rounded, 'View B: 🧪 Test is a full column of its own, right of Defect, same size, rounded header');
  const tp_share = await page.evaluate(() => {
    const w = getComputedStyle(document.querySelector('#prodview .pv-grid')).gridTemplateColumns.split(' ').map(parseFloat);
    const sum = w.reduce((a, b) => a + b, 0);
    return w.map(x => x / sum);
  });
  check(tp_share.length === 4 && Math.abs(tp_share[0] - 0.33) < 0.008 && Math.abs(tp_share[1] - 0.33) < 0.008 &&
    Math.abs(tp_share[2] - 0.17) < 0.008 && Math.abs(tp_share[3] - 0.17) < 0.008,
    'on a TV / PC screen: Delivery 33% · Postage 33% · Defect 17% · 4th column 17% (' + tp_share.map(x => Math.round(x * 1000) / 10 + '%').join(' · ') + ')');
  check(tp_tv.card && tp_tv.cnt.indexOf('To print') >= 0 && tp_tv.imgs, 'the test print shows in it with its own counts (pictures loading)');
  check(tp_tv.tile.indexOf('To print') >= 0 && tp_tv.tile.indexOf('Printed') >= 0, 'top strip Test tile: To print / Printed');
  check(tp_tv.sb.length === 4 && tp_tv.sb.every(h => h <= 47 && h >= 40) && new Set(tp_tv.sb).size === 1, 'top strip is ~15% shorter (' + tp_tv.sb[0] + 'px, was 54px), all tiles equal');
  check(await page.evaluate(() => Array.from(document.querySelectorAll('#pv-statsbar .pv-nb')).every(e => e.scrollWidth <= e.clientWidth + 1 &&
    e.getBoundingClientRect().bottom <= e.closest('.pv-sb').getBoundingClientRect().bottom + 0.5)), 'no number is clipped in the shorter strip');
  check(await page.evaluate(() => { const h = document.getElementById('pv-month').getBoundingClientRect().height; return h <= 60 && h >= 40; }),
    'the defect tally is the compact half-height bar');
  await page.evaluate(() => { setPvView('a'); closeProdView(); }); await sleep(200);
  await page.setViewportSize({ width: 390, height: 740 }); await sleep(250);
  // tidy up
  await page.evaluate(() => {
    for (let i = window.__mockdb.jobs.length - 1; i >= 0; i--) if (String(window.__mockdb.jobs[i].note).indexOf('TESTPRINT') === 0) window.__mockdb.jobs.splice(i, 1);
    refresh();
  });
  await sleep(600);
  try { fsT.unlinkSync(tp_BIG); } catch (e) {}
  await page.click('#nav-defect'); await sleep(400);
  check((await defCard.locator('.photo-pair .lbl').nth(1).textContent()).indexOf('Defect') >= 0,
    'card shows Jobsheet | Defect side by side');
  check((await defCard.locator('.btn.green').count()) === 1, "defect needs a PROOF: 'Done! Take Proof Photo' button shown");
  check((await page.locator('#badge-defect').textContent()) === '1', 'red badge counts the open defect');
  check((await page.locator('#defect-list .stat-row').count()) === 1, 'Balance/Completed boxes on the Defect page too');
  await viaMore(defCard, '.jm-edit');
  await sleep(300);
  check((await page.locator('#js-thumbs .thumb').count()) === 1 && (await page.locator('#wb-thumbs .thumb').count()) === 2,
    'edit splits jobsheet / defect photos back into their groups');
  await page.click('#upload-overlay .x-close');
  await sleep(200);
  // fixing the defect: proof photo completes it
  await clickSafe(defCard.locator('.btn.green').first());
  await page.setInputFiles('#proof-file', IMG);
  await sleep(800);
  check(await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Torn sleeve x3');
    return j.status === 'done' && !!j.proofPhotoId;
  }), 'proof photo marks the defect DONE on the server');
  check((await moreCount(defCard, '.jm-reproof')).n === 1, 'Retake/Remove proof tools available on defects too');
  check(!await page.locator('#badge-defect').isVisible(), 'badge clears when the defect is fixed');
  await page.click('#nav-postage');
  await sleep(300);

  console.log("\n-- defect: Haven't received → Problem page too --");
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'defect', category: '', note: 'Def-missing', customer: 'SN',
      photos: ['dm1', 'dm2'], thumbs: ['dm1', 'dm2'], jsCount: 1 });
  });
  await page.evaluate(() => refresh());
  await sleep(500);
  await page.click('#nav-defect');
  await sleep(400);
  const dmCard = page.locator('#defect-list .card').filter({ hasText: 'Def-missing' });
  check((await moreCount(dmCard, '.jm-warn')).n === 1, "defect ⋯ menu offers '❓ Haven't received'");
  check((await moreCount(dmCard, '.jm-sticker')).n === 0, 'but NOT No sticker (postage-only)');
  await viaMore(dmCard, '.jm-warn');
  await sleep(500);
  check((await dmCard.locator('.prob-line').textContent()).indexOf('Reported at') >= 0, "defect card shows '🚨 Reported at <time>'");
  await page.click('#problem-btn');
  await sleep(400);
  const dmProb = page.locator('#problem-list .prob-card').filter({ hasText: 'Def-missing' });
  check((await dmProb.count()) === 1 && (await dmProb.textContent()).indexOf('Defect') >= 0,
    'listed on the Problem page, labelled Defect');
  await dmProb.locator('.btn.green').click();
  await page.setInputFiles('#print-file', IMG);
  await sleep(900);
  check(await page.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Def-missing').problem === 'printed'),
    'office solves it with the printing photo, same loop');
  await page.evaluate(() => {
    document.getElementById('problem-overlay').classList.remove('show');
    window.__mockdb.jobs.find(x => x.note === 'Def-missing').status = 'archived';
  });
  await page.evaluate(() => refresh());
  await sleep(400);

  console.log('\n-- 📦 Stock Count: fixed list, targets, action column --');
  await page.evaluate(() => setRole('staff', ''));
  await sleep(200);
  // 📦 header chip: when the stock was last counted; one tap opens the page
  check((await page.locator('#inv-chip').textContent()).indexOf('not counted yet') >= 0 &&
    await page.locator('#inv-chip').evaluate(e => e.classList.contains('stale')),
    'header chip reads "📦 Stock not counted yet" in amber');
  await page.click('#inv-chip'); await sleep(500);
  check(await page.locator('#inventory-overlay').isVisible(), 'tapping the chip opens Stock Count straight away');
  await page.evaluate(() => closeInventory()); await sleep(200);
  await viaMenu('#inventory-btn');
  await sleep(500);
  check(await page.locator('#inventory-overlay').isVisible(), 'Stock Count opens from the ☰ menu (staff too)');
  check((await page.locator('#inv-body .inv-sec-head').count()) === 4 &&
    (await page.locator('#inv-body').textContent()).indexOf('ACCESSORIES') >= 0 &&
    (await page.locator('#inv-body').textContent()).indexOf('PAPER') >= 0,
    'four sections render: Fabric, Accessories, Ink AND Paper');
  check((await page.locator('#inv-body .inv-in').count()) === 20, 'all 20 catalog items have a stock input');
  const invTxt = await page.locator('#inv-body').textContent();
  check(invTxt.indexOf('Polysoft') >= 0 && invTxt.indexOf('Black Loban') >= 0 &&
    invTxt.indexOf('White Loban') >= 0 && invTxt.indexOf('Mini Square') >= 0 &&
    invTxt.indexOf('Black Collar') >= 0 && invTxt.indexOf('White Collar') >= 0 && invTxt.indexOf('Jobsheet Paper') >= 0,
    'in: Polysoft, Mini Square · Accessories: Lobans + Collars · Paper: Jobsheet Paper');
  check((await page.locator('#inv-body .inv-in').evaluateAll(els => els.map(e => e.getAttribute('data-item')).slice(0, 14).join('|'))) ===
    'Eyelet|Mini Eyelet|Interlock|RJPK|Hexagon|Lycra 280|Polysoft|Ultron|Mesh|Mini Square|Black Loban|White Loban|Black Collar|White Collar',
    'fabric rows in shelf order, then the Accessories');
  check(invTxt.indexOf('Cotton') < 0 && invTxt.indexOf('Paper - Protection') < 0,
    'Cotton and Paper - Protection removed');
  check((await page.locator('#inv-body .inv-table tr.hd').first().textContent()).indexOf('Target') < 0 &&
    (await page.locator('#inv-body').textContent()).indexOf('Action') < 0,
    'clean table: just Type + Stock (no Target / Action columns)');
  // STRICT whole-list workflow: partials are BLOCKED, one stamp for everything
  check((await page.locator('#inv-last').textContent()).indexOf('Not counted yet') >= 0,
    'header says the list has not been counted yet');
  check((await page.locator('#inv-submit').textContent()).indexOf('(0/20)') >= 0,
    'Submit button counts filled items live (0/20)');
  await page.locator('#inv-body .inv-in[data-item="Eyelet"]').fill('4');
  await page.locator('#inv-body .inv-in[data-item="Ink - Red"]').fill('3');
  await page.locator('#inv-body .inv-in[data-item="Ink - Blue"]').fill('2');
  await page.locator('#inv-body .inv-in[data-item="Paper - Sublimation"]').fill('0');
  await sleep(150);
  check((await page.locator('#inv-submit').textContent()).indexOf('(4/20)') >= 0,
    '…and updates as staff type (4/20)');
  await page.click('#inv-submit');
  await sleep(300);
  check(await page.locator('#confirm-overlay').isVisible() &&
    (await page.locator('#confirm-msg').textContent()).indexOf('missing 16 items') >= 0,
    'partial submit BLOCKED — popup says 16 items still missing');
  await page.click('#confirm-yes'); // "OK, continue counting" — just closes
  await sleep(400);
  check(await page.evaluate(() => window.__mockdb.inv.length === 0),
    'NOTHING was saved — partial counts cannot be submitted');
  check(!(await page.locator('#inv-body .upd').count()), 'no per-item time lines — one stamp for the whole list');
  // fill the rest → full submit goes through
  await page.evaluate(() => {
    document.querySelectorAll('#inv-body .inv-in').forEach(i => {
      if (i.value === '') { i.value = '2'; i.dispatchEvent(new Event('input')); }
    });
  });
  await sleep(150);
  check((await page.locator('#inv-submit').textContent()).indexOf('(20/20)') >= 0,
    'all filled — button reads (20/20)');
  await page.click('#inv-submit');
  await sleep(700);
  check(await page.evaluate(() => window.__mockdb.inv.length === 20 &&
    window.__mockdb.inv.every(r => r.by === 'staff')), 'all 20 values saved on the server (staff, no PIN)');
  check(await page.evaluate(() => window.__mockdb.inv.some(r => r.item === 'Paper - Sublimation' && r.qty === 0)),
    'ZERO stock saves correctly inside the full list');
  check((await page.locator('#inv-chip').textContent()).indexOf('counted just now') >= 0 &&
    !(await page.locator('#inv-chip').evaluate(e => e.classList.contains('stale'))),
    'header chip now reads "📦 Stock counted just now" (green)');
  const hdr = await page.locator('#inv-last').textContent();
  check(hdr.indexOf('WHOLE list') >= 0 && hdr.indexOf('by staff') >= 0,
    'header shows the whole-list date + time · by staff (' + hdr.trim().slice(0, 60) + '…)');
  await page.evaluate(() => closeInventory());
  await sleep(200);
  await page.evaluate(() => setRole('admin', '1234'));
  await sleep(300);
  await viaMenu('#inventory-btn');
  await sleep(500);
  check((await page.locator('#inv-body .inv-in[data-item="Eyelet"]').inputValue()) === '4',
    'admin opens the page and SEES the staff counts prefilled');
  // admin clears ONE item → blocked; refills → full count now by admin
  await page.evaluate(() => {
    const i = document.querySelector('#inv-body .inv-in[data-item="Ink - Red"]');
    i.value = ''; i.dispatchEvent(new Event('input'));
  });
  await sleep(150);
  check((await page.locator('#inv-submit').textContent()).indexOf('(19/20)') >= 0, 'one cleared — (19/20)');
  await page.click('#inv-submit');
  await sleep(300);
  check(await page.locator('#confirm-overlay').isVisible(), 'even ONE missing item blocks the submit');
  await page.click('#confirm-yes');
  await sleep(300);
  await page.locator('#inv-body .inv-in[data-item="Ink - Red"]').fill('5');
  await page.click('#inv-submit');
  await sleep(700);
  check((await page.locator('#inv-last').textContent()).indexOf('by admin') >= 0,
    'full re-count moves the whole-list stamp to admin');
  await page.evaluate(() => closeInventory());
  await sleep(200);
  // empty submission blocked with the same popup
  await viaMenu('#inventory-btn');
  await sleep(500);
  await page.evaluate(() => {
    document.querySelectorAll('#inv-body .inv-in').forEach(i => { i.value = ''; });
  });
  await page.click('#inv-submit');
  await sleep(300);
  check(await page.locator('#confirm-overlay').isVisible() &&
    (await page.locator('#confirm-msg').textContent()).indexOf('WHOLE list') >= 0,
    'empty submission blocked by the same whole-list popup');
  await page.click('#confirm-yes');
  await sleep(300);
  await page.evaluate(() => closeInventory());
  await sleep(200);

  console.log('\n-- bottom nav: icons stay put when tapped --');
  const icoB = await page.locator('#nav-want .ico').boundingBox();
  const lblB = await page.locator('#nav-want .nav-lbl').boundingBox();
  await page.click('#nav-want');
  await sleep(400);
  const icoA = await page.locator('#nav-want .ico').boundingBox();
  const lblA = await page.locator('#nav-want .nav-lbl').boundingBox();
  // 2026 design: the active icon deliberately LIFTS 2px on its glowing
  // squircle — but it must never shift sideways, and labels never move.
  check(Math.abs(icoB.x - icoA.x) < 0.6, 'icon does not shift sideways when its tab becomes active');
  check(icoB.y - icoA.y > 1 && icoB.y - icoA.y < 4, 'active icon lifts gently (by design)');
  check(Math.abs(lblB.x - lblA.x) < 0.6 && Math.abs(lblB.y - lblA.y) < 0.6,
    'label does NOT move at all');
  check(lblA.y >= icoA.y + icoA.height - 3, 'label sits stacked BELOW the icon');

  console.log('\n-- fullscreen viewer: swipe through the photos --');
  await page.click('#nav-delivery');
  await sleep(500);
  const bgCard = page.locator('#delivery-list .card').filter({ hasText: 'Background upload' });
  await bgCard.locator('.car-slide img').first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  await sleep(200);
  await bgCard.locator('.car-slide img').first().click();
  await sleep(300);
  check(await page.locator('#viewer').isVisible(), 'tapping a photo opens the fullscreen viewer');
  check((await page.locator('#viewer-count').textContent()).indexOf('1 / 3') >= 0, "counter shows '1 / 3'");
  const vImg0 = await page.locator('#viewer-img').getAttribute('data-img');
  // finger swipe left = next photo
  const vBox = await page.locator('#viewer').boundingBox();
  await touchDrag(cdp, vBox.x + vBox.width * 0.7, vBox.y + vBox.height / 2, vBox.x + vBox.width * 0.2, vBox.y + vBox.height / 2);
  await sleep(300);
  check((await page.locator('#viewer-count').textContent()).indexOf('2 / 3') >= 0, 'finger swipe left → photo 2');
  check((await page.locator('#viewer-img').getAttribute('data-img')) !== vImg0, 'image actually changed');
  // finger swipe right = back
  await touchDrag(cdp, vBox.x + vBox.width * 0.2, vBox.y + vBox.height / 2, vBox.x + vBox.width * 0.8, vBox.y + vBox.height / 2);
  await sleep(300);
  check((await page.locator('#viewer-count').textContent()).indexOf('1 / 3') >= 0, 'finger swipe right → back to photo 1');
  // arrows work on mobile too
  await page.locator('#viewer-next').click();
  await sleep(250);
  check((await page.locator('#viewer-count').textContent()).indexOf('2 / 3') >= 0, '› arrow also works');
  await page.locator('.viewer-x').click();
  await sleep(250);
  check(!await page.locator('#viewer').isVisible(), '✕ closes the viewer');

  console.log('\n-- viewer speed: thumbnail shows instantly, neighbours prefetch --');
  const vjob = await page.evaluate(() =>
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Viewer speed', photos: ['sf1', 'sf2', 'sf3'], thumbs: ['st1', 'st2', 'st3'] }));
  await page.evaluate(() => refresh());
  await sleep(600);
  const vsCard = page.locator('#delivery-list .card').filter({ hasText: 'Viewer speed' });
  await vsCard.locator('.car-slide img').first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  await sleep(900); // card thumbnails finish downloading
  check((await page.evaluate(ids => ids.every(id => window.__imgRequests.indexOf(id) >= 0),
    [vjob.thumbIds[1], vjob.thumbIds[2]])),
    'a card\'s hidden ‹ › photos preload as soon as the card is on screen');
  await page.evaluate(() => { window.__mocklat = { getImagesData: 1200 }; }); // slow network for the full photos
  await vsCard.locator('.car-slide img').first().click();
  await sleep(250); // far less than the 1200ms the full photo needs
  const quickSrc = await page.locator('#viewer-img').getAttribute('src');
  check(quickSrc.indexOf(vjob.thumbIds[0]) >= 0,
    'viewer shows the cached THUMBNAIL instantly while the full photo downloads');
  await sleep(1700);
  const sharpSrc = await page.locator('#viewer-img').getAttribute('src');
  check(sharpSrc.indexOf(vjob.photoIds[0]) >= 0, 'sharp full-size photo replaces it when it arrives');
  const prefetched = await page.evaluate(ids =>
    ids.filter(id => window.__imgRequests.indexOf(id) >= 0).length, [vjob.photoIds[1], vjob.photoIds[2]]);
  check(prefetched === 2, 'next/previous photos prefetch in the background (instant swiping)');
  await page.evaluate(() => { window.__mocklat = {}; });
  await page.locator('.viewer-x').click();
  await sleep(250);
  // EVERY photo of the set preloads when the viewer opens — not just neighbours
  const vjob5 = await page.evaluate(() =>
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Preload five', photos: ['q1', 'q2', 'q3', 'q4', 'q5'], thumbs: ['q1', 'q2', 'q3', 'q4', 'q5'] }));
  await page.evaluate(() => refresh());
  await sleep(600);
  const p5Card = page.locator('#delivery-list .card').filter({ hasText: 'Preload five' });
  await p5Card.locator('.car-slide img').first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  await sleep(400);
  await p5Card.locator('.car-slide img').first().click();
  await sleep(900);
  check((await page.evaluate(ids => ids.every(id => window.__imgRequests.indexOf(id) >= 0),
    vjob5.photoIds)),
    'opening the viewer preloads ALL its full-size photos, front to back');
  await page.locator('.viewer-x').click();
  await sleep(250);
  await page.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Preload five');
    if (j) j.status = 'archived';
    refresh();
  });
  await sleep(400);
  // postage: tapping a jobsheet photo swipes ONLY jobsheet pages
  await page.click('#nav-postage');
  await sleep(500);
  const pairImg = page.locator('#postage-list .photo-pair .car-slide img').first();
  await pairImg.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await sleep(200);
  await pairImg.click();
  await sleep(300);
  check((await page.locator('#viewer-count').textContent()).indexOf('/ 2') >= 0, 'jobsheet photo opens viewer with ONLY its 2 jobsheet pages');
  await page.locator('.viewer-x').click();
  await sleep(250);
  await page.click('#nav-delivery');
  await sleep(400);

  console.log('\n-- PIN gets priority over image loading --');
  await page.evaluate(() => {
    localStorage.clear(); // forget cached photos so plenty must load
    window.__mocklat = { getImagesData: 900 };
    for (let i = 0; i < 8; i++) {
      window.__mockapi.addJob({ tab: 'postage', category: '', note: 'P' + i, photos: ['zz' + i, 'zz' + i + 'b'], thumbs: ['zt' + i, 'zt' + i + 'b'] });
    }
  });
  await page.click('#nav-postage');
  await sleep(350); // image batches now in flight (900ms each)
  await viaMenu('#role-btn');
  await sleep(150);
  await page.click('#role-admin-btn');
  await page.fill('#pin-input', '1234');
  const tPin = await page.evaluate(() => Date.now());
  await page.click('#pin-wrap .btn.blue');
  await sleep(450); // PIN latency is only 150ms
  check(!await page.locator('#spinner').isVisible(), 'PIN completes fast — NOT stuck behind image downloads');
  check((await page.locator('#role-btn').textContent()).indexOf('Admin') >= 0, 'admin mode on');
  const imgCallsDuring = await page.evaluate(t =>
    window.__mockcalls.filter(c => c.name === 'getImagesData' && c.at > t && c.at < t + 300).length, tPin);
  check(imgCallsDuring === 0, 'zero image downloads started while PIN was checking (priority hold)');
  await page.evaluate(() => { window.__mocklat = {}; });

  console.log('\n-- lazy loading: only visible photos download --');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(2500); // back to the top; let visible batches settle
  const stats = await page.evaluate(() => {
    const req = new Set(window.__imgRequests);
    const ids = Array.from(document.querySelectorAll('#postage-list img[data-img]')).map(el => el.getAttribute('data-img'));
    return { total: ids.length, requested: ids.filter(id => req.has(id)).length };
  });
  check(stats.requested > 0 && stats.requested < stats.total,
    'only on-screen photos requested (' + stats.requested + ' of ' + stats.total + ') — offscreen skipped');
  // scroll down step by step, like a real user
  for (let step = 0; step < 8; step++) {
    await page.evaluate(() => { document.getElementById('scroller').scrollTop += 550; });
    await sleep(250);
  }
  await sleep(1200);
  const stats2 = await page.evaluate(() => {
    const req = new Set(window.__imgRequests);
    const ids = Array.from(document.querySelectorAll('#postage-list img[data-img]')).map(el => el.getAttribute('data-img'));
    return { requested: ids.filter(id => req.has(id)).length };
  });
  check(stats2.requested > stats.requested, 'scrolling down loads more (' + stats.requested + ' → ' + stats2.requested + ')');
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });

  console.log('\n-- PIN watchdog: spinner can never hang forever --');
  await page.evaluate(() => { window.__PIN_TIMEOUT = 700; window.__mocklat = { checkPin: 3000 }; });
  await viaMenu('#role-btn');
  await sleep(150);
  await page.click('#role-admin-btn');
  await page.fill('#pin-input', '1234');
  await page.click('#pin-wrap .btn.blue');
  await sleep(300);
  check(await page.locator('#spinner').isVisible(), 'spinner shows while the network is slow');
  await sleep(750);
  check(!await page.locator('#spinner').isVisible(), 'watchdog closes the spinner instead of spinning forever');
  check((await page.locator('#toast').textContent()).indexOf('Slow network') >= 0, "tells the user: 'Slow network — please try again'");
  await page.evaluate(() => { window.__PIN_TIMEOUT = 0; window.__mocklat = {}; });
  await page.click('#role-overlay .x-close');
  await sleep(150);

  console.log('\n-- instant startup from cache --');
  // localStorage has cached job lists; a reload should render BEFORE the server answers
  await page.evaluate(() => {
    localStorage.setItem('kj_want', JSON.stringify([{
      id: 'cached1', tab: 'want', category: '', note: 'Cached job', photoIds: ['pc1'], thumbIds: ['tc1'],
      status: 'got', createdAt: Date.now(), doneAt: Date.now(), proofPhotoId: '', proofThumbId: ''
    }]));
  });
  await page.reload();
  // count IMMEDIATELY after load, before the mock server (150ms) can answer
  const early = await page.evaluate(() => ({
    cards: document.querySelectorAll('#want-responded .card').length,
    answered: window.__mockcalls.length > 0 && document.querySelector('#want-stack-area .empty') === null
  }));
  check(early.cards === 1, 'cached jobs render instantly, before the server responds');

  console.log('\n-- UX polish: loading skeleton, pill counts, jump links --');
  await sleep(700); // let the reload's first refresh land

  // first-load skeleton: an empty tab must say "Loading", never "Nothing here"
  const skel = await page.evaluate(() => {
    const st = window.__kilang;
    const keep = st.jobs.delivery;
    st.loadedOnce = false;
    st.jobs.delivery = [];
    renderDelivery();
    const txt = document.getElementById('delivery-list').textContent;
    st.loadedOnce = true;
    st.jobs.delivery = keep;
    renderDelivery();
    return txt;
  });
  check(skel.indexOf('Loading jobs') >= 0, 'empty tab says "Loading jobs…" before the first server answer');
  check(skel.indexOf('Nothing here yet') < 0, 'no misleading "Nothing here yet" while still loading');

  // live to-do count on the delivery pills
  await page.evaluate(() => {
    window.__mockapi.addJob({ tab: 'delivery', category: 'lalamove', note: 'Count me', customer: 'CG', photos: ['q1'], thumbs: ['q1'] });
    refresh();
  });
  await sleep(500);
  await page.click('#nav-delivery');
  await sleep(500);
  const pillTxt = await page.locator('#delivery-pills button[data-cat="lalamove"]').textContent();
  check(pillTxt.indexOf('· 1') >= 0, 'delivery pill shows its live to-do count (' + pillTxt.trim() + ')');

  // an empty FILTER explains itself instead of saying "post a job"
  await page.click('#delivery-pills button[data-cat="bus"]');
  await sleep(250);
  const fEmpty = await page.locator('#delivery-list').textContent();
  check(fEmpty.indexOf('No 🚌 Bus jobs') >= 0, 'empty category filter explains itself');
  check(fEmpty.indexOf('Tap All') >= 0, '…and points back to the All pill');
  await page.click('#delivery-pills button[data-cat=""]');
  await sleep(250);

  // tap the counter bar → glide to that section
  await page.evaluate(() => {
    const j = window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Done one', customer: 'SN', photos: ['q2'], thumbs: ['q2'] });
    window.__mockapi.updateStatus(j.id, 'done', 'p', 'pt', null);
    refresh();
  });
  await sleep(500);
  check((await page.locator('#sec-todo-delivery').count()) === 1 && (await page.locator('#sec-done-delivery').count()) === 1,
    'To Do / Done sections have jump anchors');
  await page.evaluate(() => jumpToSec('delivery', 'done'));
  await sleep(700);
  check((await page.evaluate(() => document.getElementById('scroller').scrollTop)) > 0,
    'tapping "✅ done" glides down to the Done section');

  // the Delivered sheet names the job being confirmed
  const dlvCard = page.locator('#delivery-list .card').filter({ hasText: 'Done one' });
  await dlvCard.locator('button:has-text("Delivered? Tap to confirm")').click();
  await sleep(300);
  check(await page.locator('#deliv-overlay').isVisible(), 'Delivered sheet opens');
  const djTxt = await page.locator('#deliv-job').textContent();
  check(djTxt.indexOf('SN') >= 0 && djTxt.indexOf('Done one') >= 0, 'the sheet says WHICH job is being confirmed');
  await page.click('#deliv-overlay .x-close');
  await sleep(250);

  // one-tap refresh chip + Enter submits the PIN
  const chipClick = await page.evaluate(() => {
    const el = document.querySelector('#sync-row .sync-chip');
    return el ? (el.getAttribute('onclick') || '') : '';
  });
  check(chipClick.indexOf('manualRefresh') >= 0, 'the header status chip is a one-tap refresh');
  const pinKey = await page.evaluate(() => document.getElementById('pin-input').getAttribute('onkeydown') || '');
  check(pinKey.indexOf('submitPin') >= 0, 'Enter key submits the admin PIN');

  // switching tabs always starts at the top of the new tab
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 400; });
  await page.click('#nav-postage');
  await sleep(350);
  check((await page.evaluate(() => document.getElementById('scroller').scrollTop)) === 0,
    'switching tabs starts at the top of the new tab');

  // the J&T ready bar jumps EXACTLY to the first ready parcel card
  await page.evaluate(() => {
    // sent long ago (oldest), sent recently, and one READY (unsent) parcel
    const old1 = window.__mockapi.addJob({ tab: 'postage', category: '', note: 'Old sent parcel', customer: 'CG', photos: ['r1', 'r2'], thumbs: ['r1', 'r2'], jsCount: 1 });
    window.__mockapi.updateStatus(old1.id, 'done', 'p', 'pt', null);
    window.__mockapi.markSentJnt(old1.id);
    const new1 = window.__mockapi.addJob({ tab: 'postage', category: '', note: 'New sent parcel', customer: 'SN', photos: ['r3', 'r4'], thumbs: ['r3', 'r4'], jsCount: 1 });
    window.__mockapi.updateStatus(new1.id, 'done', 'p', 'pt', null);
    window.__mockapi.markSentJnt(new1.id);
    const ready = window.__mockapi.addJob({ tab: 'postage', category: '', note: 'Ready parcel', customer: 'WAN', photos: ['r5', 'r6'], thumbs: ['r5', 'r6'], jsCount: 1 });
    window.__mockapi.updateStatus(ready.id, 'done', 'p', 'pt', null);
    // deterministic ordering: force distinct sent times (old = 2 hrs ago)
    window.__mockdb.jobs.find(x => x.id === old1.id).sentAt = Date.now() - 7200000;
    window.__mockdb.jobs.find(x => x.id === new1.id).sentAt = Date.now() - 60000;
    refresh();
  });
  await sleep(500);
  const jbar = await page.locator('#postage-list .jnt-bar').getAttribute('onclick');
  check(String(jbar || '').indexOf('jumpToReady') >= 0, 'J&T ready bar jumps straight to the parcels');
  check((await page.locator('#postage-list .card.jnt-ready').count()) === 1, 'ready (unsent) parcels carry the jump-target marker');

  // Done sorting: READY parcels first, then newest → oldest
  const doneOrder = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#postage-list .card'))
      .map(c => (c.textContent.match(/Old sent parcel|New sent parcel|Ready parcel/) || [''])[0])
      .filter(Boolean));
  check(doneOrder[0] === 'Ready parcel', 'a not-yet-sent parcel sits at the TOP of Done');
  check(doneOrder.indexOf('New sent parcel') < doneOrder.indexOf('Old sent parcel'),
    'sent parcels: newest above, oldest at the bottom');

  // tapping the bar scrolls + flashes the ready card
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; jumpToReady(); });
  await sleep(700);
  check((await page.evaluate(() => document.getElementById('scroller').scrollTop)) > 0, 'the jump actually scrolls down to the card');
  check((await page.evaluate(() => document.querySelector('#postage-list .card.jnt-ready').className.indexOf('flash') >= 0)),
    'the target card flashes a highlight ring so it is easy to spot');

  // Delivery Done sorting: unconfirmed deliveries float above delivered ones
  await page.evaluate(() => {
    const a = window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Confirmed dlv', customer: 'CG', photos: ['s1'], thumbs: ['s1'] });
    window.__mockapi.updateStatus(a.id, 'done', 'p', 'pt', null);
    window.__mockapi.markDelivered(a.id, 'bus', 'Bob');
    const b = window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'Waiting dlv', customer: 'SN', photos: ['s2'], thumbs: ['s2'] });
    window.__mockapi.updateStatus(b.id, 'done', 'p', 'pt', null);
    refresh();
  });
  await sleep(500);
  await page.click('#nav-delivery');
  await sleep(400);
  const dOrder = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#delivery-list .card'))
      .map(c => (c.textContent.match(/Confirmed dlv|Waiting dlv/) || [''])[0])
      .filter(Boolean));
  check(dOrder.indexOf('Waiting dlv') < dOrder.indexOf('Confirmed dlv'),
    'delivery Done: not-yet-confirmed jobs sit above confirmed ones');

  console.log('\n-- Clear Done keeps ready-but-not-sent / not-yet-delivered jobs --');
  await page.evaluate(() => setRole('admin', '1234'));
  await sleep(250);
  await page.evaluate(() => askClearDone());
  await sleep(250);
  check((await page.locator('#confirm-msg').textContent()).indexOf('STAY') >= 0,
    'the confirm text promises waiting jobs stay on the board');
  await page.click('#confirm-yes');
  await sleep(600);
  const afterClear = await page.evaluate(() => ({
    ready: window.__mockdb.jobs.filter(j => j.tab === 'postage' && j.status === 'done' && !j.sentAt).length,
    sentArchived: window.__mockdb.jobs.filter(j => j.tab === 'postage' && j.status === 'archived' && j.sentAt).length,
    waitingDlv: window.__mockdb.jobs.filter(j => j.tab === 'delivery' && j.status === 'done' && !j.deliveredAt).length,
    confirmedArchived: window.__mockdb.jobs.filter(j => j.tab === 'delivery' && j.status === 'archived' && j.deliveredAt).length
  }));
  check(afterClear.ready >= 1, 'READY parcel (not given to J&T) survives Clear Done');
  check(afterClear.sentArchived >= 2, '✔ sent parcels are archived');
  check(afterClear.waitingDlv >= 1, 'done-but-not-confirmed delivery survives Clear Done');
  check(afterClear.confirmedArchived >= 1, '✔ delivered job is archived');
  // the survivors are still visible on the board
  check((await page.locator('#delivery-list .card').filter({ hasText: 'Waiting dlv' }).count()) === 1,
    'the waiting delivery still shows on screen');
  await page.click('#nav-postage');
  await sleep(400);
  check((await page.locator('#postage-list .jnt-bar b').textContent()) === '1',
    'the ready count still says 1 parcel for the truck');

  console.log('\n-- symmetrical photo heights on every card --');
  const pairHs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#postage-list .photo-pair img, #postage-list .photo-pair .lost-photo'))
      .map(e => parseFloat(getComputedStyle(e).height)));
  check(pairHs.length >= 2 && pairHs.every(h => h === pairHs[0] && h > 0),
    'jobsheet & waybill sides share one exact height (' + pairHs[0] + 'px)');
  await page.click('#nav-delivery');
  await sleep(400);
  const singleHs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('#delivery-list .carousel img, #delivery-list .carousel .lost-photo'))
      .map(e => parseFloat(getComputedStyle(e).height)));
  check(singleHs.length >= 2 && singleHs.every(h => h === singleHs[0] && h > 0),
    'every delivery card photo has the same height (' + singleHs[0] + 'px)');

  console.log('\n-- 📈 Performance (daily production KPI) --');
  await page.evaluate(() => setRole('staff', ''));
  await sleep(250);
  check(!(await menuItemVisible('#perf-btn')), 'staff does NOT see Performance');
  await page.evaluate(() => setRole('admin', '1234'));
  await sleep(250);
  check(await menuItemVisible('#perf-btn'), 'admin sees 📈 Performance in the ☰ menu');
  await viaMenu('#perf-btn');
  await sleep(600);
  check(await page.locator('#perf-overlay').isVisible(), 'Performance window opens');
  check((await page.locator('#perf-body .perf-table tr').count()) === 15, 'always shows 14 days (+ header row)');
  check((await page.locator('#perf-body .perf-table tr').nth(1).textContent()).indexOf('Today') >= 0,
    'today is the first row');
  const expPosted = await page.evaluate(() => {
    const t = new Date();
    const sameDay = ms => { const d = new Date(Number(ms)); return d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate(); };
    return window.__mockdb.jobs.filter(j => j.tab !== 'want' && sameDay(j.createdAt)).length;
  });
  const postedCell = (await page.locator('#perf-body .perf-table tr').nth(1).locator('td').nth(1).textContent()).trim();
  check(String(expPosted) === (postedCell === '·' ? '0' : postedCell),
    "today's Posted matches the database (" + postedCell + ')');
  check((await page.locator('#perf-body .perf-sum .cell').count()) === 4, '14-day summary tiles on top');
  await page.evaluate(() => closePerf());
  await sleep(250);

  console.log('\n-- history: ✔ out-the-door jobs on top --');
  await viaMenu('#history-btn');
  await sleep(700);
  const firstHist = await page.locator('#history-results .h-card').first().textContent();
  check(firstHist.indexOf('Sent to J&T') >= 0 || firstHist.indexOf('Delivered') >= 0,
    '✔ delivered / sent jobs sort to the top of Evidence History');
  await page.evaluate(() => closeHistory());
  await sleep(200);

  await ctx.close();

  // ============================================================ DESKTOP
  console.log('\n===== DESKTOP (1280x900, admin) =====');
  const dctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await dctx.route('**aramega.com.my**', r => r.abort());
  const dpage = await dctx.newPage();
  dpage.on('pageerror', e => { fail++; failures.push('JS error: ' + e.message); console.log('  ❌ PAGE JS ERROR: ' + e.message); });
  await dpage.addInitScript(() => {
    localStorage.setItem('kilangRole', 'admin');
    localStorage.setItem('kilangPin', '1234');
  });
  await dpage.goto(URL);
  await sleep(400);
  await dpage.evaluate(() => {
    ['lalamove', 'bus', 'pickup'].forEach((cat, i) => {
      window.__mockapi.addJob({ tab: 'delivery', category: cat, note: 'Desktop job ' + (i + 1), photos: ['x', 'y'], thumbs: ['x', 'y'] });
    });
  });
  await dpage.click('#nav-delivery');
  await sleep(600);
  check((await dpage.locator('#delivery-list .card').count()) === 3, '3 jobs render');
  const cols = await dpage.locator('#delivery-list .grid').first()
    .evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  check(cols === 3, 'grid layout intact (' + cols + ' columns)');
  await dpage.locator('#delivery-list .car-btn.next').first().click();
  await sleep(600);
  const dot2 = await dpage.locator('#delivery-list .car-dots span').nth(1).getAttribute('class');
  check(dot2 === 'on', 'carousel arrows work');
  await dpage.evaluate(() => { window.__mockapi.addJob({ tab: 'want', category: '', note: 'Swipe me', photos: ['x'], thumbs: ['x'] }); });
  await dpage.click('#nav-want');
  await sleep(600);
  const dbox = await dpage.locator('#topcard').boundingBox();
  await dpage.mouse.move(dbox.x + dbox.width / 2, dbox.y + dbox.height / 2);
  await dpage.mouse.down();
  for (let i = 1; i <= 10; i++) await dpage.mouse.move(dbox.x + dbox.width / 2 + i * 30, dbox.y + dbox.height / 2, { steps: 2 });
  await dpage.mouse.up();
  await sleep(700);
  check((await dpage.locator('#want-responded').textContent()).indexOf('Got it') >= 0, 'decision swipe works on desktop');

  console.log('\n-- desktop / TV: overscan-safe board gap --');
  await dpage.click('#menu-btn');
  await sleep(250);
  await dpage.click('#prodview-btn');
  await sleep(600);
  check((await dpage.evaluate(() => {
    const g = getComputedStyle(document.querySelector('#prodview .pv-grid'));
    const s = getComputedStyle(document.querySelector('#prodview .pv-statsbar'));
    return g.paddingLeft === '10px' && g.paddingRight === '10px' &&
      s.paddingLeft === '10px' && s.paddingRight === '10px';
  })), 'big screens get the 10px TV-safe gap each side (TVs crop the picture edges)');
  // the Problems tile is the slimmest — its numbers must never clip
  check((await dpage.evaluate(() => {
    const tile = document.querySelector('#pv-statsbar .pv-sb.prob'); // (the last tile in the page is View B's, hidden here)
    if (!tile) return false;
    const cells = tile.querySelectorAll('.pv-nb');
    const last = cells[cells.length - 1];
    return !!last && last.getBoundingClientRect().right <= tile.getBoundingClientRect().right - 1;
  })), 'Problems tile shows BOTH numbers fully — nothing cut off');
  await dpage.click('#pv-view-b'); await sleep(300);
  check((await dpage.evaluate(() => {
    const tile = document.querySelector('#pv-statsbar .pv-sb.test');
    const cells = tile.querySelectorAll('.pv-nb');
    const last = cells[cells.length - 1], t = tile.getBoundingClientRect();
    return t.width > 0 && !!last && last.getBoundingClientRect().right <= t.right - 1 && cells[0].getBoundingClientRect().left >= t.left;
  })), 'View B: the Test tile shows BOTH numbers fully too');
  await dpage.click('#pv-view-a'); await sleep(300);
  await dpage.click('#prodview .x-close');
  await sleep(250);

  console.log('\n-- desktop viewer: arrows + keyboard --');
  await dpage.click('#nav-delivery');
  await sleep(500);
  await dpage.evaluate(() => {
    window.__mockapi.addJob({ tab: 'delivery', category: 'bus', note: 'PC viewer', photos: ['pc1', 'pc2', 'pc3'], thumbs: ['pt1', 'pt2', 'pt3'] });
  });
  await dpage.click('#menu-btn');
  await sleep(250);
  await dpage.click('#refresh-btn');
  await sleep(250);
  await sleep(600);
  const pcCard = dpage.locator('#delivery-list .card').filter({ hasText: 'PC viewer' });
  await pcCard.locator('.car-slide img').first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  await sleep(200);
  await pcCard.locator('.car-slide img').first().click();
  await sleep(300);
  check(await dpage.locator('#viewer').isVisible(), 'clicking a photo opens the viewer on PC');
  check(await dpage.locator('#viewer-next').isVisible(), '‹ › arrows visible on PC');
  await dpage.locator('#viewer-next').click();
  await sleep(250);
  check((await dpage.locator('#viewer-count').textContent()).indexOf('2 / 3') >= 0, '› arrow → photo 2');
  await dpage.keyboard.press('ArrowRight');
  await sleep(250);
  check((await dpage.locator('#viewer-count').textContent()).indexOf('3 / 3') >= 0, 'keyboard arrow → photo 3');
  await dpage.keyboard.press('ArrowLeft');
  await sleep(250);
  check((await dpage.locator('#viewer-count').textContent()).indexOf('2 / 3') >= 0, 'keyboard back → photo 2');
  await dpage.keyboard.press('Escape');
  await sleep(250);
  check(!await dpage.locator('#viewer').isVisible(), 'Escape closes the viewer');

  await dctx.close();

  // ============================================================ 📮 OUTBOX
  // A clean browser profile of its own: these scenarios RELOAD the page (the
  // app being closed / killed mid-upload), which also restarts the mock server.
  console.log('\n===== 📮 OUTBOX: uploads survive closing the app =====');
  const octx = await browser.newContext({ viewport: { width: 390, height: 740 }, hasTouch: true });
  await octx.route('**aramega.com.my**', r => r.abort());
  // every load in this profile: the first data answer takes 1.2s, so the test
  // can put the "server's" jobs back before the app resumes its outbox
  await octx.addInitScript(() => { window.__mocklat = { getAllData: 1200 }; window.__UP_RETRY_BASE = 300; });
  const op = await octx.newPage();
  op.on('pageerror', e => { fail++; failures.push('JS error (outbox): ' + e.message); console.log('  ❌ PAGE JS ERROR: ' + e.message); });
  op.on('dialog', d => d.accept()); // the "uploads still running — leave?" prompt
  const outboxKeys = () => op.evaluate(() => new Promise(res => {
    const rq = indexedDB.open('kilangOutbox', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('calls', { keyPath: 'key' });
    rq.onsuccess = () => { const g = rq.result.transaction('calls').objectStore('calls').getAll(); g.onsuccess = () => res(g.result.filter(r => !r.sentAt).map(r => r.kind)); };
    rq.onerror = () => res(['ERR']);
  }));
  const postDelivery = async (note, files) => {
    await op.click('#nav-delivery'); await sleep(300);
    await op.click('#nav-post'); await sleep(250);
    await op.setInputFiles('#photos-file', files); await sleep(900);
    await op.click('#upload-cats button[data-cat="bus"]');
    await op.fill('#upload-customer', 'OB');
    await op.click('#more-row'); await sleep(150);
    await op.fill('#upload-note', note);
    await op.click('#btn-submit');
  };
  await op.goto(URL); await sleep(300);
  await op.evaluate(() => { localStorage.setItem('kilangRole', 'staff'); });
  await op.reload(); await sleep(1800);

  console.log('\n-- the app is closed before the job even reached the server --');
  await op.evaluate(() => { window.__mockfail = { addJob: 999 }; }); // no signal at all
  await postDelivery('Outbox-B', [IMG, IMG2]);
  await sleep(1700);
  check(await op.evaluate(() => !window.__mockdb.jobs.some(j => j.note === 'Outbox-B')),
    'no signal: nothing has reached the server yet');
  check((await outboxKeys()).sort().join(',') === 'job,photo',
    'the whole post (job + its 2nd photo) is saved in the on-device outbox');
  check((await op.locator('#upload-pill').textContent()).indexOf('retrying') >= 0,
    'the pill says it is retrying — not a silent failure');
  await op.reload();            // ← the tab is closed / the phone kills the app
  await sleep(4500);            // reopened with signal: first data (1.2s) → resume → job → photo
  check(await op.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Outbox-B');
    return !!(j && j.photoIds.length === 2 && j.photoIds[0] && j.photoIds[1] && j.customer === 'OB' && j.category === 'bus');
  }), 'after reopening, the job AND both photos arrived by themselves — nothing re-uploaded by hand');
  check((await outboxKeys()).length === 0, 'the outbox is empty once the server confirmed everything');
  await op.click('#nav-delivery'); await sleep(500);
  const obCard = op.locator('#delivery-list .card').filter({ hasText: 'Outbox-B' });
  check((await obCard.count()) === 1 && (await obCard.locator('.lost-photo').count()) === 0,
    'the card is on the board with no missing-photo tile');

  console.log('\n-- the app is closed while photos 2 and 3 are still uploading --');
  await op.evaluate(() => { window.__mockfail = { addPhotoToJob: 999 }; });
  await postDelivery('Outbox-A', [IMG, IMG2, IMG3]);
  await sleep(1500);
  check(await op.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Outbox-A');
    return !!j && !j.photoIds[1] && !j.photoIds[2];
  }), 'the job exists on the server but photos 2 and 3 have not landed');
  check((await outboxKeys()).join(',') === 'photo,photo', 'both missing photos are waiting in the outbox');
  check((await op.locator('#delivery-list .card').filter({ hasText: 'Outbox-A' }).locator('.chip.up').count()) === 1,
    'the card stays "📤 Uploading…" — it never pretends to be finished');
  const serverJobs = await op.evaluate(() => JSON.stringify(window.__mockdb.jobs));
  await op.reload();            // ← app closed mid-upload
  await op.evaluate(s => { JSON.parse(s).forEach(j => window.__mockdb.jobs.push(j)); }, serverJobs); // the server kept its jobs
  await sleep(1700);            // first data is in, resume has just started
  await op.click('#nav-delivery'); await sleep(150);
  await sleep(2600);
  check(await op.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Outbox-A');
    return !!(j && j.photoIds.length === 3 && j.photoIds[1] && j.photoIds[2]);
  }), 'after reopening, photos 2 and 3 uploaded by themselves');
  check((await outboxKeys()).length === 0, 'outbox empty again');
  await sleep(1200);
  check((await op.locator('#delivery-list .card').filter({ hasText: 'Outbox-A' }).locator('.lost-photo').count()) === 0,
    'no "photo didn\'t upload" tile left on the card');

  console.log('\n-- a late / repeated upload can never clobber another photo --');
  check(await op.evaluate(() => {
    const j = window.__mockdb.jobs.find(x => x.note === 'Outbox-A');
    const before = j.photoIds[1];
    const r = window.__mockapi.addPhotoToJob(j.id, 1, 'again', 'again');
    return r.duplicate === true && r.photoId === before && j.photoIds[1] === before;
  }), 'repeating an upload for a filled slot keeps the photo that is there');

  // ============================================================ 📸 LOST PHOTOS
  console.log('\n-- 📸 photos of ONE job go up one at a time (never two together) --');
  const lp_sentRecs = () => op.evaluate(() => new Promise(res => {
    const rq = indexedDB.open('kilangOutbox', 1);
    rq.onsuccess = () => { const g = rq.result.transaction('calls').objectStore('calls').getAll(); g.onsuccess = () => res(g.result.filter(r => r.sentAt).map(r => ({ jobId: r.jobId, ix: r.args[1], healed: r.healed || 0 }))); };
    rq.onerror = () => res([]);
  }));
  await op.evaluate(() => { window.__mockfail = {}; window.__mocklat = { getAllData: 50, addPhotoToJob: 700 }; window.__mockcalls.length = 0; window.__HEAL_GAP = 0; });
  await postDelivery('Serial-4', [IMG, IMG2, IMG3, IMG]);
  await sleep(700);
  await postDelivery('Serial-other', [IMG, IMG2]);
  await sleep(4200);
  const lp_calls = await op.evaluate(() => window.__mockcalls.filter(c => c.name === 'addPhotoToJob').map(c => c.at));
  check(lp_calls.length === 4, 'all 4 extra photos were sent (3 + 1)');
  check(await op.evaluate(() => {
    const a = window.__mockdb.jobs.find(x => x.note === 'Serial-4'), b = window.__mockdb.jobs.find(x => x.note === 'Serial-other');
    return !!(a && b && a.photoIds.filter(Boolean).length === 4 && b.photoIds.filter(Boolean).length === 2);
  }), 'every photo landed on its job (4 + 2)');
  // 3 uploads of 0.7s each for one job: side by side they would all start
  // within ~0.7s; one at a time they span at least 1.4s
  check(lp_calls.length >= 3 && Math.max.apply(null, lp_calls) - Math.min.apply(null, lp_calls) >= 1300,
    'the same job\'s photos were spaced out, not fired together (' + (Math.max.apply(null, lp_calls) - Math.min.apply(null, lp_calls)) + 'ms from first to last)');
  check((await outboxKeys()).length === 0 && (await lp_sentRecs()).length >= 4, 'nothing still owed; the confirmed photos are kept on the device (marked sent)');

  console.log('\n-- 🩹 a photo the server confirmed but LOST comes back by itself --');
  await op.evaluate(() => { window.__mocklat = { getAllData: 50 }; });
  const lp_s4 = await op.evaluate(() => window.__mockdb.jobs.find(x => x.note === 'Serial-4').id);
  // the old bug's result: the middle photo's place is empty on the server
  await op.evaluate(id => { const j = window.__mockdb.jobs.find(x => x.id === id); j.photoIds[1] = ''; j.thumbIds[1] = ''; window.__mockcalls.length = 0; refresh(); }, lp_s4);
  await sleep(2500);
  check(await op.evaluate(id => { const j = window.__mockdb.jobs.find(x => x.id === id); return !!j.photoIds[1] && j.photoIds.filter(Boolean).length === 4; }, lp_s4),
    'after a refresh the missing middle photo was sent again by itself');
  check(await op.evaluate(() => window.__mockcalls.filter(c => c.name === 'addPhotoToJob').length) === 1, 'exactly ONE re-send — the photos that were fine were left alone');
  await op.click('#nav-delivery'); await sleep(900);
  check((await op.locator('#delivery-list .card').filter({ hasText: 'Serial-4' }).locator('.lost-photo').count()) === 0, 'the card shows no "photo didn\'t upload" tile');
  // the other shape of the same loss: the list simply ends one photo early
  await op.evaluate(id => { const j = window.__mockdb.jobs.find(x => x.id === id); j.photoIds.length = 3; j.thumbIds.length = 3; window.__mockcalls.length = 0; refresh(); }, lp_s4);
  await sleep(2500);
  check(await op.evaluate(id => window.__mockdb.jobs.find(x => x.id === id).photoIds.filter(Boolean).length === 4, lp_s4), 'a photo cut off the END of the list is put back too');
  // nothing missing → nothing is re-sent, however often the page refreshes
  await op.evaluate(() => { window.__mockcalls.length = 0; refresh(); }); await sleep(900);
  await op.evaluate(() => refresh()); await sleep(900);
  check(await op.evaluate(() => window.__mockcalls.filter(c => c.name === 'addPhotoToJob').length) === 0, 'with nothing missing, refreshing re-sends nothing');
  // survives closing the browser: lost while the app was closed, healed on reopen
  const lp_keep2 = await op.evaluate(id => { const j = window.__mockdb.jobs.find(x => x.id === id); j.photoIds[2] = ''; j.thumbIds[2] = ''; return JSON.stringify(window.__mockdb.jobs); }, lp_s4);
  await op.reload();
  await op.evaluate(s => { JSON.parse(s).forEach(j => window.__mockdb.jobs.push(j)); window.__HEAL_GAP = 0; }, lp_keep2);
  await sleep(4200);
  check(await op.evaluate(id => { const j = window.__mockdb.jobs.find(x => x.id === id); return !!(j && j.photoIds[2] && j.photoIds.filter(Boolean).length === 4); }, lp_s4),
    'page reloaded (F5 / browser closed): the missing photo is still re-sent from the device\'s own copy');
  // ✏️ an Edit from this device is the truth: its job is never "healed" afterwards
  await op.evaluate(() => { setRole('admin', '1234'); }); await sleep(300);
  await op.click('#nav-delivery'); await sleep(500);
  await op.evaluate(id => openUpload(id), lp_s4); await sleep(400);
  await op.evaluate(() => removePhotoG('main', 3)); await sleep(200);
  await op.click('#btn-submit'); await sleep(1200);
  check(await op.evaluate(id => window.__mockdb.jobs.find(x => x.id === id).photoIds.length === 3, lp_s4), 'admin removes the last photo in Edit → 3 photos');
  await op.evaluate(() => { window.__mockcalls.length = 0; refresh(); }); await sleep(1500);
  check(await op.evaluate(id => window.__mockdb.jobs.find(x => x.id === id).photoIds.length === 3, lp_s4) &&
    await op.evaluate(() => window.__mockcalls.filter(c => c.name === 'addPhotoToJob').length) === 0 &&
    (await lp_sentRecs()).filter(r => r.jobId === lp_s4).length === 0, 'the removed photo is NOT put back (the device forgot its copies of that job)');

  console.log('\n-- 📤 Upload log (☰ menu) --');
  await op.evaluate(() => openMenu()); await sleep(250);
  check((await op.locator('#uplog-btn').count()) === 1, '☰ menu has 📤 Upload log');
  await op.click('#uplog-btn'); await sleep(300);
  check(await op.locator('#uplog-overlay').isVisible() && !await op.locator('#menu-overlay').isVisible(), 'it opens the log');
  const lp_logTxt = await op.locator('#uplog-body').textContent();
  check(lp_logTxt.indexOf('✅ sent: photo #2') >= 0 && lp_logTxt.indexOf('new job (photo #1)') >= 0, 'lists what was sent (job + each photo)');
  check(lp_logTxt.indexOf('MISSING after refresh — sending again') >= 0 && (await op.locator('#uplog-body .row.heal').count()) >= 3, 'the re-sent photos are flagged in it');
  check(lp_logTxt.indexOf('will retry') >= 0, 'failed tries from earlier (no signal) are in it too');
  check((await op.locator('#uplog-sum').textContent()).indexOf('Nothing waiting') >= 0, 'top line: nothing waiting on this device');
  await op.mouse.click(5, 5); await sleep(250);
  check(!await op.locator('#uplog-overlay').isVisible(), 'tapping outside closes it');
  await octx.close();
  await browser.close();

  console.log('\n================================');
  console.log(pass + ' passed, ' + fail + ' failed');
  if (failures.length) { console.log('\nFailures:'); failures.forEach(f => console.log('  - ' + f)); }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL: ' + e.message); process.exit(2); });
