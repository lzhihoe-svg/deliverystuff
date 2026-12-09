/**
 * Server-side tests for Code.gs
 * Runs the real Code.gs inside Node with mocked Google Apps Script services
 * (SpreadsheetApp, DriveApp, LockService, PropertiesService, Utilities).
 *
 * Run: node test/server.test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ---------------------------------------------------------------- GAS mocks
function makeEnv() {
  const props = {};
  const files = {};              // id -> { trashed }
  let fileCounter = 0;
  let uuidCounter = 0;
  let lockCount = 0, unlockCount = 0;
  // Sheet writes are batched in real Apps Script: `dirty` = written but not
  // yet saved. Releasing the lock while dirty lets the next request read
  // stale data — count every time that happens.
  let dirty = false, flushCount = 0, dirtyReleases = 0, onRelease = null;

  // sheet factory — the spreadsheet holds NAMED sheets (Jobs + Inventory)
  function makeSheet() {
    const data = []; // array of row arrays; index 0 = sheet row 1
    function ensureCell(r, c) {
      while (data.length < r) data.push([]);
      const row = data[r - 1];
      while (row.length < c) row.push('');
    }
    return {
      _data: data,
      setName() {}, setFrozenRows() {},
      getMaxColumns() { return data.reduce((m, r) => Math.max(m, r.length), 26); },
      insertColumnsAfter() {},
      appendRow(row) { dirty = true; data.push(row.slice()); },
      getLastRow() { return data.length; },
      deleteRow(r) { dirty = true; data.splice(r - 1, 1); },
      getRange(r, c, nr, nc) {
        if (nr === undefined) { nr = 1; nc = 1; }
        return {
          getValues() {
            const out = [];
            for (let i = 0; i < nr; i++) {
              const row = data[r - 1 + i] || [];
              const line = [];
              for (let j = 0; j < nc; j++) line.push(row[c - 1 + j] !== undefined ? row[c - 1 + j] : '');
              out.push(line);
            }
            return out;
          },
          getValue() { return this.getValues()[0][0]; },
          setValue(v) { dirty = true; ensureCell(r, c); data[r - 1][c - 1] = v; },
          setValues(vals) {
            dirty = true;
            for (let i = 0; i < vals.length; i++)
              for (let j = 0; j < vals[i].length; j++) {
                ensureCell(r + i, c + j);
                data[r - 1 + i][c - 1 + j] = vals[i][j];
              }
          }
        };
      }
    };
  }

  const sheet = makeSheet();
  const sheetData = sheet._data;
  const namedSheets = { Jobs: sheet };
  const ss = {
    getSheets: () => [sheet],
    getSheetByName: n => namedSheets[n] || null,
    insertSheet: n => { namedSheets[n] = makeSheet(); return namedSheets[n]; },
    getId: () => 'ss1'
  };

  // Drive folders: root + month subfolders (savePhoto_ files by month)
  const folderReg = {};
  function makeFolder(name) {
    if (folderReg[name]) return folderReg[name];
    const sub = {};
    const f = {
      getId: () => name,
      createFile(blob) {
        const id = 'file' + (++fileCounter);
        files[id] = { trashed: false, blob, folder: name };
        return { getId: () => id, setSharing() {} };
      },
      getFoldersByName(n) {
        let left = sub[n] ? 1 : 0;
        return { hasNext: () => left > 0, next: () => { left = 0; return sub[n]; } };
      },
      createFolder(n) { sub[n] = makeFolder(name + '/' + n); return sub[n]; },
      moveTo(dest) { f.movedTo = dest.getId(); }
    };
    folderReg[name] = f;
    return f;
  }

  const ctx = {
    console,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = v; },
        deleteProperty: k => { delete props[k]; }
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock() { lockCount++; },
        releaseLock() { unlockCount++; if (dirty) dirtyReleases++; if (onRelease) onRelease(dirty); }
      })
    },
    SpreadsheetApp: { create: () => ss, openById: () => ss, flush: () => { dirty = false; flushCount++; } },
    DriveApp: {
      createFolder: name => makeFolder(name || 'folder1'),
      getFolderById: id => folderReg[id] || makeFolder(id),
      getFileById(id) {
        if (!files[id]) throw new Error('no such file: ' + id);
        return {
          setTrashed(v) { files[id].trashed = v; },
          getBlob() {
            const b = files[id].blob;
            return { getContentType: () => b.type, getBytes: () => b.bytes };
          }
        };
      },
      Access: { ANYONE_WITH_LINK: 1 },
      Permission: { VIEW: 1 }
    },
    Utilities: {
      getUuid: () => 'uuid-' + (++uuidCounter),
      base64Decode: s => Buffer.from(s, 'base64'),
      base64Encode: bytes => Buffer.from(bytes).toString('base64'),
      newBlob: (bytes, type, name) => ({ bytes, type, name })
    },
    HtmlService: {
      createHtmlOutputFromFile() {
        const o = { setTitle: () => o, addMetaTag: () => o, setXFrameOptionsMode: () => o };
        return o;
      },
      XFrameOptionsMode: { ALLOWALL: 1 }
    }
  };

  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
  vm.runInContext(code, ctx);
  return { ctx, files, sheetData, folders: folderReg, locks: () => ({ lockCount, unlockCount, flushCount, dirtyReleases }),
    onRelease: fn => { onRelease = fn; } };
}

// ---------------------------------------------------------------- tiny test runner
let pass = 0, fail = 0;
function check(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; console.log('  ❌ ' + msg); }
}
function throws(fn, msg) {
  try { fn(); check(false, msg + ' (did NOT throw)'); }
  catch (e) { check(true, msg + ' → "' + e.message + '"'); }
}
const B64 = Buffer.from('fake-jpeg-bytes').toString('base64');
const PIN = '1234';

// ================================================================ tests
console.log('\n== doGet / setup ==');
{
  const { ctx } = makeEnv();
  const out = ctx.doGet();
  check(!!out, 'doGet returns HTML output and auto-creates sheet + folder');
}

console.log('\n== addJob / getJobs ==');
{
  const { ctx, sheetData } = makeEnv();
  const j1 = ctx.addJob({ tab: 'want', category: '', note: 'Job A', photos: [B64] });
  check(j1.id && j1.status === 'pending' && j1.photoIds.length === 1, 'addJob(want) returns pending job with 1 photo');
  check(typeof j1.createdAt === 'number', 'createdAt is a timestamp');

  const j2 = ctx.addJob({ tab: 'delivery', category: 'lalamove', note: 'Send by 5pm', photos: [B64] });
  check(j2.category === 'lalamove', 'addJob(delivery) keeps category');

  const j3 = ctx.addJob({ tab: 'postage', category: '', note: '', photos: [B64, B64] });
  check(j3.photoIds.length === 2, 'addJob(postage) stores 2 photos');

  check(sheetData.length === 4, 'sheet has header + 3 rows');

  const want = ctx.getJobs('want');
  check(want.length === 1 && want[0].note === 'Job A', 'getJobs(want) returns only want jobs');

  ctx.addJob({ tab: 'want', category: '', note: 'Job B', photos: [B64] });
  const want2 = ctx.getJobs('want');
  check(want2[0].note === 'Job B' && want2[1].note === 'Job A', 'getJobs is newest-first');

  throws(() => ctx.addJob({ tab: 'want', category: '', note: 'x', photos: [] }), 'addJob with no photo throws');

  const counts = ctx.getCounts();
  check(counts.want === 2 && counts.delivery === 1 && counts.postage === 1, 'getCounts counts pending per tab');
}

console.log('\n== updateStatus ==');
{
  const { ctx, files } = makeEnv();
  const w = ctx.addJob({ tab: 'want', note: '', category: '', photos: [B64] });
  const d = ctx.addJob({ tab: 'delivery', note: '', category: 'bus', photos: [B64] });

  const r1 = ctx.updateStatus(w.id, 'got', null, null, null);
  check(r1.status === 'got' && typeof r1.doneAt === 'number', "updateStatus 'got' works without photo");
  check(ctx.getJobs('want')[0].status === 'got', 'status persisted in sheet');

  ctx.updateStatus(w.id, 'notseen', null, null, null);
  check(ctx.getJobs('want')[0].status === 'notseen', "can flip to 'notseen'");

  throws(() => ctx.updateStatus(d.id, 'done', null, null, null), "'done' without proof photo throws");

  const r2 = ctx.updateStatus(d.id, 'done', B64, B64, null);
  check(r2.proofPhotoId && files[r2.proofPhotoId] && !files[r2.proofPhotoId].trashed, "'done' with photo saves proof to Drive");
  check(ctx.getJobs('delivery')[0].proofPhotoId === r2.proofPhotoId, 'proof id persisted in sheet');

  ctx.updateStatus(d.id, 'archived', null, null, PIN);
  check(ctx.getJobs('delivery').length === 0, 'archived jobs are hidden from getJobs');
  check(ctx.getCounts().delivery === 0, 'archived jobs are not counted');

  throws(() => ctx.updateStatus('no-such-id', 'got', null, null, null), 'unknown id throws');
  throws(() => ctx.updateStatus(w.id, 'hacked', null, null, null), 'invalid status value throws');

  // proof photo uploaded for a job that vanished must be cleaned up
  const before = Object.keys(files).length;
  throws(() => ctx.updateStatus('ghost', 'done', B64, null, null), "'done' on missing job throws");
  const orphan = Object.keys(files)[before];
  check(files[orphan].trashed === true, 'orphaned proof photo is trashed');
}

console.log('\n== editJob (multi-photo spec) ==');
{
  const { ctx, files } = makeEnv();
  const j = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'old note', photos: [B64, B64] });
  const [pA, pB] = j.photoIds;

  // keep both photos, change text only
  const e1 = ctx.editJob(j.id, { note: 'new note', category: 'pickup', photos: [{ id: pA }, { id: pB }] }, PIN);
  check(e1.note === 'new note' && e1.category === 'pickup', 'edit note + category');
  check(e1.photoIds[0] === pA && e1.photoIds[1] === pB && !files[pA].trashed, 'kept photos untouched');

  // reorder photos
  const e2 = ctx.editJob(j.id, { note: 'new note', category: 'pickup', photos: [{ id: pB }, { id: pA }] }, PIN);
  check(e2.photoIds[0] === pB && e2.photoIds[1] === pA, 'photos can be reordered');
  check(!files[pA].trashed && !files[pB].trashed, 'reordering trashes nothing');

  // remove one, add two new
  const e3 = ctx.editJob(j.id, { note: 'n', category: 'bus', photos: [{ id: pA }, { b64: B64 }, { b64: B64 }] }, PIN);
  check(e3.photoIds.length === 3 && e3.photoIds[0] === pA, 'removed + added photos applied');
  check(files[pB].trashed === true, 'removed photo moved to trash');
  check(!files[e3.photoIds[1]].trashed && !files[e3.photoIds[2]].trashed, 'new photos alive');
  check(ctx.getJobs('delivery')[0].photoIds.length === 3, 'persisted in sheet');

  throws(() => ctx.editJob(j.id, { note: '', category: '', photos: [] }, PIN), 'edit with zero photos throws');
  throws(() => ctx.editJob(j.id, { note: '', category: '',
    photos: [{b64:B64},{b64:B64},{b64:B64},{b64:B64},{b64:B64},{b64:B64},{b64:B64}] }, PIN), 'edit with 7 photos throws');

  // editing a missing job must clean up freshly uploaded photos
  const before = Object.keys(files).length;
  throws(() => ctx.editJob('ghost', { note: '', category: '', photos: [{ b64: B64 }] }, PIN), 'edit on missing job throws');
  const ids = Object.keys(files);
  check(files[ids[before]].trashed === true, 'uploaded photo for failed edit is trashed');
}

console.log('\n== multi-photo addJob ==');
{
  const { ctx } = makeEnv();
  const j = ctx.addJob({ tab: 'want', category: '', note: '', photos: [B64, B64, B64, B64] });
  check(j.photoIds.length === 4, 'addJob stores 4 photos');
  check(ctx.getJobs('want')[0].photoIds.length === 4, 'all 4 persisted');
  throws(() => ctx.addJob({ tab: 'want', category: '', note: '', photos: [B64,B64,B64,B64,B64,B64,B64] }), '7 photos rejected (max 6)');
}

console.log('\n== resetAll (new day) ==');
{
  const { ctx } = makeEnv();
  ctx.addJob({ tab: 'want', category: '', note: 'a', photos: [B64] });
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'b', photos: [B64] });
  ctx.addJob({ tab: 'postage', category: '', note: 'c', photos: [B64, B64] });
  ctx.updateStatus(d.id, 'done', B64, B64, null);

  throws(() => ctx.resetAll(''), 'staff cannot reset');
  throws(() => ctx.resetAll('9999'), 'wrong PIN cannot reset');
  check(ctx.getJobs('want').length === 1, 'nothing cleared by failed attempts');

  const res = ctx.resetAll(PIN);
  check(res.ok === true && res.archived === 3, 'admin reset archives all 3 jobs');
  check(ctx.getJobs('want').length === 0 && ctx.getJobs('delivery').length === 0 && ctx.getJobs('postage').length === 0,
    'all tabs empty after reset');
  const c = ctx.getCounts();
  check(c.want === 0 && c.delivery === 0 && c.postage === 0, 'badges all zero');
  check(ctx.resetAll(PIN).archived === 0, 'second reset archives nothing (idempotent)');
}

console.log('\n== resetDone (clear finished work only — the big ✔ decides) ==');
{
  const { ctx } = makeEnv();
  const w1 = ctx.addJob({ tab: 'want', category: '', note: 'seen', photos: [B64] });
  const w2 = ctx.addJob({ tab: 'want', category: '', note: 'notseen', photos: [B64] });
  ctx.addJob({ tab: 'want', category: '', note: 'todo', photos: [B64] });
  const d1 = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'done delivered', photos: [B64] });
  const d2 = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'done NOT confirmed', photos: [B64] });
  ctx.addJob({ tab: 'delivery', category: 'bus', note: 'todo', photos: [B64] });
  const p1 = ctx.addJob({ tab: 'postage', category: '', note: 'done sent', photos: [B64, B64] });
  const p2 = ctx.addJob({ tab: 'postage', category: '', note: 'done READY not sent', photos: [B64, B64] });
  const f1 = ctx.addJob({ tab: 'defect', category: '', note: 'fixed defect', photos: [B64, B64] });
  ctx.updateStatus(w1.id, 'got', null, null, null);
  ctx.updateStatus(w2.id, 'notseen', null, null, null);
  ctx.updateStatus(d1.id, 'done', B64, B64, null);
  ctx.updateStatus(d2.id, 'done', B64, B64, null);
  ctx.updateStatus(p1.id, 'done', B64, B64, null);
  ctx.updateStatus(p2.id, 'done', B64, B64, null);
  ctx.updateStatus(f1.id, 'done', B64, B64, null);
  ctx.markDelivered(d1.id, 'bus', 'ZH');
  ctx.markSentJnt(p1.id);

  throws(() => ctx.resetDone(''), 'staff cannot clear done');
  throws(() => ctx.resetDone('9999'), 'wrong PIN cannot clear done');
  check(ctx.getJobs('want').length === 3, 'nothing cleared by failed attempts');

  const res = ctx.resetDone(PIN);
  check(res.ok === true && res.archived === 4, 'archives Got It + ✔ delivered + ✔ sent + fixed defect (4 total)');
  check(res.carried === 5, '5 jobs carried forward (incl. ready-not-sent + done-not-confirmed)');
  const want = ctx.getJobs('want');
  check(want.length === 2, 'Got It jobsheet archived, the rest stay');
  check(want.some(j => j.status === 'notseen') && want.some(j => j.status === 'pending'),
    'Not Seen and To Do jobsheets carried forward');
  const dLeft = ctx.getJobs('delivery');
  check(dLeft.length === 2, '✔ Delivered job archived; to-do AND done-not-confirmed stay');
  check(dLeft.some(j => j.id === d2.id && j.status === 'done'),
    'a done delivery NOT yet confirmed Delivered survives Clear Done');
  const pLeft = ctx.getJobs('postage');
  check(pLeft.length === 1 && pLeft[0].id === p2.id && pLeft[0].status === 'done',
    'a READY parcel not yet given to J&T survives Clear Done');
  check(!pLeft[0].sentAt, '…and is still counted as ready for the truck');
  check(ctx.getJobs('defect').length === 0, 'fixed defects are archived (no second stage)');
  check(ctx.resetDone(PIN).archived === 0, 'second clear archives nothing (idempotent)');

  // once the survivors get their big ✔, the NEXT clear takes them
  ctx.markDelivered(d2.id, 'pickup', 'Bob');
  ctx.markSentJnt(p2.id);
  const res2 = ctx.resetDone(PIN);
  check(res2.archived === 2, 'after their ✔, the next Clear Done archives them');
  check(ctx.getJobs('postage').length === 0, 'sent parcel gone from the board');
}

console.log('\n== undoReset (bring back what a reset archived) ==');
{
  const { ctx } = makeEnv();
  const w1 = ctx.addJob({ tab: 'want', category: '', note: 'got', photos: [B64] });
  const w2 = ctx.addJob({ tab: 'want', category: '', note: 'todo', photos: [B64] });
  const d1 = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'done', photos: [B64] });
  ctx.updateStatus(w1.id, 'got', null, null, null);
  ctx.updateStatus(d1.id, 'done', B64, B64, null);

  throws(() => ctx.undoReset(PIN), 'nothing to undo before any reset');

  // undo a FULL reset: every job returns with its old status
  ctx.resetAll(PIN);
  check(ctx.getJobs('want').length === 0, 'reset all cleared the tabs');
  throws(() => ctx.undoReset(''), 'staff cannot undo');
  const u1 = ctx.undoReset(PIN);
  check(u1.ok === true && u1.restored === 3, 'undo restores all 3 archived jobs');
  const wantBack = ctx.getJobs('want');
  check(wantBack.find(j => j.id === w1.id).status === 'got', "❤️ Got It came back as 'got', not pending");
  check(wantBack.find(j => j.id === w2.id).status === 'pending', 'To Do came back as pending');
  check(ctx.getJobs('delivery')[0].status === 'done', 'done job came back as done, proof intact');
  check(ctx.getJobs('delivery')[0].proofPhotoId, 'proof photo still attached after undo');
  throws(() => ctx.undoReset(PIN), 'second undo throws (one level of undo)');

  // undo a CLEAR DONE: only what IT archived comes back
  ctx.markDelivered(d1.id, 'bus', 'ZH'); // give it the big ✔ so Clear Done takes it
  ctx.resetDone(PIN);
  check(ctx.getJobs('want').length === 1 && ctx.getJobs('delivery').length === 0, 'clear done archived got + ✔ delivered');
  const u2 = ctx.undoReset(PIN);
  check(u2.restored === 2, 'undo restores the 2 jobs clear-done archived');
  check(ctx.getJobs('want').length === 2 && ctx.getJobs('delivery').length === 1, 'both back on the board');

  // a job archived by an OLDER reset must NOT come back with a newer undo
  ctx.resetAll(PIN);              // archives all 3 (snapshot A)
  const w3 = ctx.addJob({ tab: 'want', category: '', note: 'new day', photos: [B64] });
  ctx.resetAll(PIN);              // archives only the new job (snapshot B overwrites A)
  const u3 = ctx.undoReset(PIN);
  check(u3.restored === 1 && ctx.getJobs('want').length === 1 && ctx.getJobs('want')[0].id === w3.id,
    'undo only brings back the LAST reset, older archives stay archived');
}

console.log('\n== updateProof / deleteProof (staff can fix proof photos) ==');
{
  const { ctx, files } = makeEnv();
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: '', photos: [B64], thumbs: [B64] });
  const r = ctx.updateStatus(d.id, 'done', B64, B64, null);

  // retake — NO PIN needed, staff are allowed
  const r2 = ctx.updateProof(d.id, B64, B64);
  check(r2.proofPhotoId && r2.proofPhotoId !== r.proofPhotoId, 'updateProof stores a NEW proof photo');
  check(files[r.proofPhotoId].trashed && files[r.proofThumbId].trashed, 'old proof + its thumb trashed');
  const jj = ctx.getJobs('delivery')[0];
  check(jj.proofPhotoId === r2.proofPhotoId && jj.proofThumbId === r2.proofThumbId, 'new proof persisted in sheet');
  check(jj.status === 'done', 'job stays done after a retake');
  throws(() => ctx.updateProof(d.id, null, null), 'updateProof without a photo throws');
  throws(() => ctx.updateProof('ghost', B64, B64), 'updateProof on a missing job throws');

  // remove — job must go BACK to To Do
  const r3 = ctx.deleteProof(d.id);
  check(r3.status === 'pending', 'deleteProof returns pending');
  check(files[r2.proofPhotoId].trashed && files[r2.proofThumbId].trashed, 'removed proof files trashed');
  const back = ctx.getJobs('delivery')[0];
  check(back.status === 'pending' && !back.proofPhotoId && !back.proofThumbId, 'job is back in To Do with no proof');
  check(back.doneAt === '' || back.doneAt === 0, 'doneAt cleared');
  check(ctx.getCounts().delivery === 1, 'badge counts it as pending again');
  throws(() => ctx.deleteProof('ghost'), 'deleteProof on a missing job throws');
}

console.log('\n== deleteJob ==');
{
  const { ctx, files, sheetData } = makeEnv();
  const a = ctx.addJob({ tab: 'want', category: '', note: 'A', photos: [B64] });
  const b = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'B', photos: [B64] });
  ctx.updateStatus(b.id, 'done', B64, B64, null);
  const bProof = ctx.getJobs('delivery')[0].proofPhotoId;

  const res = ctx.deleteJob(b.id, PIN);
  check(res.ok === true, 'deleteJob returns ok');
  check(ctx.getJobs('delivery').length === 0, 'deleted job gone from getJobs');
  check(sheetData.length === 3, 'SOFT delete: the row stays in the sheet');
  check(!files[b.photoIds[0]].trashed && !files[bProof].trashed,
    'photos and proof stay in Drive — nothing trashed');
  check(ctx.getJobs('want').length === 1 && ctx.getJobs('want')[0].id === a.id, 'other jobs untouched');
  check(ctx.getAllData().jobs.delivery.length === 0, 'gone from getAllData too');
  check(ctx.searchHistory('').results.every(r => r.id !== b.id), 'hidden from Evidence History');

  // the 🗑️ Deleted record + restore
  const dl = ctx.getDeletedJobs(PIN);
  check(dl.results.length === 1 && dl.results[0].id === b.id, 'getDeletedJobs lists it');
  check(dl.results[0].deletedAt > 0, 'with WHEN it was deleted');
  check(dl.results[0].status === 'deleted', 'status reads deleted');
  throws(() => ctx.getDeletedJobs(''), 'deleted record is ADMIN only');
  const rr = ctx.restoreJob(b.id, PIN);
  check(rr.status === 'done', 'restore returns the job to its OLD status (done)');
  check(ctx.getJobs('delivery').length === 1 && ctx.getJobs('delivery')[0].proofPhotoId === bProof,
    'restored job is back on its board with its proof intact');
  check(ctx.getDeletedJobs(PIN).results.length === 0, 'and out of the deleted record');
  throws(() => ctx.restoreJob(b.id, PIN), 'restoring a non-deleted job throws');
  throws(() => ctx.restoreJob(b.id, ''), 'restore is ADMIN only');

  // deleted jobs survive resets untouched
  ctx.deleteJob(b.id, PIN);
  ctx.resetAll(PIN);
  check(ctx.getDeletedJobs(PIN).results.length === 1, 'RESET does not touch the deleted record');
  check(ctx.getPerformance(PIN).days.every(d => d.posted + d.done + d.load >= 0), 'performance still computes');
  check(ctx.getPerformance(PIN).days.reduce((s, d) => s + d.posted + d.load + d.done, 0) === 0,
    'deleted jobs count NOWHERE in performance (want jobs never counted anyway)');

  throws(() => ctx.deleteJob('no-such-id', PIN), 'deleting unknown id throws');
}

console.log('\n== thumbnails + getInitData (speed) ==');
{
  const { ctx, files } = makeEnv();
  const j = ctx.addJob({ tab: 'want', category: '', note: '', photos: [B64, B64], thumbs: [B64, B64] });
  check(j.thumbIds.length === 2 && j.thumbIds[0] && files[j.thumbIds[0]], 'addJob stores a thumbnail per photo');
  check(ctx.getJobs('want')[0].thumbIds.length === 2, 'thumbIds persisted in sheet');

  const noThumbs = ctx.addJob({ tab: 'want', category: '', note: '', photos: [B64] });
  check(noThumbs.thumbIds[0] === '', 'jobs without thumbs still work (old clients)');

  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: '', photos: [B64], thumbs: [B64] });
  const r = ctx.updateStatus(d.id, 'done', B64, B64, null);
  check(r.proofThumbId && files[r.proofThumbId], 'proof photo gets a thumbnail too');
  check(ctx.getJobs('delivery')[0].proofThumbId === r.proofThumbId, 'proofThumbId persisted');

  // edit: replaced photo trashes its thumb as well
  const e = ctx.editJob(j.id, { note: '', category: '', photos: [{ b64: B64, thumb: B64 }] }, PIN);
  check(files[j.photoIds[0]].trashed && files[j.thumbIds[0]].trashed, 'removed photo AND its thumb trashed');
  check(e.thumbIds[0] && files[e.thumbIds[0]] && !files[e.thumbIds[0]].trashed, 'new thumb saved on edit');

  // SOFT delete keeps thumbs + proof thumb in Drive
  ctx.deleteJob(d.id, PIN);
  check(!files[d.thumbIds[0]].trashed && !files[r.proofThumbId].trashed, 'soft delete keeps thumbs and proof thumb');

  const init = ctx.getInitData('want');
  check(Array.isArray(init.jobs) && init.jobs.length === 2, 'getInitData returns jobs');
  check(init.counts.want === 2, 'getInitData returns counts in the same round trip');
}

console.log('\n== addPhotoToJob (parallel uploads) ==');
{
  const { ctx, files } = makeEnv();
  const j = ctx.addJob({ tab: 'delivery', category: 'bus', note: '', photos: [B64], thumbs: [B64] });
  const r1 = ctx.addPhotoToJob(j.id, 1, B64, B64);
  const r2 = ctx.addPhotoToJob(j.id, 2, B64, B64);
  check(r1.photoId && r2.photoId, 'photos 2 and 3 attach to the job');
  const got = ctx.getJobs('delivery')[0];
  check(got.photoIds.length === 3 && got.photoIds[1] === r1.photoId && got.photoIds[2] === r2.photoId,
    'photos land at their positions (order preserved)');
  check(got.thumbIds[1] === r1.thumbId && got.thumbIds[2] === r2.thumbId, 'thumbs land alongside');

  // out-of-order arrival still lands correctly
  const k = ctx.addJob({ tab: 'want', category: '', note: '', photos: [B64], thumbs: [B64] });
  const r3 = ctx.addPhotoToJob(k.id, 3, B64, B64); // photo 4 arrives before photo 2
  const r4 = ctx.addPhotoToJob(k.id, 1, B64, B64);
  const got2 = ctx.getJobs('want')[0];
  check(got2.photoIds[3] === r3.photoId && got2.photoIds[1] === r4.photoId, 'out-of-order arrivals slot correctly');

  throws(() => ctx.addPhotoToJob('ghost', 1, B64, B64), 'unknown job throws');
  const before = Object.keys(files).length;
  try { ctx.addPhotoToJob('ghost', 1, B64, B64); } catch (e) {}
  const ids = Object.keys(files);
  check(files[ids[before]].trashed && files[ids[before + 1]].trashed, 'orphaned photo+thumb trashed on failure');
  throws(() => ctx.addPhotoToJob(j.id, 9, B64, B64), 'index over the 6-photo cap throws');
  throws(() => ctx.addPhotoToJob(j.id, 1, null, null), 'missing photo throws');
}

console.log('\n== dueAt (ready-by deadline) ==');
{
  const { ctx } = makeEnv();
  const due = Date.now() + 3600000;
  const j = ctx.addJob({ tab: 'delivery', category: 'bus', note: '', photos: [B64], thumbs: [B64], dueAt: due });
  check(j.dueAt === due, 'addJob stores dueAt');
  check(ctx.getJobs('delivery')[0].dueAt === due, 'dueAt persisted in sheet');
  const noDue = ctx.addJob({ tab: 'delivery', category: 'bus', note: '', photos: [B64] });
  check(noDue.dueAt === '', 'jobs without deadline store empty');
  const due2 = Date.now() + 7200000;
  const e = ctx.editJob(j.id, { note: '', category: 'bus', dueAt: due2, photos: [{ id: j.photoIds[0], thumbId: j.thumbIds[0] }] }, PIN);
  check(e.dueAt === due2, 'editJob can change the deadline');
  check(ctx.getJobs('delivery').find(x => x.id === j.id).dueAt === due2, 'changed deadline persisted');
  const e2 = ctx.editJob(j.id, { note: '', category: 'bus', dueAt: '', photos: [{ id: j.photoIds[0], thumbId: j.thumbIds[0] }] }, PIN);
  check(e2.dueAt === '', 'deadline can be cleared');
  const init = ctx.getInitData('delivery');
  check(init.jobs.length === 2, 'getInitData still fine with dueAt column');
}

console.log('\n== askAgain (re-check with staff) ==');
{
  const { ctx } = makeEnv();
  const j = ctx.addJob({ tab: 'want', category: '', note: 'Jobsheet A', photos: [B64], thumbs: [B64] });
  ctx.updateStatus(j.id, 'got', null, null, null);
  check(ctx.getJobs('want')[0].status === 'got', 'job swiped as got');
  throws(() => ctx.askAgain(j.id, ''), 'staff cannot ask again');
  throws(() => ctx.askAgain(j.id, '9999'), 'wrong PIN cannot ask again');
  const r = ctx.askAgain(j.id, PIN);
  check(r.status === 'pending' && typeof r.pinnedAt === 'number', 'askAgain returns pending + pinned');
  const back = ctx.getJobs('want')[0];
  check(back.status === 'pending', 'job is back in the swipe deck');
  check(back.doneAt === '', 'old answer time cleared');
  check(back.pinnedAt === r.pinnedAt, 'pinned to the front of the deck');
  check(ctx.getCounts().want === 1, 'badge counts it as pending again');
  const j2 = ctx.addJob({ tab: 'want', category: '', note: 'B', photos: [B64] });
  ctx.updateStatus(j2.id, 'notseen', null, null, null);
  const r2 = ctx.askAgain(j2.id, PIN);
  check(r2.status === 'pending', 'works from notseen too');
  throws(() => ctx.askAgain('ghost', PIN), 'unknown id throws');
}

console.log('\n== evidence filing: month / customer / one folder per job ==');
{
  const { ctx, files } = makeEnv();
  const now = new Date();
  const ym = now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2);
  const day = ym + '-' + ('0' + now.getDate()).slice(-2);

  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: '2 jersey', customer: 'Nurul Syifa', photos: [B64], thumbs: [B64] });
  check(d.customer === 'Nurul Syifa', 'addJob stores the customer');
  const jf = files[d.photoIds[0]];
  check(jf.folder.indexOf('Kilang App Photos/Delivery/' + ym + '/Nurul Syifa/DELIVERY bus') === 0,
    'photo filed under Kilang App Photos / Delivery / month / CUSTOMER / job folder');
  check(jf.folder.indexOf(day) > 0, 'job folder name contains the date');
  check(jf.folder.indexOf('2 jersey') > 0, 'job folder name contains the note');
  check(jf.blob.name.indexOf('Photo 1 — Nurul Syifa') === 0, 'file named by its role + customer');

  // proof lands in the SAME job folder — jobsheet + proof together
  const r = ctx.updateStatus(d.id, 'done', B64, B64, null);
  const pf = files[r.proofPhotoId];
  check(pf.folder === jf.folder, 'PROOF stored in the SAME job folder as the photos');
  check(pf.blob.name.indexOf('PROOF — Nurul Syifa') === 0, "proof file named 'PROOF — customer'");

  // retake keeps the filing
  const r2 = ctx.updateProof(d.id, B64, B64);
  check(files[r2.proofPhotoId].folder === jf.folder && files[r2.proofPhotoId].blob.name.indexOf('PROOF') === 0,
    'retaken proof lands in the same job folder');

  // blank customer → Unassigned folder
  const u = ctx.addJob({ tab: 'delivery', category: 'pickup', note: 'no name', photos: [B64] });
  check(u.customer === 'Unassigned', 'blank customer becomes Unassigned');
  check(files[u.photoIds[0]].folder.indexOf('/Unassigned/') > 0, 'filed under the Unassigned folder');

  // postage: files named Jobsheet / Waybill by their group
  const p = ctx.addJob({ tab: 'postage', category: '', note: '', customer: 'Humaira', photos: [B64, B64, B64], thumbs: [B64, B64, B64], jsCount: 2 });
  check(files[p.photoIds[0]].blob.name.indexOf('Jobsheet 1') === 0 &&
        files[p.photoIds[1]].blob.name.indexOf('Jobsheet 2') === 0 &&
        files[p.photoIds[2]].blob.name.indexOf('Waybill 1') === 0,
    'postage files named Jobsheet 1/2 and Waybill 1');
  check(files[p.photoIds[0]].folder.indexOf('Kilang App Photos/Postage/' + ym + '/Humaira/') === 0,
    'postage filed under its own Postage subfolder');

  // background-uploaded photos (photo 2+) land in the same job folder
  const bg = ctx.addJob({ tab: 'postage', category: '', note: '', customer: 'Humaira', photos: [B64], thumbs: [B64], jsCount: 1 });
  const add = ctx.addPhotoToJob(bg.id, 1, B64, B64);
  check(files[add.photoId].folder === files[bg.photoIds[0]].folder, 'parallel-uploaded photo joins the same folder');
  check(files[add.photoId].blob.name.indexOf('Waybill 1') === 0, 'and is named by its group');

  // unsafe characters cleaned from folder/file names
  const w = ctx.addJob({ tab: 'want', category: '', note: 'x', customer: 'A/B:C*D?"E<F>G|H\nI', photos: [B64] });
  check(files[w.photoIds[0]].folder.indexOf('A/B') < 0, 'unsafe characters cleaned from the customer folder');

  // edit can change the customer; search finds by customer
  ctx.editJob(d.id, { note: '2 jersey', category: 'bus', customer: 'Nurul Syifa Binti Ali', photos: [{ id: d.photoIds[0], thumbId: d.thumbIds[0] }] }, PIN);
  check(ctx.getJobs('delivery').find(j => j.id === d.id).customer === 'Nurul Syifa Binti Ali', 'edit updates the customer');
  const s = ctx.searchHistory('binti ali', PIN);
  check(s.total === 1 && s.results[0].id === d.id, 'history finds the job by CUSTOMER name');
}

console.log('\n== searchHistory (evidence = jobs WITH a proof photo) ==');
{
  const { ctx } = makeEnv();
  const a = ctx.addJob({ tab: 'delivery', category: 'lalamove', note: 'Nurul Syifa 2 jersey', photos: [B64], thumbs: [B64] });
  const b = ctx.addJob({ tab: 'postage', category: '', note: 'Humaira SMK Bandar', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1 });
  ctx.addJob({ tab: 'want', category: '', note: 'Baju batik 50pcs', photos: [B64] });
  ctx.updateStatus(a.id, 'done', B64, B64, null);

  const rs = ctx.searchHistory('nurul', '');
  check(rs.total === 1 && rs.results[0].id === a.id, 'STAFF (no PIN) can view the evidence history too');

  const r1 = ctx.searchHistory('nurul', PIN);
  check(r1.total === 1 && r1.results[0].id === a.id, 'finds the job by customer name (case-insensitive)');
  check(r1.results[0].proofPhotoId, 'result includes the proof photo');

  // EVIDENCE RULE: no proof photo = not evidence = not listed
  check(ctx.searchHistory('humaira', PIN).total === 0, 'a job WITHOUT a proof photo is NOT evidence');
  ctx.updateStatus(b.id, 'done', B64, B64, null);
  const r2 = ctx.searchHistory('POSTAGE', PIN);
  check(r2.total === 1 && r2.results[0].id === b.id, 'it becomes evidence once the proof is taken (found by tab)');

  const today = new Date();
  const dayStr = today.getFullYear() + '-' + ('0' + (today.getMonth() + 1)).slice(-2) + '-' + ('0' + today.getDate()).slice(-2);
  const r3 = ctx.searchHistory(dayStr, PIN);
  check(r3.total === 2, "date search lists today's evidence only (the proofless want job excluded)");

  const r4 = ctx.searchHistory('', PIN);
  check(r4.total === 2 && r4.results[0].id === b.id, 'empty query lists recent evidence, newest first');

  // page + sub-type filters, and Drive folder links
  const r7 = ctx.searchHistory('', PIN, 'delivery');
  check(r7.total === 1 && r7.results[0].id === a.id, 'tab filter: Delivery only');
  check(ctx.searchHistory('', PIN, 'delivery', 'lalamove').total === 1, 'sub-type filter: Lalamove finds it');
  check(ctx.searchHistory('', PIN, 'delivery', 'bus').total === 0, 'sub-type filter: Bus excludes it');
  check(ctx.searchHistory('humaira', PIN, 'postage').total === 1, 'text search combines with the tab filter');
  check(!!r7.results[0].folderId, "each result carries its job's Drive folder id");
  check(typeof r7.driveFolderId === 'string' && r7.driveFolderId.length > 0,
    "response includes the master 'Kilang App Photos' folder id");

  // THE KEY: evidence survives a full reset
  ctx.resetAll(PIN);
  const r5 = ctx.searchHistory('nurul', PIN);
  check(r5.total === 1 && r5.results[0].status === 'archived' && r5.results[0].proofPhotoId,
    'after RESET the job is still findable WITH its proof (archived, not deleted)');
  check(ctx.searchHistory('no-such-customer', PIN).total === 0, 'no match returns empty');

  // cap at 100
  for (let i = 0; i < 105; i++) {
    const x = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'bulk' + i, photos: [B64] });
    ctx.updateStatus(x.id, 'done', B64, B64, null);
  }
  const r6 = ctx.searchHistory('bulk', PIN);
  check(r6.total === 105 && r6.results.length === 100, 'results capped at 100 (total still reported)');
}

console.log('\n== defect tab (jobsheet + defect photos + PROOF to finish) ==');
{
  const { ctx, files } = makeEnv();
  const d = ctx.addJob({ tab: 'defect', category: '', note: 'Torn sleeve', customer: 'Nurul', photos: [B64, B64, B64], thumbs: [B64, B64, B64], jsCount: 1 });
  check(d.status === 'pending', 'defect entry starts as To Do — needs a PROOF photo to finish');
  check(files[d.photoIds[0]].blob.name.indexOf('Jobsheet 1') === 0, 'first group still named Jobsheet');
  check(files[d.photoIds[1]].blob.name.indexOf('Defect 1') === 0 &&
        files[d.photoIds[2]].blob.name.indexOf('Defect 2') === 0, "second-group photos named 'Defect N' (not Waybill)");
  check(files[d.photoIds[0]].folder.indexOf('Kilang App Photos/Defect/') === 0 &&
        files[d.photoIds[0]].folder.indexOf('/Nurul/DEFECT') > 0,
    'filed under Kilang App Photos / Defect / month / customer');
  const all = ctx.getAllData();
  check(all.jobs.defect.length === 1 && all.counts.defect === 1, 'getAllData returns the defect tab (1 pending, badge counts it)');
  check(ctx.searchHistory('defect', PIN).total === 0, 'an open defect (no proof yet) is not evidence yet');
  throws(() => ctx.updateStatus(d.id, 'done', null, null, null), 'defect cannot be done WITHOUT a proof photo');
  const r = ctx.updateStatus(d.id, 'done', B64, B64, null);
  check(ctx.searchHistory('defect', PIN).total === 1, 'fixed defect (with proof) shows in evidence by tab name');
  check(files[r.proofPhotoId].folder === files[d.photoIds[0]].folder, 'PROOF lands in the same defect job folder');
  check(ctx.getJobs('defect')[0].status === 'done' && ctx.getAllData().counts.defect === 0, 'proof photo completes the defect');
  ctx.resetDone(PIN);
  check(ctx.getJobs('defect').length === 0, 'CLEAR DONE archives finished defects');
  check(ctx.searchHistory('torn', PIN).total === 1 && ctx.searchHistory('torn', PIN).results[0].proofPhotoId,
    'still findable in history after clearing, WITH its proof');
}

console.log('\n== addJob idempotency (safe retry via clientId) ==');
{
  const { ctx, files } = makeEnv();
  const a1 = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'idem', clientId: 'ckey1', photos: [B64], thumbs: [B64] });
  check(a1.id === 'ckey1', 'client-supplied id becomes the job id');
  const a2 = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'idem', clientId: 'ckey1', photos: [B64], thumbs: [B64] });
  check(a2.id === 'ckey1', 'retry returns the SAME job');
  check(ctx.getJobs('delivery').length === 1, 'retrying addJob does NOT create a duplicate job');
  check(JSON.stringify(a2.photoIds) === JSON.stringify(a1.photoIds), 'retry returns the original photos');
  const dupTrashed = Object.keys(files).filter(k => files[k].trashed).length;
  check(dupTrashed >= 2, "the retry's duplicate photo files are trashed (" + dupTrashed + ")");
  const b = ctx.addJob({ tab: 'want', category: '', note: 'no key', photos: [B64] });
  check(b.id !== 'ckey1' && ctx.getJobs('want').length === 1, 'jobs without clientId still work');
}

console.log('\n== undoSwipe (staff fix a wrong swipe, no PIN) ==');
{
  const { ctx } = makeEnv();
  const j = ctx.addJob({ tab: 'want', category: '', note: 'Oops', photos: [B64], thumbs: [B64] });
  throws(() => ctx.undoSwipe(j.id), 'cannot undo a jobsheet that was never swiped');
  ctx.updateStatus(j.id, 'got', null, null, null);
  const r = ctx.undoSwipe(j.id); // NO pin — staff allowed
  check(r.status === 'pending' && typeof r.pinnedAt === 'number', 'undo returns pending + pinned');
  const back = ctx.getJobs('want')[0];
  check(back.status === 'pending' && back.doneAt === '', 'jobsheet back in the deck, answer time cleared');
  check(back.pinnedAt === r.pinnedAt, 'pinned to the FRONT of the deck');
  check(ctx.getCounts().want === 1, 'badge counts it as pending again');
  ctx.updateStatus(j.id, 'notseen', null, null, null);
  check(ctx.undoSwipe(j.id).status === 'pending', 'undo works from notseen too');
  throws(() => ctx.undoSwipe(j.id), 'second undo throws (already pending)');
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: '', photos: [B64] });
  ctx.updateStatus(d.id, 'done', B64, B64, null);
  throws(() => ctx.undoSwipe(d.id), 'cannot undo a DONE delivery job (use Remove Proof)');
  throws(() => ctx.undoSwipe('ghost'), 'unknown id throws');
}

console.log('\n== check-first pipeline (prepare → ❤️ → auto-push) ==');
{
  const { ctx, files } = makeEnv();
  const c = ctx.addJob({ tab: 'want', category: '', note: 'SN 30 jersey', customer: 'SN',
    photos: [B64, B64], thumbs: [B64, B64], nextTab: 'delivery', nextCategory: 'bus', nextDueAt: 123456789 });
  check(c.nextTab === 'delivery' && c.nextCategory === 'bus', 'prepared check stores the next step');
  check(ctx.getAllData().counts.delivery === 0, 'prepared job does NOT count in Delivery before the check');

  ctx.updateStatus(c.id, 'notseen', null, null, null);
  check(ctx.getJobs('delivery').length === 0, '❌ Not Seen pushes nothing');

  const r = ctx.updateStatus(c.id, 'got', null, null, null);
  check(!!(r.pushed && r.pushed.tab === 'delivery' && r.pushed.category === 'bus'), '❤️ auto-creates the Delivery job');
  const d = ctx.getJobs('delivery')[0];
  check(!!d && d.id === r.pushed.id && d.status === 'pending', 'pushed job is on the Delivery board as To Do');
  check(d.note === 'SN 30 jersey' && d.customer === 'SN' && Number(d.dueAt) === 123456789, 'prepared details carried over');
  check(JSON.stringify(d.photoIds) === JSON.stringify(c.photoIds), 'photos are SHARED with the check (no re-upload)');
  check(d.fromCheck === true, "pushed job marked 'passed check'");
  check(ctx.getJobs('want')[0].nextJobId === d.id, 'check remembers its pushed job');
  check(ctx.getAllData().counts.delivery === 1, 'now it counts in the Delivery balance');

  ctx.updateStatus(c.id, 'got', null, null, null);
  check(ctx.getJobs('delivery').length === 1, 'second ❤️ does NOT duplicate the push');

  const u = ctx.undoSwipe(c.id);
  check(u.pulledBack === d.id, 'UNDO reports the pulled-back job');
  check(ctx.getJobs('delivery').length === 0, 'pushed job removed from Delivery on undo');
  check(!files[c.photoIds[0]].trashed, 'shared photos untouched by the pull-back');

  const r2 = ctx.updateStatus(c.id, 'got', null, null, null);
  check(!!r2.pushed && r2.pushed.id !== d.id && ctx.getJobs('delivery').length === 1, 're-❤️ pushes a fresh job');

  const done = ctx.updateStatus(r2.pushed.id, 'done', B64, B64, null);
  check(files[done.proofPhotoId].folder === files[c.photoIds[0]].folder,
    'PROOF lands in the same shared pipeline folder');

  ctx.undoSwipe(c.id);
  check(ctx.getJobs('delivery').length === 1, 'undo does NOT remove a pushed job that is already done');

  ctx.deleteJob(ctx.getJobs('delivery')[0].id, PIN);
  check(!files[c.photoIds[0]].trashed, 'deleting the pushed job never trashes the shared photos');
  check(!files[done.proofPhotoId].trashed, 'soft delete: its own proof stays in Drive too');

  const p = ctx.addJob({ tab: 'want', category: '', note: 'to post', photos: [B64], nextTab: 'postage' });
  check(ctx.updateStatus(p.id, 'got', null, null, null).pushed.tab === 'postage', 'pipeline to Postage works too');
  const plain = ctx.addJob({ tab: 'want', category: '', note: 'plain', photos: [B64] });
  check(ctx.updateStatus(plain.id, 'got', null, null, null).pushed === null, 'a plain check pushes nothing');
  const dj = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'x', photos: [B64], nextTab: 'postage' });
  check(dj.nextTab === '', 'nextTab is Checking-only (ignored on other tabs)');

  // 🏷️ the Jobsheet | Waybill split prepared on a Checking post must survive
  // the ❤️ swipe, so the parcel lands on Postage already split
  const wb = ctx.addJob({ tab: 'want', category: '', note: 'wb pipe', customer: 'Affa',
    photos: [B64, B64, B64], thumbs: [B64, B64, B64], jsCount: 1, nextTab: 'postage' });
  check(wb.jsCount === 1, 'a Checking post can carry a jobsheet/waybill split');
  const wbPush = ctx.updateStatus(wb.id, 'got', null, null, null).pushed;
  check(wbPush.jsCount === 1, '❤️ carries the split forward to Postage');
  check(wbPush.photoIds.length === 3, 'the waybill photos ride along with the jobsheet');
  check(ctx.getJobs('postage').find(j => j.id === wbPush.id).jsCount === 1,
    'the split is stored on the sheet, not just returned');
  // the waybill is OPTIONAL up front: every photo may still be a jobsheet
  const noWb = ctx.addJob({ tab: 'want', category: '', note: 'no sticker yet', customer: 'SN',
    photos: [B64, B64], thumbs: [B64, B64], jsCount: 2, nextTab: 'postage' });
  check(ctx.updateStatus(noWb.id, 'got', null, null, null).pushed.jsCount === 2,
    'a check with no waybill yet pushes an all-jobsheet parcel (sticker added later)');
  // a Delivery-bound check has no split to carry
  const dvs = ctx.addJob({ tab: 'want', category: '', note: 'dv split', customer: 'SN',
    photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, nextTab: 'delivery', nextCategory: 'bus' });
  check(ctx.updateStatus(dvs.id, 'got', null, null, null).pushed.jsCount === 0,
    'Delivery has no Jobsheet|Waybill split — jsCount is not carried there');

  // 🚨 SECOND destination: some jobs must be checked for defects AND go out
  const both = ctx.addJob({ tab: 'want', category: '', note: 'qc + post', customer: 'SN',
    photos: [B64, B64, B64], thumbs: [B64, B64, B64], jsCount: 2, nextTab: 'postage', alsoDefect: true });
  check(both.alsoDefect === true, 'a Checking post can ask for a Defect check as well');
  const rb = ctx.updateStatus(both.id, 'got', null, null, null);
  check(!!(rb.pushed && rb.pushed.tab === 'postage' && rb.pushedDefect && rb.pushedDefect.tab === 'defect'),
    '❤️ pushes to Postage AND Defect');
  check(rb.pushedDefect.photoIds.length === 2 && rb.pushedDefect.jsCount === 2,
    'the Defect job gets the JOBSHEET photos only (the waybill stays with the parcel)');
  check(rb.pushed.photoIds.length === 3 && rb.pushed.jsCount === 2, 'the parcel keeps jobsheet + waybill');
  check(rb.pushedDefect.fromCheck && rb.pushedDefect.customer === 'SN', 'Defect job is marked passed-check with the customer');
  check(ctx.getJobs('defect').some(j => j.id === rb.pushedDefect.id), 'Defect job is on the Defect board');
  check(ctx.updateStatus(both.id, 'got', null, null, null).pushedDefect === null, 'second ❤️ does not double-push the Defect job');
  const ub = ctx.undoSwipe(both.id);
  check(ub.pulledBack === rb.pushed.id && ub.pulledBackDefect === rb.pushedDefect.id, 'UNDO pulls back BOTH pushed jobs');
  check(!ctx.getJobs('defect').some(j => j.id === rb.pushedDefect.id), 'Defect job gone after undo');
  const only = ctx.addJob({ tab: 'want', category: '', note: 'qc only', customer: 'SN', photos: [B64], thumbs: [B64], alsoDefect: true });
  const ro = ctx.updateStatus(only.id, 'got', null, null, null);
  check(ro.pushed === null && !!ro.pushedDefect && ro.pushedDefect.jsCount === 1, 'Defect-only check pushes just the Defect job');
  const notWant = ctx.addJob({ tab: 'postage', category: '', note: 'x', customer: 'SN', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, alsoDefect: true });
  check(notWant.alsoDefect === false, 'alsoDefect is Checking-only (ignored on other tabs)');

  // 📶 a photo that lands AFTER the ❤️ (bad Wi-Fi retry) must still reach the pushed jobs
  const late = ctx.addJob({ tab: 'want', category: '', note: 'late photo', customer: 'SN',
    photos: [B64], thumbs: [B64], jsCount: 1, nextTab: 'postage', alsoDefect: true });
  const rl = ctx.updateStatus(late.id, 'got', null, null, null);
  check(rl.pushed.photoIds.length === 1, 'pushed with the one photo that had arrived');
  ctx.addPhotoToJob(late.id, 1, B64, B64); // the waybill arrives late
  const pl = ctx.getJobs('postage').find(j => j.id === rl.pushed.id);
  check(pl.photoIds.length === 2 && !!pl.photoIds[1] && !!pl.thumbIds[1], 'late waybill reached the pushed parcel');
  check(ctx.getJobs('defect').find(j => j.id === rl.pushedDefect.id).photoIds.length === 1,
    'the Defect job (jobsheet pages only) did NOT get the waybill');
  const late2 = ctx.addJob({ tab: 'want', category: '', note: 'late page', customer: 'SN',
    photos: [B64], thumbs: [B64], nextTab: 'delivery', nextCategory: 'bus', alsoDefect: true });
  const rl2 = ctx.updateStatus(late2.id, 'got', null, null, null);
  ctx.addPhotoToJob(late2.id, 1, B64, B64); // a second jobsheet page, no split
  check(ctx.getJobs('delivery').find(j => j.id === rl2.pushed.id).photoIds.length === 2 &&
        ctx.getJobs('defect').find(j => j.id === rl2.pushedDefect.id).photoIds.length === 2,
    'no split: a late jobsheet page reaches BOTH pushed jobs');
  const ordinary = ctx.addJob({ tab: 'postage', category: '', note: 'ordinary', customer: 'SN', photos: [B64], thumbs: [B64], jsCount: 1 });
  ctx.addPhotoToJob(ordinary.id, 1, B64, B64);
  check(ctx.getJobs('postage').find(j => j.id === ordinary.id).photoIds.length === 2, 'an ordinary job still takes its photos as before');

  // 🏷️ Job Name rides through the whole pipeline
  const named = ctx.addJob({ tab: 'want', category: '', note: 'urgent one', customer: 'SN',
    jobName: "JERSEY PSV BATCH 09' 7 PCS",
    photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, nextTab: 'postage', alsoDefect: true });
  check(named.jobName === "JERSEY PSV BATCH 09' 7 PCS", 'addJob stores the Job Name');
  const rn = ctx.updateStatus(named.id, 'got', null, null, null);
  check(rn.pushed.jobName === "JERSEY PSV BATCH 09' 7 PCS" && rn.pushedDefect.jobName === "JERSEY PSV BATCH 09' 7 PCS",
    '❤️ carries the Job Name to BOTH pushed jobs');
  ctx.updateStatus(rn.pushed.id, 'done', B64, B64, null);
  check(ctx.searchHistory('psv batch', null, '', '').results.some(j => j.id === rn.pushed.id),
    'History finds evidence by Job Name');
  const edN = ctx.editJob(rn.pushed.id, { note: 'x', jobName: 'RENAMED JOB', jsCount: 1,
    photos: [{ id: rn.pushed.photoIds[0] }, { id: rn.pushed.photoIds[1] }] }, '1234');
  check(edN.jobName === 'RENAMED JOB' &&
    ctx.getJobs('postage').find(j => j.id === rn.pushed.id).jobName === 'RENAMED JOB',
    '✏️ Edit can change the Job Name (stored on the sheet)');

  // ✏️ editing a Checking job bound for a board writes its Ready-by to
  // nextDueAt — and an edit sending the same customer keeps it (the old
  // code wiped it to Unassigned on every Checking edit)
  const keep = ctx.addJob({ tab: 'want', category: '', note: 'keep me', customer: 'Affa',
    photos: [B64], thumbs: [B64], jsCount: 1, nextTab: 'postage' });
  const edK = ctx.editJob(keep.id, { note: 'keep me v2', customer: 'Affa', dueAt: 1767225600000,
    jsCount: 1, photos: [{ id: keep.photoIds[0] }] }, PIN);
  check(edK.customer === 'Affa' && edK.nextDueAt === 1767225600000 && !edK.dueAt,
    'Checking edit keeps the customer and stores Ready-by in nextDueAt (not dueAt)');
  const pushedK = ctx.updateStatus(keep.id, 'got', null, null, null).pushed;
  check(pushedK.dueAt === 1767225600000, 'the edited Ready-by reaches the pushed parcel after ❤️');
  // an edit that OMITS dueAt leaves every deadline untouched
  const edOmit = ctx.editJob(keep.id, { note: 'keep me v3', customer: 'Affa', jsCount: 1,
    photos: [{ id: keep.photoIds[0] }] }, PIN);
  check(edOmit.nextDueAt === 1767225600000, 'editJob WITHOUT dueAt keeps the prepared Ready-by');
  // an edit AFTER the ❤️ push re-dates the pushed parcel too
  ctx.editJob(keep.id, { note: 'keep me v4', customer: 'Affa', dueAt: 1770000000000, jsCount: 1,
    photos: [{ id: keep.photoIds[0] }] }, PIN);
  check(ctx.getJobs('postage').find(j => j.id === pushedK.id).dueAt === 1770000000000,
    'editing the check after ❤️ re-dates the pushed parcel');
}

console.log('\n== 📮 retried uploads are harmless (idempotent server) ==');
{
  const { ctx, files } = makeEnv();
  const live = () => Object.keys(files).filter(k => !files[k].trashed).length;

  // a photo whose first try DID land (the answer got lost) is sent again
  const j = ctx.addJob({ tab: 'postage', category: '', note: 'idem', customer: 'SN',
    photos: [B64], thumbs: [B64], jsCount: 1, clientId: 'cIdem1' });
  check(j.id === 'cIdem1', 'the job id is the client key — photos can be filed before the job exists');
  const p1 = ctx.addPhotoToJob(j.id, 1, B64, B64);
  const filesAfterFirst = live();
  const p2 = ctx.addPhotoToJob(j.id, 1, B64, B64);
  check(p2.duplicate === true && p2.photoId === p1.photoId && p2.thumbId === p1.thumbId,
    'repeating a photo upload returns the SAME photo (no second copy on the job)');
  check(live() === filesAfterFirst, 'the repeat left no extra file in Drive (its copy was discarded)');
  check(ctx.getJobs('postage').find(x => x.id === j.id).photoIds.length === 2,
    'the job still has exactly 2 photos');
  // a late retry can never overwrite a slot that now holds something else
  const other = ctx.getJobs('postage').find(x => x.id === j.id).photoIds[0];
  ctx.addPhotoToJob(j.id, 0, B64, B64);
  check(ctx.getJobs('postage').find(x => x.id === j.id).photoIds[0] === other,
    'a late retry never clobbers a slot that is already filled');
  // the job itself: same clientId twice = one job
  const again = ctx.addJob({ tab: 'postage', category: '', note: 'idem', customer: 'SN',
    photos: [B64], thumbs: [B64], jsCount: 1, clientId: 'cIdem1' });
  check(again.id === j.id && ctx.getJobs('postage').filter(x => x.note === 'idem').length === 1,
    'resending the whole post creates no second job');

  // Done + proof sent twice: first proof and its time are kept
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'idem done', customer: 'SN', photos: [B64], thumbs: [B64] });
  const r1 = ctx.updateStatus(d.id, 'done', B64, B64, null);
  const liveAfterDone = live();
  const tick = () => { const t = Date.now(); while (Date.now() === t); };
  tick();
  const r2 = ctx.updateStatus(d.id, 'done', B64, B64, null);
  check(r2.duplicate === true && r2.proofPhotoId === r1.proofPhotoId && r2.doneAt === r1.doneAt,
    'a repeated Done keeps the first proof and the ORIGINAL done time');
  check(live() === liveAfterDone, 'the repeated proof left no extra file in Drive');
  check(ctx.getJobs('delivery').find(x => x.id === d.id).doneAt === r1.doneAt, 'the sheet keeps the first done time (KPI stable)');
  // a real retake still works — that path is updateProof
  const rt = ctx.updateProof(d.id, B64, B64);
  check(rt.proofPhotoId !== r1.proofPhotoId, 'a deliberate retake (updateProof) still replaces the proof');

  // Sent bus sent twice: second answer is the same success, not an error
  const s = ctx.addJob({ tab: 'postage', category: '', note: 'idem bus', customer: 'SN', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1 });
  const b1 = ctx.sentBus(s.id, B64, B64);
  const liveAfterBus = live();
  const b2 = ctx.sentBus(s.id, B64, B64);
  check(b2.duplicate === true && b2.status === 'done' && b2.tab === 'delivery' && b2.proofPhotoId === b1.proofPhotoId,
    'a repeated Sent bus answers success with the same proof (it used to throw)');
  check(live() === liveAfterBus, 'and leaves no extra file in Drive');
  // "Got sticker, No Job" sent twice AFTER the office solved it: stays solved
  const st = ctx.reportStickerNoJob({ photos: [B64], thumbs: [B64], clientId: 'cStick9' });
  ctx.solveProblem(st.id, B64, B64);
  const st2 = ctx.reportStickerNoJob({ photos: [B64], thumbs: [B64], clientId: 'cStick9' });
  check(st2.id === st.id && ctx.getJobs('postage').find(x => x.id === st.id).problem === 'printed',
    'a repeated sticker report does not re-open a problem the office already solved');
  const notPost = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'not postage', customer: 'SN', photos: [B64], thumbs: [B64] });
  throws(() => ctx.sentBus(notPost.id, B64, B64), 'a genuine non-postage job is still refused');
}

console.log('\n== 🚌 Sent bus (postage → delivery/bus, proof still required) ==');
{
  const { ctx, files, folders } = makeEnv();
  const j = ctx.addJob({ tab: 'postage', category: '', note: 'parcel for CG', customer: 'CG',
    photos: [B64, B64], thumbs: [B64, B64], jsCount: 1 });
  throws(() => ctx.sentBus(j.id, null, null), 'no proof photo → refused');
  check(ctx.getJobs('postage')[0].status === 'pending', 'job untouched after the refusal');

  const r = ctx.sentBus(j.id, B64, B64);
  check(r.tab === 'delivery' && r.category === 'bus' && r.status === 'done', 'becomes a done Delivery → Bus job');
  check(ctx.getJobs('postage').length === 0, 'gone from the Postage board');
  const d = ctx.getJobs('delivery')[0];
  check(!!d && d.id === j.id && d.status === 'done' && d.category === 'bus', 'same job, now on the Delivery board');
  check(d.note === 'parcel for CG' && d.customer === 'CG' && d.jsCount === 1, 'note, customer and photo split kept');
  check(JSON.stringify(d.photoIds) === JSON.stringify(j.photoIds), 'photos kept — no re-upload');
  check(!!files[r.proofPhotoId] && !files[r.proofPhotoId].trashed, 'proof photo saved');
  check(files[r.proofPhotoId].folder === files[j.photoIds[0]].folder, "proof lands in the job's own folder");
  const jf = folders[d.folderId];
  check(!!jf.movedTo && jf.movedTo.indexOf('/Delivery/') > 0 && /\/CG$/.test(jf.movedTo),
    'Drive folder re-filed under Delivery/<month>/CG');
  const ev = ctx.searchHistory('', PIN, 'delivery', 'bus');
  check(ev.results.some(x => x.id === j.id), 'listed in Evidence under Delivery → Bus');
  check(ctx.searchHistory('', PIN, 'postage', '').results.length === 0, 'no longer listed under Postage');
  check(ctx.getAllData().counts.postage === 0, 'postage balance drops');

  const dj = ctx.addJob({ tab: 'delivery', category: 'lalamove', note: 'x', photos: [B64] });
  throws(() => ctx.sentBus(dj.id, B64, B64), 'only a postage job can be marked Sent bus');

  // a pipeline-pushed postage job shares its folder with the check — folder stays put
  const c = ctx.addJob({ tab: 'want', category: '', note: 'pp', customer: 'SN', photos: [B64], nextTab: 'postage' });
  const pushed = ctx.updateStatus(c.id, 'got', null, null, null).pushed;
  const r2 = ctx.sentBus(pushed.id, B64, B64);
  check(r2.status === 'done' && r2.category === 'bus', 'a pipeline postage job can be Sent bus too');
  check(!folders[pushed.folderId].movedTo, 'shared pipeline folder is NOT moved (check evidence stays together)');
  check(!files[c.photoIds[0]].trashed, 'shared photos untouched');
}

console.log("\n== 🚨 problem flow (haven't received → office prints) ==");
{
  const { ctx, files } = makeEnv();
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'no stock', customer: 'SN', photos: [B64], thumbs: [B64] });
  const r = ctx.reportProblem(d.id);
  check(r.problem === 'reported' && r.problemAt > 0, "report flags the job as haven't-received");
  check(ctx.getJobs('delivery')[0].problem === 'reported', 'flag persisted in the sheet');
  const r2 = ctx.reportProblem(d.id);
  check(r2.problemAt === r.problemAt, 'double report is idempotent (same timestamp)');
  throws(() => ctx.solveProblem(d.id, null, null), 'solve WITHOUT the printing photo → refused');
  const s = ctx.solveProblem(d.id, B64, B64);
  check(s.problem === 'printed' && s.printedAt > 0 && !!s.printPhotoId, 'solved: printed stamp + photo stored');
  const dj = ctx.getJobs('delivery')[0];
  check(dj.problem === 'printed' && !!dj.printedAt && dj.printPhotoId === s.printPhotoId, "job now shows 'printed at'");
  check(files[s.printPhotoId].folder === files[dj.photoIds[0]].folder, "printing photo files into the job's own Drive folder");

  const w = ctx.addJob({ tab: 'want', category: '', note: 'ns', photos: [B64] });
  throws(() => ctx.solveProblem(w.id, B64, B64), 'a normal checking job is NOT on the problem page');
  throws(() => ctx.reportProblem(w.id), 'checking jobs cannot use the report button (❌ swipe IS the report)');
  ctx.updateStatus(w.id, 'notseen', null, null, null);
  check(ctx.solveProblem(w.id, B64, B64).problem === 'printed', '❌ Not Seen checking job can be solved too');

  const p = ctx.addJob({ tab: 'postage', category: '', note: 'pp', photos: [B64] });
  ctx.reportProblem(p.id);
  ctx.solveProblem(p.id, B64, B64);
  ctx.reportProblem(p.id);
  check(ctx.getJobs('postage')[0].problem === 'reported' && ctx.getJobs('postage')[0].printedAt === '',
    're-report clears the old printed stamp');

  ctx.deleteJob(d.id, PIN);
  check(!files[s.printPhotoId].trashed, 'soft delete keeps the printing photo in Drive too');

  // 📝 shared problem info — staff write, both sides read
  const ni = ctx.addJob({ tab: 'postage', category: '', note: 'note test', customer: 'SN', photos: [B64] });
  throws(() => ctx.setProblemNote(ni.id, 'hello'), 'cannot write info on a job that has no problem');
  ctx.reportProblem(ni.id);
  const nr2 = ctx.setProblemNote(ni.id, 'Jobsheet is with Kak Ros, please reprint page 2');
  check(nr2.problemNote.indexOf('Kak Ros') >= 0, 'staff write info without a PIN');
  check(ctx.getJobs('postage').filter(j => j.id === ni.id)[0].problemNote === nr2.problemNote,
    'info persisted — both sides see it on the job');
  ctx.setProblemNote(ni.id, '');
  check(ctx.getJobs('postage').filter(j => j.id === ni.id)[0].problemNote === '', 'info can be cleared');
  const nw = ctx.addJob({ tab: 'want', category: '', note: 'ns note', photos: [B64] });
  ctx.updateStatus(nw.id, 'notseen', null, null, null);
  check(ctx.setProblemNote(nw.id, 'reprint A4').problemNote === 'reprint A4',
    '❌ Not Seen checking jobs accept info too');
  check(ctx.setProblemNote(ni.id, 'x'.repeat(500)).problemNote.length === 300, 'info capped at 300 chars');

  // "🏷️ No sticker" — the second postage problem type
  const ns = ctx.addJob({ tab: 'postage', category: '', note: 'sticker missing', photos: [B64] });
  const nr = ctx.reportProblem(ns.id, 'sticker');
  check(nr.problem === 'nosticker' && nr.problemAt > 0, 'no-sticker report flags the job');
  check(ctx.getJobs('postage')[0].problem === 'nosticker', 'flag persisted');
  const dd = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'x', photos: [B64] });
  throws(() => ctx.reportProblem(dd.id, 'sticker'), 'no-sticker is Postage-only');
  check(ctx.solveProblem(ns.id, B64, B64).problem === 'printed', 'office solves a no-sticker report the same way');

  // DEFECT jobs can be reported as haven't-received too
  const df = ctx.addJob({ tab: 'defect', category: '', note: 'torn collar', customer: 'CG', photos: [B64], jsCount: 1 });
  const dr = ctx.reportProblem(df.id);
  check(dr.problem === 'reported' && dr.problemAt > 0, "defect job can be reported as haven't-received");
  throws(() => ctx.reportProblem(df.id, 'sticker'), 'but no-sticker stays Postage-only for defects too');
  check(ctx.solveProblem(df.id, B64, B64).problem === 'printed', 'office solves a defect report the same way');

  // "📄 Got sticker, No Job" — the third postage problem type
  const nj = ctx.addJob({ tab: 'postage', category: '', note: 'sticker only', photos: [B64] });
  const njr = ctx.reportProblem(nj.id, 'nojob');
  check(njr.problem === 'nojob' && njr.problemAt > 0, 'got-sticker-no-job report flags the job');
  check(ctx.getJobs('postage').filter(j => j.id === nj.id)[0].problem === 'nojob', 'flag persisted');
  const njr2 = ctx.reportProblem(nj.id, 'nojob');
  check(njr2.problemAt === njr.problemAt, 'reporting twice is idempotent');
  throws(() => ctx.reportProblem(dd.id, 'nojob'), 'got-sticker-no-job is Postage-only');
  check(ctx.setProblemNote(nj.id, 'jobsheet hilang').problemNote === 'jobsheet hilang',
    'a no-job report accepts info too');
  check(ctx.solveProblem(nj.id, B64, B64).problem === 'printed',
    'office solves it the same way — print the jobsheet, snap the photo');

  // the TOP button: sticker arrives with NO job on the board at all
  throws(() => ctx.reportStickerNoJob({}), 'sticker photo required');
  const before = ctx.getJobs('postage').length;
  const sj = ctx.reportStickerNoJob({ photo: B64, thumb: B64, clientId: 'stick1' });
  check(sj.tab === 'postage' && sj.problem === 'nojob' && sj.problemAt > 0,
    'one tap creates a postage job ALREADY flagged no-job');
  check(ctx.getJobs('postage').length === before + 1 &&
        ctx.getJobs('postage').filter(x => x.id === sj.id)[0].problem === 'nojob',
    'the sticker job lands on the Postage board, flagged');
  check(sj.photoIds.length === 1 && !!sj.photoIds[0], 'the sticker photo is saved');
  const sj2 = ctx.reportStickerNoJob({ photo: B64, thumb: B64, clientId: 'stick1' });
  check(sj2.id === sj.id && ctx.getJobs('postage').length === before + 1,
    'retrying with the same clientId does not double-post');
  check(ctx.solveProblem(sj.id, B64, B64).problem === 'printed',
    'office prints the jobsheet and solves the sticker job');
  // 🏷️ a NAMED sticker report keeps its Job Name (it used to be dropped),
  // and the Drive job folder is named by it so evidence is findable
  const sjn = ctx.reportStickerNoJob({ photo: B64, thumb: B64, clientId: 'stickN', jobName: 'NAMED STICKER JOB' });
  const sjnBoard = ctx.getJobs('postage').filter(x => x.id === sjn.id)[0];
  check(sjn.jobName === 'NAMED STICKER JOB' && sjnBoard.jobName === 'NAMED STICKER JOB',
    "the 'Got sticker, No Job' report keeps the Job Name");
  check(String(sjnBoard.folderId).indexOf('NAMED STICKER JOB') >= 0,
    'the Drive job folder is named by the Job Name');
}

console.log('\n== 🚨 typed problems (raise / edit / delete by staff) ==');
{
  const { ctx } = makeEnv();
  const w = ctx.addJob({ tab: 'want', category: '', note: 'check js', photos: [B64] });
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'jersey', photos: [B64] });
  throws(() => ctx.reportProblem(d.id, 'custom', '   '), 'typed problem requires text');
  const r = ctx.reportProblem(d.id, 'custom', 'Wrong size printed');
  check(r.problem === 'custom' && r.probLog[0].text === 'Wrong size printed', 'staff can raise a typed problem');
  const rw = ctx.reportProblem(w.id, 'custom', 'Jobsheet blur, cannot read');
  check(rw.problem === 'custom', 'CHECKING jobsheets can be reported too');
  const e1 = ctx.editProblemReport(d.id, 'Wrong size — need XL');
  check(e1.probLog[0].text === 'Wrong size — need XL', 'staff can edit the typed text');
  throws(() => ctx.editProblemReport(w.id, ''), 'edit requires text');
  const s = ctx.solveProblem(d.id, B64, B64);
  check(s.problem === 'printed' && s.probLog.length === 2, 'office solves a typed problem the same way');
  throws(() => ctx.editProblemReport(d.id, 'x'), 'solved problems can no longer be edited');
  ctx.reportProblem(d.id, 'custom', 'second issue');
  const del = ctx.deleteProblemReport(d.id);
  check(del.problem === 'printed' && del.probLog.length === 2,
    'deleting the raise removes it — the earlier solved cycle stays');
  const delw = ctx.deleteProblemReport(w.id);
  check(delw.problem === '' && delw.probLog.length === 0, 'deleting the only raise leaves no problem at all');
  throws(() => ctx.deleteProblemReport(d.id), 'nothing raised left to delete');

  // the ONE-TAP reports are deletable by staff too — wrong taps happen
  const p3 = ctx.addJob({ tab: 'postage', category: '', note: 'ns del', photos: [B64, B64] });
  ctx.reportProblem(p3.id, 'sticker');
  const dl3 = ctx.deleteProblemReport(p3.id);
  check(dl3.problem === '' && dl3.probLog.length === 0, "a 'No sticker' report can be deleted");
  ctx.reportProblem(p3.id);
  check(ctx.deleteProblemReport(p3.id).problem === '', "a 'Haven't received' report can be deleted");
  ctx.reportProblem(p3.id, 'nojob');
  check(ctx.deleteProblemReport(p3.id).problem === '', "a 'Got sticker, no job' report can be deleted");
  throws(() => ctx.editProblemReport(p3.id, 'x'), 'but one-tap reports are never text-editable');
}

console.log('\n== 🗑️ delete a SOLVED picture → the problem REOPENS ==');
{
  const { ctx, files } = makeEnv();
  const p = ctx.addJob({ tab: 'postage', category: '', note: 'reopen test', photos: [B64, B64], jsCount: 1 });
  throws(() => ctx.deleteSolve(p.id), 'nothing solved yet — nothing to delete');
  ctx.reportProblem(p.id, 'sticker');
  ctx.setProblemNote(p.id, 'sticker hilang');
  const s1 = ctx.solveProblem(p.id, B64, B64);
  const del = ctx.deleteSolve(p.id);
  check(del.problem === 'nosticker' && del.probLog.length === 1,
    'deleting the solve REOPENS the no-sticker report');
  check(del.printedAt === '' && files[s1.printPhotoId].trashed, 'printed stamp cleared, photo trashed');
  const jj = ctx.getJobs('postage')[0];
  check(jj.problem === 'nosticker' && jj.problemNote === 'sticker hilang',
    'back on the Problem page WITH its info note restored');

  // two cycles: deleting S2 reopens P2 but keeps P1/S1 history intact
  ctx.solveProblem(p.id, B64, B64);
  ctx.reportProblem(p.id);
  const s2 = ctx.solveProblem(p.id, B64, B64);
  const del2 = ctx.deleteSolve(p.id);
  check(del2.problem === 'reported' && del2.probLog.length === 3 &&
        del2.printedAt > 0 && del2.printPhotoId !== s2.printPhotoId,
    'deleting S2 reopens P2 — P1/S1 stay as history, printed stamp falls back to S1');

  // Got sticker, No Job: deleting the solve DETACHES the jobsheet again
  const nj = ctx.reportStickerNoJob({ photos: [B64], thumbs: [B64], clientId: 'rs1' });
  ctx.solveProblem(nj.id, B64, B64);
  const del3 = ctx.deleteSolve(nj.id);
  check(del3.problem === 'nojob' && del3.jsCount === 0 && del3.photoIds.length === 1,
    'no-job solve deleted — the attached jobsheet detaches, red ? returns');
}

console.log('\n== 🚨 problem HISTORY — report → solve → report → solve (A A B B) ==');
{
  const { ctx } = makeEnv();
  const p = ctx.addJob({ tab: 'postage', category: '', note: 'cycle test', photos: [B64, B64], jsCount: 1 });
  ctx.reportProblem(p.id);
  ctx.setProblemNote(p.id, 'first info');
  const s1 = ctx.solveProblem(p.id, B64, B64);
  check(s1.probLog.length === 2 && s1.probLog[0].k === 'report' && s1.probLog[1].k === 'solve',
    'log holds report A then solve A');
  check(s1.probLog[1].note === 'first info', 'solve A archives the info note (shown ABOVE its photo)');
  check(ctx.getJobs('postage')[0].problemNote === '', 'live note cleared after solve — archived in the log');
  const r2 = ctx.reportProblem(p.id);
  check(r2.probLog.length === 3, 'reporting AGAIN after printed appends — cycles can repeat');
  ctx.setProblemNote(p.id, 'second info');
  const s2 = ctx.solveProblem(p.id, B64, B64);
  check(s2.probLog.map(e => e.k).join(',') === 'report,solve,report,solve',
    'A A B B — full history until both sides are satisfied');
  check(s2.probLog[1].photoId !== s2.probLog[3].photoId, 'each solve keeps its OWN photo');
  check(ctx.getJobs('postage')[0].probLog.length === 4, 'the whole history rides along with the job');
}

console.log('\n== 📄 solving a no-job report ATTACHES the printed jobsheet ==');
{
  const { ctx } = makeEnv();
  const j = ctx.reportStickerNoJob({ photos: [B64], thumbs: [B64], note: 'orphan sticker', clientId: 'orp1' });
  check(j.jsCount === 0 && j.probLog.length === 1 && j.probLog[0].kind === 'nojob',
    'sticker job starts with NO jobsheet and a no-job report in its log');
  const s = ctx.solveProblem(j.id, B64, B64);
  check(s.attachedJobsheet === true, 'solving reports back: jobsheet attached');
  const jj = ctx.getJobs('postage')[0];
  check(jj.jsCount === 1 && jj.photoIds.length === 2 && jj.photoIds[0] === s.printPhotoId,
    'printed photo becomes photo #1 (the Jobsheet side); the sticker stays as Waybill');
  // an ordinary reported job does NOT get a jobsheet attached
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'ordinary', photos: [B64] });
  ctx.reportProblem(d.id);
  const sd = ctx.solveProblem(d.id, B64, B64);
  check(!sd.attachedJobsheet && ctx.getJobs('delivery')[0].photoIds.length === 1,
    'normal reports keep their photos untouched');
}

console.log('\n== 📦 Delivered? (how + by whom, no photo) ==');
{
  const { ctx } = makeEnv();
  const d = ctx.addJob({ tab: 'delivery', category: 'lalamove', note: 'jersey 20pcs', customer: 'SN', photos: [B64], thumbs: [B64] });
  throws(() => ctx.markDelivered(d.id, 'lalamove', 'ZH'), 'cannot confirm delivered BEFORE the job is done');
  ctx.updateStatus(d.id, 'done', B64, B64, null);
  throws(() => ctx.markDelivered(d.id, '', 'ZH'), 'must choose HOW it was delivered');
  throws(() => ctx.markDelivered(d.id, 'teleport', 'ZH'), 'only the four real methods are accepted');
  throws(() => ctx.markDelivered(d.id, 'lalamove', ''), 'must choose WHO delivered');
  throws(() => ctx.markDelivered(d.id, 'lalamove', 'Ali'), 'only Bos (ZH) or Bob');

  const r = ctx.markDelivered(d.id, 'lalamove', 'ZH');
  check(r.deliveredAt > 0 && r.deliveredVia === 'lalamove' && r.deliveredBy === 'ZH',
    'confirmed: how + who + timestamp, NO photo needed');
  const dj = ctx.getJobs('delivery')[0];
  check(dj.deliveredAt === r.deliveredAt && dj.deliveredVia === 'lalamove' && dj.deliveredBy === 'ZH',
    'job carries the full delivered record');

  const r2 = ctx.markDelivered(d.id, 'personal', 'Bob');
  check(r2.deliveredVia === 'personal' && ctx.getJobs('delivery')[0].deliveredBy === 'Bob',
    're-confirming corrects the record');

  ctx.removeDelivered(d.id);
  const back = ctx.getJobs('delivery')[0];
  check(back.deliveredAt === '' && back.deliveredVia === '' && back.deliveredBy === '',
    'Undo Delivered clears everything');

  const p = ctx.addJob({ tab: 'postage', category: '', note: 'p', photos: [B64] });
  ctx.updateStatus(p.id, 'done', B64, B64, null);
  throws(() => ctx.markDelivered(p.id, 'bus', 'Bob'), 'postage jobs cannot use Delivered');

  // sent-bus jobs become Delivery done → they CAN be confirmed delivered
  const sb = ctx.addJob({ tab: 'postage', category: '', note: 'bus one', photos: [B64] });
  ctx.sentBus(sb.id, B64, B64);
  check(ctx.markDelivered(sb.id, 'bus', 'ZH').deliveredAt > 0, 'a Sent-bus job can be confirmed delivered too');

  // ...and evidence/history carries the record
  const ev = ctx.searchHistory('', PIN, 'delivery', '');
  const evJob = ev.results.filter(j => j.id === sb.id)[0];
  check(!!evJob && evJob.deliveredVia === 'bus' && evJob.deliveredBy === 'ZH', 'Evidence keeps how + who');

  // un-doing the job's Done clears the delivered confirmation with it
  const d2 = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'x', photos: [B64] });
  ctx.updateStatus(d2.id, 'done', B64, B64, null);
  ctx.markDelivered(d2.id, 'pickup', 'Bob');
  ctx.deleteProof(d2.id);
  const b2 = ctx.getJobs('delivery').filter(j => j.id === d2.id)[0];
  check(b2.status === 'pending' && b2.deliveredAt === '' && b2.deliveredBy === '',
    'removing the Done proof also clears the delivered confirmation');
}

console.log('\n== 📮 Sent to J&T (ready count → sent → big ✔) ==');
{
  const { ctx } = makeEnv();
  const a = ctx.addJob({ tab: 'postage', category: '', note: 'parcel A', photos: [B64, B64], jsCount: 1 });
  const b = ctx.addJob({ tab: 'postage', category: '', note: 'parcel B', photos: [B64, B64], jsCount: 1 });
  throws(() => ctx.markSentJnt(a.id), 'cannot mark Sent before the parcel is Done');
  ctx.updateStatus(a.id, 'done', B64, B64, null);
  ctx.updateStatus(b.id, 'done', B64, B64, null);
  const ready0 = ctx.getJobs('postage').filter(j => j.status === 'done' && !j.sentAt).length;
  check(ready0 === 2, 'two parcels ready for the 11am truck');
  const r = ctx.markSentJnt(a.id);
  check(r.sentAt > 0 && ctx.getJobs('postage').filter(j => j.id === a.id)[0].sentAt === r.sentAt,
    'Sent stamps the timestamp on the parcel');
  check(ctx.getJobs('postage').filter(j => j.status === 'done' && !j.sentAt).length === 1,
    'the ready count drops — next count is a fresh batch');
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'x', photos: [B64] });
  ctx.updateStatus(d.id, 'done', B64, B64, null);
  throws(() => ctx.markSentJnt(d.id), 'delivery jobs cannot use Sent-to-J&T');
  ctx.undoSentJnt(a.id);
  check(ctx.getJobs('postage').filter(j => j.status === 'done' && !j.sentAt).length === 2,
    'Undo Sent puts the parcel back in the ready count');
  ctx.markSentJnt(a.id);
  ctx.deleteProof(a.id);
  check(ctx.getJobs('postage').filter(j => j.id === a.id)[0].sentAt === '',
    'removing the Done proof clears Sent too');
}

console.log('\n== 📦 stock count (staff key in, admin views) ==');
{
  const { ctx } = makeEnv();
  const cat = ctx.getStockTake();
  check(cat.sections.length === 4 &&
    cat.sections[0].name === 'Fabric' && cat.sections[1].name === 'Accessories' &&
    cat.sections[2].name === 'Ink' && cat.sections[3].name === 'Paper',
    'catalog has Fabric + Accessories + Ink + Paper sections');
  check(cat.sections[0].items.length === 10 && cat.sections[0].items[0].target === 10,
    'fabric items carry their targets (Eyelet = 10; 10 fabrics)');
  check(cat.sections[1].items.map(i => i.name).join('|') === 'Black Loban|White Loban|Black Collar|White Collar',
    'Accessories: Black Loban, White Loban, Black Collar, White Collar');
  check(cat.sections[0].items.map(i => i.name).join('|') ===
    'Eyelet|Mini Eyelet|Interlock|RJPK|Hexagon|Lycra 280|Polysoft|Ultron|Mesh|Mini Square',
    'fabric order is the shelf order the boss listed');
  check(cat.sections[3].items.map(i => i.name).join('|') === 'Paper - Sublimation|Jobsheet Paper',
    'Paper: Sublimation + the new Jobsheet Paper');
  check(ctx.getAllData().invLastAt === 0, 'getAllData carries invLastAt for the header chip (0 = never counted)');
  check(cat.sections[2].items.every(i => i.orderIf === 2), 'ink orders when below 2');
  check(cat.sections[0].items.every(i => i.qty === ''), 'no counts yet — empty values');

  // the WHOLE list or nothing — partial submissions are REFUSED
  throws(() => ctx.submitStockTake([], 'staff'), 'empty submission refused');
  throws(() => ctx.submitStockTake([{ item: 'Eyelet', qty: 'abc' }], 'staff'), 'garbage-only submission refused');
  throws(() => ctx.submitStockTake([
    { item: 'Eyelet', qty: 4 }, { item: 'Ink - Red', qty: 0 }, { item: 'Paper - Sublimation', qty: 7 }
  ], 'staff'), 'PARTIAL submission refused — the whole list is required');
  try {
    ctx.submitStockTake([{ item: 'Eyelet', qty: 4 }], 'staff');
  } catch (e) {
    check(String(e.message).indexOf('WHOLE list') >= 0 && String(e.message).indexOf('19 items missing') >= 0,
      'the error says how many items are missing');
  }
  check(ctx.getStockTake().lastAt === 0, 'nothing was saved from refused submissions');

  const everything = qty => {
    const out = [];
    ctx.getStockTake().sections.forEach(sec => sec.items.forEach(it => out.push({ item: it.name, qty })));
    return out;
  };
  const tick = () => { const t = Date.now(); while (Date.now() === t); };
  const all1 = everything(4);
  all1[all1.length - 1].qty = 0; // ZERO must still count as filled
  const r = ctx.submitStockTake(all1, 'staff');
  check(r.ok === true && r.saved === 20, 'a FULL submission saves all 20 items, no PIN needed');
  const t1 = ctx.getStockTake();
  check(t1.sections[0].items[0].qty === 4, 'Eyelet latest count = 4');
  check(t1.sections[3].items[1].qty === 0, 'ZERO is a valid count inside a full list (last item = Jobsheet Paper)');
  check(t1.fullAt === r.at && t1.fullBy === 'staff' && t1.lastAt === r.at,
    'the WHOLE-list stamp records when + by whom');

  tick();
  const r2 = ctx.submitStockTake(everything(12), 'admin');
  const t2 = ctx.getStockTake();
  check(t2.sections[0].items[0].qty === 12, 'a NEW full count replaces the old values');
  check(t2.fullAt === r2.at && t2.fullBy === 'admin', 'and moves the whole-list stamp to the new count');
  check(r2.at >= r.at, 'counting history stays in the sheet (auditable)');

  // stock lives in its OWN sheet — the job boards are untouched
  check(ctx.getAllData().counts.want === 0 && ctx.getJobs('postage').length === 0,
    'stock counts never leak into the job boards');
}

console.log('\n== lost photo slot: Save heals the job ==');
{
  const { ctx } = makeEnv();
  const j = ctx.addJob({ tab: 'postage', category: '', note: 'lost slot', customer: 'DO',
    photos: [B64, B64, B64], thumbs: [B64, B64, B64], jsCount: 2 });
  // an edit whose list still contains a ghost entry (empty id — the photo's
  // background upload never finished) simply drops it
  const e = ctx.editJob(j.id, { note: 'lost slot', category: '', jsCount: 1, photos: [
    { id: j.photoIds[0], thumbId: j.thumbIds[0] },
    { id: '' },
    { id: j.photoIds[2], thumbId: j.thumbIds[2] }
  ] }, PIN);
  check(e.photoIds.length === 2 && e.photoIds.every(Boolean), 'ghost photo entries dropped on save');
  check(e.photoIds[0] === j.photoIds[0] && e.photoIds[1] === j.photoIds[2], 'real photos kept in order');
  throws(() => ctx.editJob(j.id, { note: '', category: '', photos: [{ id: '' }] }, PIN),
    'an edit with ONLY ghost entries is refused (photo required)');
}

console.log('\n== jsCount (postage jobsheet/waybill split) ==');
{
  const { ctx } = makeEnv();
  const j = ctx.addJob({ tab: 'postage', category: '', note: '', photos: [B64, B64, B64], thumbs: [B64, B64, B64], jsCount: 2 });
  check(j.jsCount === 2, 'addJob stores the jobsheet count');
  check(ctx.getJobs('postage')[0].jsCount === 2, 'jsCount persisted in sheet');
  check(ctx.getAllData().jobs.postage[0].jsCount === 2, 'getAllData includes jsCount');
  const e = ctx.editJob(j.id, { note: '', category: '', dueAt: '', jsCount: 1,
    photos: j.photoIds.map((id, i) => ({ id: id, thumbId: j.thumbIds[i] })) }, PIN);
  check(e.jsCount === 1, 'edit can change the split');
  const legacy = ctx.addJob({ tab: 'postage', category: '', note: '', photos: [B64, B64] });
  check(legacy.jsCount === 0, 'legacy jobs without split store 0 (page treats 1st photo as jobsheet)');
}

console.log('\n== admin PIN enforcement ==');
{
  const { ctx } = makeEnv();
  check(ctx.checkPin('1234') === true, 'checkPin accepts the right PIN');
  check(ctx.checkPin('0000') === false, 'checkPin rejects a wrong PIN');
  check(ctx.checkPin('') === false, 'checkPin rejects empty PIN');

  const j = ctx.addJob({ tab: 'want', category: '', note: 'x', photos: [B64] });
  throws(() => ctx.editJob(j.id, { note: 'hack', category: '', photos: [{ id: j.photoIds[0] }] }, ''), 'staff (no PIN) cannot edit');
  throws(() => ctx.editJob(j.id, { note: 'hack', category: '', photos: [{ id: j.photoIds[0] }] }, '9999'), 'wrong PIN cannot edit');
  throws(() => ctx.deleteJob(j.id, ''), 'staff (no PIN) cannot delete');
  throws(() => ctx.deleteJob(j.id, '9999'), 'wrong PIN cannot delete');
  throws(() => ctx.updateStatus(j.id, 'archived', null, null, ''), 'staff (no PIN) cannot archive');
  check(ctx.getJobs('want').length === 1 && ctx.getJobs('want')[0].note === 'x', 'job untouched after failed attempts');

  ctx.updateStatus(j.id, 'got', null, null, null);
  check(ctx.getJobs('want')[0].status === 'got', 'staff CAN swipe (got) without PIN');
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: '', photos: [B64] });
  ctx.updateStatus(d.id, 'done', B64, B64, null);
  check(ctx.getJobs('delivery')[0].status === 'done', 'staff CAN complete with proof photo without PIN');

  const e = ctx.editJob(j.id, { note: 'fixed', category: '', photos: [{ id: j.photoIds[0] }] }, PIN);
  check(e.note === 'fixed', 'admin with PIN can edit');
  check(ctx.deleteJob(j.id, PIN).ok === true, 'admin with PIN can delete');
}

console.log('\n== getImagesData (photos on every device) ==');
{
  const { ctx } = makeEnv();
  const j = ctx.addJob({ tab: 'want', category: '', note: '', photos: [B64] });
  const map = ctx.getImagesData([j.photoIds[0], 'bogus-id']);
  check(typeof map[j.photoIds[0]] === 'string' && map[j.photoIds[0]].indexOf('data:image/jpeg;base64,') === 0,
    'returns image as data URI (no Drive sharing needed)');
  const decoded = Buffer.from(map[j.photoIds[0]].split(',')[1], 'base64').toString();
  check(decoded === 'fake-jpeg-bytes', 'image bytes round-trip correctly');
  check(map['bogus-id'] === null, 'missing file returns null instead of crashing');
  const many = ctx.getImagesData(['a','b','c','d','e','f','g','h','i','j']);
  check(Object.keys(many).length === 8, 'caps at 8 images per call');
}

console.log('\n== lock hygiene ==');
{
  const env = makeEnv();
  const j = env.ctx.addJob({ tab: 'want', category: '', note: '', photos: [B64] });
  env.ctx.updateStatus(j.id, 'got', null, null, null);
  env.ctx.editJob(j.id, { note: 'x', category: '', photos: [{ b64: B64 }] }, PIN);
  env.ctx.deleteJob(j.id, PIN);
  try { env.ctx.deleteJob('ghost', PIN); } catch (e) {}
  const l = env.locks();
  check(l.lockCount === l.unlockCount, 'every lock acquired is released (' + l.lockCount + '/' + l.unlockCount + ')');
  check(l.dirtyReleases === 0 && l.flushCount >= l.unlockCount,
    'no lock is released with unsaved sheet writes (' + l.dirtyReleases + ' unsafe releases, ' + l.flushCount + ' saves)');
}

console.log('\n== history sorting: ✔ out-the-door jobs first, cap 100 ==');
{
  const { ctx } = makeEnv();
  const a = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'plain done', photos: [B64] });
  ctx.updateStatus(a.id, 'done', B64, B64, null);
  const b = ctx.addJob({ tab: 'postage', category: '', note: 'sent one', photos: [B64, B64] });
  ctx.updateStatus(b.id, 'done', B64, B64, null);
  ctx.markSentJnt(b.id);
  const c = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'delivered one', photos: [B64] });
  ctx.updateStatus(c.id, 'done', B64, B64, null);
  ctx.markDelivered(c.id, 'pickup', 'Bob');
  const res = ctx.searchHistory('', PIN);
  const notes = res.results.map(j => j.note);
  check(notes.length === 3, 'all three finished jobs listed');
  check(notes.indexOf('plain done') === 2, '✔ delivered / sent jobs rank ABOVE a plain done job');
  check(notes[0] === 'delivered one' || notes[0] === 'sent one', 'newest ✔ job first within the top group');
}

console.log('\n== getPerformance (daily production KPI, 14 days) ==');
{
  const { ctx, sheetData } = makeEnv();
  throws(() => ctx.getPerformance(''), 'staff cannot open performance');
  throws(() => ctx.getPerformance('9999'), 'wrong PIN rejected');
  const d1 = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'perf done', photos: [B64] });
  ctx.updateStatus(d1.id, 'done', B64, B64, null);
  ctx.markDelivered(d1.id, 'bus', 'ZH');
  const p1 = ctx.addJob({ tab: 'postage', category: '', note: 'perf open', photos: [B64, B64] });
  const w1 = ctx.addJob({ tab: 'want', category: '', note: 'perf check', photos: [B64] });
  ctx.updateStatus(w1.id, 'got', null, null, null);

  const perf = ctx.getPerformance(PIN);
  check(perf.days.length === 14, 'always exactly 14 days');
  check(perf.days[0].at > perf.days[13].at, 'newest day (today) first');
  const t = perf.days[0];
  check(t.posted === 2 && t.load === 2 && t.done === 1 && t.left === 1 && t.out === 1,
    'today: 2 posted · load 2 · 1 done · 1 left · 1 out ✔ (want swipes excluded)');

  // move the finished job's dates back one day, straight in the sheet
  const DAY = 86400000;
  const row = sheetData.find(r => r[0] === d1.id);
  row[7] -= DAY; row[9] -= DAY; row[27] -= DAY;
  const perf2 = ctx.getPerformance(PIN);
  check(perf2.days[1].posted === 1 && perf2.days[1].done === 1 && perf2.days[1].out === 1 &&
        perf2.days[1].load === 1 && perf2.days[1].left === 0,
    'yesterday: counts follow the dates (true day-by-day split)');
  check(perf2.days[0].posted === 1 && perf2.days[0].done === 0 && perf2.days[0].load === 1,
    'today keeps only its own jobs');

  // THE FIX: a leftover job finished today counts against today's LOAD,
  // so the KPI stays honest (≤ 100%) even when done > posted that day
  const p2 = ctx.addJob({ tab: 'postage', category: '', note: 'leftover', photos: [B64, B64] });
  const row2 = sheetData.find(r => r[0] === p2.id);
  row2[7] -= 3 * DAY; // posted 3 days ago…
  ctx.updateStatus(p2.id, 'done', B64, B64, null); // …finished today
  const perf4 = ctx.getPerformance(PIN);
  check(perf4.days[0].posted === 1 && perf4.days[0].done === 1 && perf4.days[0].load === 2,
    'leftover finished today: done 1 vs load 2 — KPI 50%, never 350%');
  check(perf4.days[3].posted === 1 && perf4.days[3].load === 1 && perf4.days[3].left === 1,
    'the 3 days it sat waiting show it in Load and Left');

  // CLEAR DONE / RESET must never erase performance history
  ctx.resetAll(PIN);
  const perf3 = ctx.getPerformance(PIN);
  check(perf3.days[1].done === 1 && perf3.days[0].posted === 1, 'RESET does not erase performance history');
  check(perf3.days[0].left === 0 && perf3.days[0].load === 1,
    'a job archived without finishing stops counting as workload (no eternal backlog)');
}

console.log('\n== 🎯 defects this month (team reward tally) ==');
{
  const { ctx, sheetData } = makeEnv();
  let m = ctx.getAllData().defectMonth;
  const now = new Date();
  check(m && m.count === 0 && m.target === 0, 'empty sheet: 0 defects, no limit');
  check(m.month === now.getMonth() && m.year === now.getFullYear(), 'tally names the current month');

  const d1 = ctx.addJob({ tab: 'defect', category: '', note: 'd1', customer: 'A', photos: [B64], thumbs: [B64], jsCount: 1 });
  const d2 = ctx.addJob({ tab: 'defect', category: '', note: 'd2', customer: 'B', photos: [B64], thumbs: [B64], jsCount: 1 });
  const d3 = ctx.addJob({ tab: 'defect', category: '', note: 'd3', customer: 'C', photos: [B64], thumbs: [B64], jsCount: 1 });
  ctx.addJob({ tab: 'postage', category: '', note: 'parcel', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1 });
  ctx.addJob({ tab: 'delivery', category: 'bus', note: 'bus', photos: [B64], thumbs: [B64] });
  check(ctx.getAllData().defectMonth.count === 3, '3 defects posted → 3 (other tabs never count)');

  // "also check for Defect" inspection jobs are QC work, not found defects
  const qc = ctx.addJob({ tab: 'want', category: '', note: 'qc', customer: 'SN', photos: [B64], thumbs: [B64], alsoDefect: true });
  const pushed = ctx.updateStatus(qc.id, 'got', null, null, null);
  check(!!pushed.pushedDefect && ctx.getJobs('defect').some(j => j.id === pushed.pushedDefect.id),
    'the check-pushed Defect job exists on the Defect tab…');
  check(ctx.getAllData().defectMonth.count === 3, '…but is NOT counted against the team');

  // fixing a defect or clearing the board must never lower the tally
  ctx.updateStatus(d1.id, 'done', B64, B64, null);
  check(ctx.getAllData().defectMonth.count === 3, 'a fixed defect still counts');
  ctx.resetAll(PIN);
  check(ctx.getJobs('defect').length === 0, 'RESET clears the Defect board…');
  check(ctx.getAllData().defectMonth.count === 3, '…the month tally stays 3');

  // an admin-deleted (mistaken) post comes off; Restore puts it back
  ctx.deleteJob(d2.id, PIN);
  check(ctx.getAllData().defectMonth.count === 2, 'admin delete removes it from the tally');
  ctx.restoreJob(d2.id, PIN);
  check(ctx.getAllData().defectMonth.count === 3, 'Restore brings it back');

  // last month's defects belong to last month
  const first = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  sheetData.find(r => r[0] === d3.id)[7] = first - 1000;
  check(ctx.getAllData().defectMonth.count === 2, 'a defect posted last month is not in this month');
  sheetData.find(r => r[0] === d3.id)[7] = first;
  check(ctx.getAllData().defectMonth.count === 3, 'the very first second of the month counts');

  // the limit — admin only
  throws(() => ctx.setDefectTarget(10, ''), 'staff cannot set the limit');
  throws(() => ctx.setDefectTarget(10, '9999'), 'wrong PIN cannot set the limit');
  check(ctx.getAllData().defectMonth.target === 0, 'a refused attempt changes nothing');
  check(ctx.setDefectTarget(10, PIN).target === 10 && ctx.getAllData().defectMonth.target === 10, 'admin sets the limit → 10');
  check(ctx.setDefectTarget('7.9', PIN).target === 7, 'a typed decimal is floored (7.9 → 7)');
  throws(() => ctx.setDefectTarget(-1, PIN), 'negative limit refused');
  throws(() => ctx.setDefectTarget(10000, PIN), 'absurd limit refused');
  throws(() => ctx.setDefectTarget('abc', PIN), 'non-number refused');
  check(ctx.getAllData().defectMonth.target === 7, 'refused values keep the old limit');
  ctx.setDefectTarget(0, PIN);
  check(ctx.getAllData().defectMonth.target === 0, '0 removes the limit');
}

console.log('\n== 🎨 Designer / 🏭 Production defects (only Production counts) ==');
{
  const { ctx, sheetData } = makeEnv();
  const count = () => ctx.getAllData().defectMonth.count;
  const des = ctx.addJob({ tab: 'defect', category: '', note: 'wrong artwork', customer: 'A', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, defectType: 'designer' });
  check(des.defectType === 'designer', 'a Defect post can be labelled 🎨 Designer');
  check(count() === 0, 'a Designer defect is NOT in the month tally');
  const pro = ctx.addJob({ tab: 'defect', category: '', note: 'torn sleeve', customer: 'B', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, defectType: 'production' });
  check(pro.defectType === 'production' && count() === 1, 'a 🏭 Production defect counts');
  check(ctx.getJobs('defect').find(j => j.id === des.id).defectType === 'designer' &&
        ctx.getJobs('defect').find(j => j.id === pro.id).defectType === 'production', 'the label is stored in the sheet and read back');
  check(sheetData.find(r => r[0] === pro.id)[38] === 'production', 'it lives in column 39 (defectType)');
  const junk = ctx.addJob({ tab: 'defect', category: '', note: 'junk label', photos: [B64], thumbs: [B64], defectType: '<b>x</b>' });
  check(junk.defectType === '', 'a made-up label is dropped');
  check(count() === 2, 'an UNLABELLED defect (old app / old jobs) still counts, as before');
  const parcel = ctx.addJob({ tab: 'postage', category: '', note: 'p', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, defectType: 'production' });
  check(parcel.defectType === '' && count() === 2, 'the label means nothing on other tabs');
  const plainCheck = ctx.addJob({ tab: 'want', category: '', note: 'plain', photos: [B64], thumbs: [B64], defectType: 'production' });
  check(plainCheck.defectType === '', 'nor on a check that does not go to Defect');

  // Checking → also Defect: the label rides along on ❤️
  const qcP = ctx.addJob({ tab: 'want', category: '', note: 'qc prod', customer: 'SN', photos: [B64], thumbs: [B64], alsoDefect: true, defectType: 'production' });
  check(qcP.defectType === 'production', 'a check that also goes to Defect keeps its label');
  check(count() === 2, 'nothing counts until the Defect job actually exists');
  const rP = ctx.updateStatus(qcP.id, 'got', null, null, null);
  check(rP.pushedDefect.defectType === 'production', '❤️ → the pushed Defect job is 🏭 Production');
  check(count() === 3, '…and it counts');
  const qcD = ctx.addJob({ tab: 'want', category: '', note: 'qc des', customer: 'SN', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1,
    nextTab: 'postage', alsoDefect: true, defectType: 'designer' });
  const rD = ctx.updateStatus(qcD.id, 'got', null, null, null);
  check(rD.pushedDefect.defectType === 'designer' && rD.pushed.defectType === '', '🎨 Designer rides along too (the parcel carries no label)');
  check(count() === 3, 'a pushed Designer defect does not count');

  // ✏️ the admin corrects a label
  const pid = id => ctx.getJobs('defect').concat(ctx.getJobs('want')).find(j => j.id === id).photoIds.map(x => ({ id: x }));
  const e1 = ctx.editJob(des.id, { note: 'wrong artwork', category: '', photos: pid(des.id), jsCount: 1, defectType: 'production' }, PIN);
  check(e1.defectType === 'production' && count() === 4, 'Edit Designer → Production: now it counts');
  const e2 = ctx.editJob(des.id, { note: 'wrong artwork', category: '', photos: pid(des.id), jsCount: 1, defectType: 'designer' }, PIN);
  check(e2.defectType === 'designer' && count() === 3, 'Edit back → Designer: off the tally');
  const e3 = ctx.editJob(des.id, { note: 'note only', category: '', photos: pid(des.id), jsCount: 1 }, PIN);
  check(e3.defectType === 'designer', 'an edit that does not mention the label keeps it');
  // re-labelling the CHECK after it pushed re-labels the Defect job it made
  ctx.editJob(qcD.id, { note: 'qc des', category: '', photos: pid(qcD.id), jsCount: 1, defectType: 'production' }, PIN);
  check(ctx.getJobs('defect').find(j => j.id === rD.pushedDefect.id).defectType === 'production' && count() === 4,
    'editing the check re-labels the Defect job it already pushed');
  const e5 = ctx.editJob(parcel.id, { note: 'p', category: '', photos: ctx.getJobs('postage').find(j => j.id === parcel.id).photoIds.map(x => ({ id: x })), jsCount: 1, defectType: 'production' }, PIN);
  check(e5.defectType === '', 'Edit cannot label a job that is not a defect');
}

console.log('\n== migration: an older 38-column sheet grows the defectType column ==');
{
  const { ctx, sheetData } = makeEnv();
  const old = ctx.addJob({ tab: 'defect', category: '', note: 'old row', photos: [B64], thumbs: [B64] });
  sheetData.find(r => r[0] === old.id).length = 38; // a row written by the previous version
  const j = ctx.getJobs('defect').find(x => x.id === old.id);
  check(j && j.defectType === '', 'a 38-column row reads back fine, unlabelled');
  check(ctx.getAllData().defectMonth.count === 1, 'and is counted like before');
}

console.log('\n== ➕ a Defect job is ALSO sent to Postage / Delivery (forgotten destination) ==');
{
  const { ctx, sheetData, files } = makeEnv();
  const live = () => Object.keys(files).filter(k => !files[k].trashed).length;
  const DAY = 86400000;
  // a defect posted straight to the Defect tab: 1 jobsheet + 2 defect photos
  const d = ctx.addJob({ tab: 'defect', category: '', note: '7 pcs reprint', jobName: 'JERSEY PSV', customer: 'Aina',
    photos: [B64, B64, B64], thumbs: [B64, B64, B64], jsCount: 1, defectType: 'production' });
  throws(() => ctx.alsoSendDefect(d.id, {}), 'must choose Delivery or Postage');
  throws(() => ctx.alsoSendDefect(d.id, { tab: 'want' }), 'cannot send to any other board');
  throws(() => ctx.alsoSendDefect(d.id, { tab: 'delivery' }), 'Delivery needs its method');
  throws(() => ctx.alsoSendDefect('nope', { tab: 'postage' }), 'unknown job refused');
  const parcelX = ctx.addJob({ tab: 'postage', category: '', note: 'x', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1 });
  throws(() => ctx.alsoSendDefect(parcelX.id, { tab: 'delivery', category: 'bus' }), 'only a Defect job can be sent on');
  check(ctx.getJobs('postage').length === 1 && ctx.getJobs('delivery').length === 0, 'refused attempts created nothing');

  const before = live();
  const due = Date.now() + DAY;
  const r = ctx.alsoSendDefect(d.id, { tab: 'postage', dueAt: due, photos: [B64], thumbs: [B64], clientId: 'cKEY1' });
  const pj = r.job;
  check(r.already === false && pj.id === 'cKEY1' && pj.tab === 'postage' && pj.status === 'pending', 'Postage job created (with the id the phone chose)');
  check(pj.customer === 'Aina' && pj.note === '7 pcs reprint' && pj.jobName === 'JERSEY PSV' && pj.dueAt === due,
    'customer, instruction, job name and Ready-by are carried over');
  const dj = ctx.getJobs('defect').find(j => j.id === d.id);
  check(pj.photoIds.length === 2 && pj.jsCount === 1 && pj.photoIds[0] === dj.photoIds[0],
    'it gets the JOBSHEET page + the new waybill — not the defect photos');
  check(pj.photoIds.indexOf(dj.photoIds[1]) < 0 && pj.photoIds.indexOf(dj.photoIds[2]) < 0, 'defect photos stay on the Defect job only');
  check(!!pj.thumbIds[0] && !!pj.thumbIds[1], 'thumbnails come along');
  check(live() === before + 2, 'only the waybill (+ its thumb) was saved to Drive — the jobsheet is shared, not copied');
  check(sheetData.find(x => x[0] === pj.id)[17] === sheetData.find(x => x[0] === d.id)[17], 'both jobs share one Drive folder');
  check(dj.alsoTab === 'postage' && dj.alsoJobId === pj.id && r.defect.alsoJobId === pj.id, 'the Defect job remembers where it also went');
  check(dj.status === 'pending' && ctx.getJobs('defect').length === 1, 'it STAYS on the Defect board');
  check(pj.fromCheck === false && pj.defectType === '', 'a directly posted defect is not marked "passed check"; the parcel carries no defect label');
  check(ctx.getAllData().defectMonth.count === 1, 'the month tally is untouched (still 1 production defect)');

  // a retry of the same request, or a second attempt: never a second parcel
  const again = ctx.alsoSendDefect(d.id, { tab: 'postage', photos: [B64], thumbs: [B64], clientId: 'cKEY1' });
  check(again.already === true && again.job.id === pj.id && ctx.getJobs('postage').length === 2, 'a network retry finds the job it already made');
  check(live() === before + 2, 'the retry left no extra file in Drive');
  const other = ctx.alsoSendDefect(d.id, { tab: 'delivery', category: 'bus', clientId: 'cKEY2' });
  check(other.already === true && other.job.id === pj.id && ctx.getJobs('delivery').length === 0, 'a job is sent on ONCE — a second destination is refused with the first');

  // the parcel behaves like any other Postage job
  ctx.updateStatus(pj.id, 'done', B64, B64, null);
  check(ctx.getJobs('postage').find(j => j.id === pj.id).status === 'done' && ctx.getJobs('defect').find(j => j.id === d.id).status === 'pending',
    'finishing the parcel does not touch the Defect job');
  // …and an admin-deleted parcel can be sent again
  ctx.deleteJob(pj.id, PIN);
  const re = ctx.alsoSendDefect(d.id, { tab: 'delivery', category: 'lalamove', clientId: 'cKEY3' });
  check(re.already === false && re.job.tab === 'delivery' && re.job.category === 'lalamove', 'after the parcel was deleted it can be sent again (Delivery · Lalamove)');
  check(re.job.photoIds.length === 1 && re.job.jsCount === 0 && re.job.photoIds[0] === dj.photoIds[0], 'a Delivery job gets the jobsheet page only');
  check(ctx.getJobs('defect').find(j => j.id === d.id).alsoTab === 'delivery', 'the Defect job now points at the Delivery job');

  // a Defect job that came from Checking with ONLY "also Defect" ticked
  const c1 = ctx.addJob({ tab: 'want', category: '', note: 'forgot postage', customer: 'SN', photos: [B64, B64], thumbs: [B64, B64], alsoDefect: true, defectType: 'designer' });
  const g1 = ctx.updateStatus(c1.id, 'got', null, null, null);
  check(g1.pushedDefect.alsoJobId === '' && g1.pushed === null, 'check → Defect only: nothing on Postage/Delivery yet');
  const s1 = ctx.alsoSendDefect(g1.pushedDefect.id, { tab: 'postage', clientId: 'cKEY4' });
  check(s1.already === false && s1.job.fromCheck === true, 'sent on → the parcel keeps "passed check"');
  check(s1.job.photoIds.length === 2 && s1.job.jsCount === 2, 'no waybill given: both jobsheet pages, waybill side left to add later');

  // a check that went to BOTH boards: its Defect job already knows its parcel
  const c2 = ctx.addJob({ tab: 'want', category: '', note: 'both', customer: 'SN', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1,
    nextTab: 'postage', alsoDefect: true, defectType: 'production' });
  const g2 = ctx.updateStatus(c2.id, 'got', null, null, null);
  check(g2.pushedDefect.alsoTab === 'postage' && g2.pushedDefect.alsoJobId === g2.pushed.id, '❤️ to both boards: the Defect job is linked to its parcel');
  check(ctx.getJobs('defect').find(j => j.id === g2.pushedDefect.id).alsoJobId === g2.pushed.id, '…and the link is in the sheet');
  const nPost = ctx.getJobs('postage').length;
  const s2 = ctx.alsoSendDefect(g2.pushedDefect.id, { tab: 'delivery', category: 'bus' });
  check(s2.already === true && s2.job.id === g2.pushed.id && ctx.getJobs('postage').length === nPost && ctx.getJobs('delivery').length === 1,
    'sending it again makes NO second parcel');
  // the same job from BEFORE this update (no link stored) is still caught
  sheetData.find(x => x[0] === g2.pushedDefect.id)[39] = '';
  const s3 = ctx.alsoSendDefect(g2.pushedDefect.id, { tab: 'delivery', category: 'bus' });
  check(s3.already === true && s3.job.id === g2.pushed.id, 'an older both-boards job is recognised through its check');
  check(ctx.getJobs('defect').find(j => j.id === g2.pushedDefect.id).alsoJobId === g2.pushed.id, '…and gets its link written back');

  // limits + deleted
  const full = ctx.addJob({ tab: 'defect', category: '', note: 'six', photos: [B64, B64, B64, B64, B64], thumbs: [], jsCount: 5, defectType: 'designer' });
  const liveB = live();
  throws(() => ctx.alsoSendDefect(full.id, { tab: 'postage', photos: [B64, B64], thumbs: [B64, B64] }), '5 jobsheet pages + 2 waybills is over the 6-photo limit');
  check(live() === liveB, 'the refused waybills were cleaned out of Drive');
  ctx.deleteJob(full.id, PIN);
  throws(() => ctx.alsoSendDefect(full.id, { tab: 'postage' }), 'a deleted Defect job cannot be sent on');

  // rows written by the previous version (39 columns) still work
  const oldD = ctx.addJob({ tab: 'defect', category: '', note: 'old row', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1 });
  sheetData.find(x => x[0] === oldD.id).length = 39;
  check(ctx.getJobs('defect').find(j => j.id === oldD.id).alsoJobId === '', 'a 39-column row reads back with no link');
  check(ctx.alsoSendDefect(oldD.id, { tab: 'delivery', category: 'pickup' }).job.category === 'pickup', '…and can be sent on');
}

console.log('\n== 🧪 TEST tab: test prints with a full-quality proof ==');
{
  const { ctx, sheetData, files } = makeEnv();
  const live = () => Object.keys(files).filter(k => !files[k].trashed);
  const t = ctx.addJob({ tab: 'test', category: '', note: 'print the FRONT only', jobName: 'JERSEY ATMA', customer: 'SN',
    photos: [B64, B64], thumbs: [B64, B64], dueAt: Date.now() + 86400000 });
  check(t.tab === 'test' && t.status === 'pending' && t.customer === 'SN' && t.jobName === 'JERSEY ATMA', 'a test print can be posted');
  const all = ctx.getAllData();
  check(all.jobs.test.length === 1 && all.jobs.test[0].id === t.id && all.counts.test === 1, 'it comes back on its own Test board with a badge count');
  check(all.jobs.defect.length === 0 && all.jobs.delivery.length === 0 && all.jobs.postage.length === 0 && all.jobs.want.length === 0,
    'and on no other board');
  check(ctx.getCounts().test === 1, 'getCounts knows the Test tab');
  check(all.defectMonth.count === 0, 'a test print is not a defect');
  check(files[t.photoIds[0]].blob.name.indexOf('Printed 1') >= 0 && files[t.photoIds[1]].blob.name.indexOf('Printed 2') >= 0,
    'posted on the Test page (no jobsheet): its pictures are filed as Printed 1, Printed 2');

  // the full-quality copy needs a proof to belong to
  throws(() => ctx.saveProofOriginal(t.id, B64, 'image/jpeg'), 'no full-quality copy before the proof exists');
  throws(() => ctx.updateStatus(t.id, 'done', null, null, null), 'Done still needs the proof photo');
  const n0 = live().length;
  ctx.updateStatus(t.id, 'done', B64, B64, null);
  check(ctx.getAllData().jobs.test[0].status === 'done' && ctx.getAllData().counts.test === 0, 'proof photo → Done (badge clears)');
  check(live().length === n0 + 2, 'the light proof + its thumb are saved as usual');
  const o1 = ctx.saveProofOriginal(t.id, B64, 'image/png');
  check(!!o1.proofOrigId && ctx.getAllData().jobs.test[0].proofOrigId === o1.proofOrigId, 'the full-quality copy is saved and linked to the job');
  check(files[o1.proofOrigId].blob.type === 'image/png' && /\.png$/.test(files[o1.proofOrigId].blob.name) &&
    files[o1.proofOrigId].blob.name.indexOf('FULL QUALITY') >= 0, 'it keeps its own format (PNG stays PNG) and is named PROOF FULL QUALITY');
  check(files[o1.proofOrigId].blob.bytes.length === Buffer.from(B64, 'base64').length, 'byte-for-byte what the phone sent — nothing shrunk');
  check(files[o1.proofOrigId].folder === files[t.photoIds[0]].folder, 'in the same Drive folder as the jobsheet');
  check(sheetData.find(r => r[0] === t.id)[40] === o1.proofOrigId, 'stored in column 41 (proofOrigId)');
  check(files[ctx.saveProofOriginal(t.id, B64, 'application/x-evil').proofOrigId].blob.type === 'image/jpeg', 'an unknown file type is stored as JPEG');
  check(files[o1.proofOrigId].trashed === true, 'a newer full-quality copy replaces (trashes) the old one');

  // retake: the old full-quality copy goes with the old picture
  const cur = ctx.getAllData().jobs.test[0].proofOrigId;
  ctx.updateProof(t.id, B64, B64);
  check(ctx.getAllData().jobs.test[0].proofOrigId === '' && files[cur].trashed === true, 'Retake Proof drops the old full-quality copy');
  const o2 = ctx.saveProofOriginal(t.id, B64, 'image/jpeg');
  check(ctx.getAllData().jobs.test[0].proofOrigId === o2.proofOrigId, '…and the retake brings its own');
  // remove proof: back to To Do, full-quality copy gone
  ctx.deleteProof(t.id);
  const back = ctx.getAllData().jobs.test[0];
  check(back.status === 'pending' && back.proofOrigId === '' && files[o2.proofOrigId].trashed === true, 'Remove Proof → back to To Do, full-quality copy trashed');
  const nB = live().length;
  throws(() => ctx.saveProofOriginal(t.id, B64, 'image/jpeg'), 'a late full-quality upload for a removed proof is refused');
  check(live().length === nB, '…and leaves no stray file in Drive');

  // only for test prints
  const d = ctx.addJob({ tab: 'delivery', category: 'bus', note: 'd', photos: [B64], thumbs: [B64] });
  ctx.updateStatus(d.id, 'done', B64, B64, null);
  throws(() => ctx.saveProofOriginal(d.id, B64, 'image/jpeg'), 'other boards do not take full-quality copies');
  throws(() => ctx.saveProofOriginal('nope', B64, 'image/jpeg'), 'unknown job refused');

  // problems + reset behave like the other boards
  const t2 = ctx.addJob({ tab: 'test', category: '', note: 'second', photos: [B64], thumbs: [B64] });
  check(ctx.reportProblem(t2.id).problem === 'reported', 'a test print can be reported "Haven\'t received"');
  ctx.updateStatus(t.id, 'done', B64, B64, null);
  ctx.resetDone(PIN);
  const after = ctx.getAllData().jobs.test;
  check(after.length === 1 && after[0].id === t2.id, 'CLEAR DONE archives the printed test, the unprinted one stays');

  // an older 40-column row still reads
  const old = ctx.addJob({ tab: 'test', category: '', note: 'old row', photos: [B64], thumbs: [B64] });
  sheetData.find(r => r[0] === old.id).length = 40;
  check(ctx.getAllData().jobs.test.find(j => j.id === old.id).proofOrigId === '', 'a 40-column row reads back with no full-quality copy');
}

console.log('\n== 🧪 Checking → Test, Printed photos, Telegram / Sewing-Picture / person in charge ==');
{
  const { ctx, sheetData, files } = makeEnv();
  // posted straight on the Test page: 1 jobsheet + 2 printed photos
  const t = ctx.addJob({ tab: 'test', category: '', note: 'front only', customer: 'SN', photos: [B64, B64, B64], thumbs: [B64, B64, B64],
    jsCount: 1, telegram: 'yes', testKind: 'sewing', pic: '  Zhi   Hoe  ' });
  check(t.telegram === 'yes' && t.testKind === 'sewing' && t.pic === 'Zhi Hoe', 'a Test post keeps Telegram / Sewing-Picture / person in charge (name tidied)');
  const back = ctx.getAllData().jobs.test[0];
  check(back.telegram === 'yes' && back.testKind === 'sewing' && back.pic === 'Zhi Hoe' && back.jsCount === 1 && back.photoIds.length === 3,
    'read back from the sheet, with the Jobsheet | Printed split');
  const r0 = sheetData.find(r => r[0] === t.id);
  check(r0[41] === 'yes' && r0[42] === 'sewing' && r0[43] === 'Zhi Hoe', 'stored in columns 42-44 (telegram, testKind, pic)');
  check(files[t.photoIds[0]].blob.name.indexOf('Jobsheet 1') >= 0 && files[t.photoIds[1]].blob.name.indexOf('Printed 1') >= 0 &&
    files[t.photoIds[2]].blob.name.indexOf('Printed 2') >= 0, 'Drive files are named Jobsheet 1 / Printed 1 / Printed 2');
  const junk = ctx.addJob({ tab: 'test', category: '', note: 'junk', photos: [B64], thumbs: [B64], jsCount: 1, telegram: 'maybe', testKind: 'x', pic: 'p'.repeat(90) });
  check(junk.telegram === '' && junk.testKind === '' && junk.pic.length === 40, 'made-up values are dropped, a long name is cut to 40');
  const other = ctx.addJob({ tab: 'postage', category: '', note: 'p', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, telegram: 'yes', testKind: 'sewing', pic: 'X' });
  check(other.telegram === '' && other.testKind === '' && other.pic === '', 'the fields mean nothing on other boards');

  // Checking → Test
  const c = ctx.addJob({ tab: 'want', category: '', note: 'check then test', jobName: 'POLO 3', customer: 'Aina', photos: [B64, B64], thumbs: [B64, B64],
    jsCount: 1, nextTab: 'test', nextDueAt: 1900000000000, telegram: 'no', testKind: 'picture', pic: 'Bob' });
  check(c.nextTab === 'test' && c.telegram === 'no' && c.testKind === 'picture' && c.pic === 'Bob', 'a Checking post can be sent on to Test, carrying the details');
  check(files[c.photoIds[1]].blob.name.indexOf('Printed 1') >= 0, 'its second photo group is filed as Printed (not Waybill)');
  check(ctx.getAllData().jobs.test.length === 2, 'nothing on the Test board before the swipe');
  check(ctx.updateStatus(c.id, 'notseen', null, null, null).pushed === null, '❌ Not Seen pushes nothing');
  const g = ctx.updateStatus(c.id, 'got', null, null, null);
  const pj = g.pushed;
  check(!!pj && pj.tab === 'test' && pj.status === 'pending' && pj.fromCheck === true, '❤️ Got It → the job lands on the Test board (passed check)');
  check(pj.customer === 'Aina' && pj.jobName === 'POLO 3' && pj.note === 'check then test' && pj.dueAt === 1900000000000, 'customer, job name, instruction and Ready-by come along');
  check(pj.telegram === 'no' && pj.testKind === 'picture' && pj.pic === 'Bob', '…and so do Telegram / Sewing-Picture / person in charge');
  check(pj.jsCount === 1 && pj.photoIds.length === 2, 'the Jobsheet | Printed split rides along');
  check(ctx.getAllData().jobs.test.some(j => j.id === pj.id) && ctx.getAllData().counts.test === 3, 'it is on the Test board with a badge');
  check(ctx.updateStatus(c.id, 'got', null, null, null).pushed === null, 'a repeated swipe does not push twice');
  // a printed photo that lands after the swipe still reaches the Test job
  ctx.addPhotoToJob(c.id, 2, B64, B64);
  check(ctx.getAllData().jobs.test.find(j => j.id === pj.id).photoIds.length === 3, 'a late Printed photo reaches the pushed Test job');
  check(files[ctx.getAllData().jobs.test.find(j => j.id === pj.id).photoIds[2]].blob.name.indexOf('Printed 2') >= 0, '…and is filed as Printed 2');
  // also Defect + Test together
  const both = ctx.addJob({ tab: 'want', category: '', note: 'both', customer: 'SN', photos: [B64], thumbs: [B64], jsCount: 1,
    nextTab: 'test', alsoDefect: true, defectType: 'designer', telegram: 'yes', testKind: 'sewing' });
  const gb = ctx.updateStatus(both.id, 'got', null, null, null);
  check(gb.pushed.tab === 'test' && gb.pushedDefect.tab === 'defect' && gb.pushedDefect.alsoTab === 'test' && gb.pushedDefect.telegram === '',
    'Test + Defect together works (the Defect job carries no test details)');

  // ✏️ edit
  const ph = id => ctx.getAllData().jobs.test.concat(ctx.getAllData().jobs.want).find(j => j.id === id).photoIds.map(x => ({ id: x }));
  const e1 = ctx.editJob(t.id, { note: 'front only', category: '', photos: ph(t.id), jsCount: 1, telegram: 'no', testKind: 'picture', pic: 'Mei' }, PIN);
  check(e1.telegram === 'no' && e1.testKind === 'picture' && e1.pic === 'Mei', 'Edit changes all three');
  const e2 = ctx.editJob(t.id, { note: 'note only', category: '', photos: ph(t.id), jsCount: 1 }, PIN);
  check(e2.telegram === 'no' && e2.testKind === 'picture' && e2.pic === 'Mei', 'an edit that does not mention them keeps them');
  const e3 = ctx.editJob(t.id, { note: 'note only', category: '', photos: ph(t.id), jsCount: 1, pic: '' }, PIN);
  check(e3.pic === '' && e3.telegram === 'no', 'the person in charge can be cleared');
  // editing the CHECK after it pushed corrects the Test job too
  ctx.editJob(c.id, { note: 'check then test', category: '', photos: ph(c.id), jsCount: 1, telegram: 'yes', testKind: 'sewing', pic: 'Ali' }, PIN);
  const pj2 = ctx.getAllData().jobs.test.find(j => j.id === pj.id);
  check(pj2.telegram === 'yes' && pj2.testKind === 'sewing' && pj2.pic === 'Ali', 'editing the check corrects the Test job it already pushed');
  const e5 = ctx.editJob(other.id, { note: 'p', category: '', photos: ctx.getAllData().jobs.postage.find(j => j.id === other.id).photoIds.map(x => ({ id: x })), jsCount: 1, telegram: 'yes' }, PIN);
  check(e5.telegram === '', 'Edit cannot put test details on another board');

  // undo the swipe pulls the Test job back
  const c2 = ctx.addJob({ tab: 'want', category: '', note: 'undo me', customer: 'SN', photos: [B64], thumbs: [B64], jsCount: 1, nextTab: 'test', telegram: 'no', testKind: 'picture' });
  const g2 = ctx.updateStatus(c2.id, 'got', null, null, null);
  const u = ctx.undoSwipe(c2.id);
  check(u.pulledBack === g2.pushed.id && !ctx.getAllData().jobs.test.some(j => j.id === g2.pushed.id), 'Undo swipe removes the Test job it pushed');

  // rows written by the previous version (41 columns) still read
  const old = ctx.addJob({ tab: 'test', category: '', note: 'old row', photos: [B64], thumbs: [B64] });
  sheetData.find(r => r[0] === old.id).length = 41;
  const oj = ctx.getAllData().jobs.test.find(j => j.id === old.id);
  check(oj.telegram === '' && oj.testKind === '' && oj.pic === '', 'a 41-column row reads back with the details empty');
}

console.log('\n== 📸 photos uploaded together: the lock is only released once the write is SAVED ==');
{
  // The lost-photo bug: two photos of one job arrive at the same moment. The
  // second call took the lock while the first one's write was still unsaved,
  // read the old photo list and saved it back over the first photo.
  const env = makeEnv();
  const { ctx, sheetData } = env;
  const j = ctx.addJob({ tab: 'delivery', category: 'bus', note: '3 photos', customer: 'SN', photos: [B64], thumbs: [B64], clientId: 'cRACE' });
  let unsafe = 0, seen = [];
  env.onRelease(isDirty => {
    if (isDirty) unsafe++;
    // what the NEXT request would read the instant it gets the lock
    seen.push(JSON.parse(sheetData.find(r => r[0] === j.id)[4]).filter(Boolean).length + (isDirty ? ' (unsaved)' : ''));
  });
  ctx.addPhotoToJob(j.id, 1, B64, B64);
  ctx.addPhotoToJob(j.id, 2, B64, B64);
  env.onRelease(null);
  check(unsafe === 0, 'addPhotoToJob saves its write BEFORE letting the next upload in');
  check(seen.join() === '2,3', 'the next upload always reads the photo that just landed (' + seen.join(' → ') + ')');
  check(ctx.getJobs('delivery').find(x => x.id === j.id).photoIds.filter(Boolean).length === 3, 'all 3 photos are on the job');

  // the same guarantee for every other write the app makes
  const env2 = makeEnv();
  const c = env2.ctx;
  const a = c.addJob({ tab: 'want', category: '', note: 'a', customer: 'SN', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1, nextTab: 'postage', alsoDefect: true, defectType: 'production' });
  const g = c.updateStatus(a.id, 'got', null, null, null);
  c.updateStatus(g.pushed.id, 'done', B64, B64, null);
  c.updateProof(g.pushed.id, B64, B64);
  c.markSentJnt(g.pushed.id);
  c.reportProblem(g.pushedDefect.id);
  c.editJob(g.pushedDefect.id, { note: 'x', category: '', photos: c.getJobs('defect')[0].photoIds.map(x => ({ id: x })), jsCount: 1 }, PIN);
  c.deleteProof(g.pushed.id);
  c.deleteJob(g.pushed.id, PIN); c.restoreJob(g.pushed.id, PIN);
  c.alsoSendDefect(c.addJob({ tab: 'defect', category: '', note: 'd', photos: [B64, B64], thumbs: [B64, B64], jsCount: 1 }).id, { tab: 'delivery', category: 'bus' });
  c.undoSwipe(a.id);
  c.resetDone(PIN); c.resetAll(PIN); c.undoReset(PIN);
  const l2 = env2.locks();
  check(l2.dirtyReleases === 0, 'post, swipe, proof, edit, report, delete, send-on, undo and reset all save before unlocking (' + l2.unlockCount + ' unlocks, 0 unsafe)');
}

console.log('\n================================');
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
