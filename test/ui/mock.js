// Simulates the Google Apps Script backend (google.script.run) with realistic latency.
(function () {
  var LAT = 150; // ms simulated server latency
  var PIN = '1234';
  var db = { jobs: [] };
  var uid = 0;

  function requireAdmin(pin) {
    if (String(pin) !== PIN) throw new Error('Admin only — wrong PIN');
  }
  function svg(id) {
    var s = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">' +
      '<rect width="400" height="300" fill="#64748b"/>' +
      '<text x="200" y="150" font-size="28" fill="#fff" text-anchor="middle" font-family="sans-serif">' + id + '</text></svg>';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
  }

  window.__imgRequests = [];
  db.inv = [];
  var STOCK_SECTIONS = [
    { name: 'Fabric', hint: '10 combined rolls = FREE SHIPPING', items: [
      { name: 'Eyelet', target: 10 }, { name: 'Mini Eyelet', target: 10 },
      { name: 'Interlock', target: 5 }, { name: 'RJPK', target: 5 },
      { name: 'Hexagon', target: 5 }, { name: 'Lycra 280', target: 3 },
      { name: 'Polysoft', target: 3 }, { name: 'Ultron', target: 3 },
      { name: 'Mesh', target: 3 }, { name: 'Mini Square', target: 3 }
    ] },
    { name: 'Accessories', hint: '', items: [
      { name: 'Black Loban', target: 3 }, { name: 'White Loban', target: 3 },
      { name: 'Black Collar', target: 3 }, { name: 'White Collar', target: 3 }
    ] },
    { name: 'Ink', hint: 'Ink supplier: FREE DELIVERY · order if below 2', orderIf: 2, items: [
      { name: 'Ink - Red', target: 3 }, { name: 'Ink - Blue', target: 3 },
      { name: 'Ink - Yellow', target: 3 }, { name: 'Ink - Black', target: 3 }
    ] },
    { name: 'Paper', hint: '', items: [
      { name: 'Paper - Sublimation', target: 5 }, { name: 'Jobsheet Paper', target: 5 }
    ] }
  ];
  var api = {
    submitStockTake: function (values, by) {
      if (!values || !values.length) throw new Error('Key in the WHOLE list before submitting');
      var have = {}, good = [];
      values.forEach(function (v) {
        var q = v ? Number(v.qty) : NaN;
        if (!v || !v.item || isNaN(q) || q < 0) return;
        have[v.item] = 1;
        good.push({ item: v.item, qty: q });
      });
      var missing = [];
      STOCK_SECTIONS.forEach(function (sec) {
        sec.items.forEach(function (it) { if (!have[it.name]) missing.push(it.name); });
      });
      if (missing.length) {
        throw new Error('Key in the WHOLE list — ' + missing.length + ' item' + (missing.length > 1 ? 's' : '') +
          ' missing (' + missing.slice(0, 3).join(', ') + (missing.length > 3 ? '…' : '') + ')');
      }
      var ts = Date.now();
      good.forEach(function (g) {
        db.inv.push({ at: ts, item: g.item, qty: g.qty, by: by === 'admin' ? 'admin' : 'staff' });
      });
      return { ok: true, at: ts, saved: good.length };
    },
    getStockTake: function () {
      var latest = {}, lastAt = 0, subs = {};
      db.inv.forEach(function (r) {
        latest[r.item] = { qty: r.qty, at: r.at, by: r.by };
        if (r.at > lastAt) lastAt = r.at;
        var key = String(r.at);
        if (!subs[key]) subs[key] = { by: r.by || '', items: {} };
        subs[key].items[r.item] = 1;
      });
      var names = [];
      STOCK_SECTIONS.forEach(function (sec) { sec.items.forEach(function (it) { names.push(it.name); }); });
      var fullAt = 0, fullBy = '';
      Object.keys(subs).forEach(function (key) {
        var covered = names.every(function (n) { return subs[key].items[n]; });
        if (covered && Number(key) > fullAt) { fullAt = Number(key); fullBy = subs[key].by; }
      });
      return {
        fullAt: fullAt, fullBy: fullBy,
        sections: STOCK_SECTIONS.map(function (sec) {
          return { name: sec.name, hint: sec.hint || '', items: sec.items.map(function (it) {
            var l = latest[it.name];
            return { name: it.name, target: it.target, orderIf: sec.orderIf || it.target,
                     qty: l ? l.qty : '', at: l ? l.at : '', by: l ? l.by : '' };
          }) };
        }),
        lastAt: lastAt
      };
    },
    checkPin: function (pin) { return String(pin) === PIN; },
    getImagesData: function (ids) {
      var out = {};
      ids.slice(0, 8).forEach(function (id) {
        window.__imgRequests.push(id);
        out[id] = id.indexOf('missing') >= 0 ? null : svg(id);
      });
      return out;
    },
    addPhotoToJob: function (id, index, full, thumb) {
      if (!full) throw new Error('Photo required');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      while (j.photoIds.length <= index) j.photoIds.push('');
      while (j.thumbIds.length <= index) j.thumbIds.push('');
      // idempotent like the server: a filled slot is kept, the repeat reports success
      if (j.photoIds[index]) {
        return { id: id, index: index, photoId: j.photoIds[index], thumbId: j.thumbIds[index] || '', duplicate: true };
      }
      j.photoIds[index] = 'ph-' + id + '-' + index;
      j.thumbIds[index] = thumb ? ('th-' + id + '-' + index) : '';
      // a late photo also reaches the job(s) this check already pushed
      var jsN = Number(j.jsCount) || 0;
      [j.nextJobId, (jsN === 0 || index < jsN) ? j.defectJobId : ''].forEach(function (pid) {
        var pj = pid && db.jobs.find(function (x) { return x.id === pid; });
        if (!pj) return;
        while (pj.photoIds.length <= index) pj.photoIds.push('');
        while (pj.thumbIds.length <= index) pj.thumbIds.push('');
        pj.photoIds[index] = j.photoIds[index]; pj.thumbIds[index] = j.thumbIds[index];
      });
      return { id: id, index: index, photoId: j.photoIds[index], thumbId: j.thumbIds[index] };
    },
    getJobs: function (tab) {
      return db.jobs
        .filter(function (j) { return j.tab === tab && j.status !== 'archived' && j.status !== 'deleted'; })
        .slice().reverse()
        .map(function (j) { return JSON.parse(JSON.stringify(j)); });
    },
    getCounts: function () {
      var c = { want: 0, delivery: 0, postage: 0, defect: 0, test: 0 };
      db.jobs.forEach(function (j) { if (j.status === 'pending') c[j.tab]++; });
      return c;
    },
    addJob: function (p) {
      if (!p.photos || !p.photos.length) throw new Error('Photo required');
      if (p.clientId) {
        var dup = db.jobs.find(function (x) { return x.id === p.clientId; });
        if (dup) return JSON.parse(JSON.stringify(dup)); // idempotent retry
      }
      uid++;
      var job = {
        id: p.clientId || ('j' + uid), tab: p.tab, category: p.category || '', note: p.note || '',
        jobName: String(p.jobName || '').trim().slice(0, 80),
        photoIds: p.photos.map(function (_, i) { return 'ph' + uid + '-' + i; }),
        thumbIds: p.photos.map(function (_, i) { return (p.thumbs && p.thumbs[i]) ? ('th' + uid + '-' + i) : ''; }),
        status: 'pending', createdAt: Date.now(), doneAt: '',
        proofPhotoId: '', proofThumbId: '',
        dueAt: p.dueAt || '', pinnedAt: '', jsCount: p.jsCount || 0,
        customer: (p.customer || '').trim() || 'Unassigned',
        folderId: 'fold-' + (uid),
        nextTab: (p.tab === 'want' && (p.nextTab === 'delivery' || p.nextTab === 'postage' || p.nextTab === 'test')) ? p.nextTab : '',
        nextCategory: p.nextCategory || '', nextDueAt: p.nextDueAt || '', nextJobId: '',
        alsoDefect: p.tab === 'want' && !!p.alsoDefect, defectJobId: '',
        defectType: (p.tab === 'defect' || (p.tab === 'want' && !!p.alsoDefect)) &&
          (p.defectType === 'designer' || p.defectType === 'production') ? p.defectType : '',
        telegram: isTestP(p) && (p.telegram === 'yes' || p.telegram === 'no') ? p.telegram : '',
        testKind: isTestP(p) && (p.testKind === 'sewing' || p.testKind === 'picture') ? p.testKind : '',
        pic: isTestP(p) ? String(p.pic || '').replace(/\s+/g, ' ').trim().slice(0, 40) : '',
        problem: '', problemAt: '', printedAt: '', printPhotoId: '', printThumbId: '',
        deliveredAt: '', deliveredPhotoId: '', deliveredThumbId: '', problemNote: '', deliveredVia: '', deliveredBy: '', sentAt: '', probLog: []
      };
      db.jobs.push(job);
      return JSON.parse(JSON.stringify(job));
    },
    getInitData: function (tab) {
      return { jobs: api.getJobs(tab), counts: api.getCounts() };
    },
    getAllData: function () {
      return {
        jobs: { want: api.getJobs('want'), delivery: api.getJobs('delivery'), postage: api.getJobs('postage'), defect: api.getJobs('defect'), test: api.getJobs('test') },
        counts: api.getCounts(),
        invLastAt: db.inv.reduce(function (m, r) { return Math.max(m, Number(r.at) || 0); }, 0),
        defectMonth: (function () { // every PRODUCTION defect recorded this month, archived too; not deleted, not designer
          var now = new Date();
          var from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
          var to = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
          return {
            count: db.jobs.filter(function (j) {
              return j.tab === 'defect' && j.status !== 'deleted' && j.defectType !== 'designer' &&
                (j.defectType || !j.fromCheck) && j.createdAt >= from && j.createdAt < to;
            }).length,
            target: db.defectTarget || 0, month: now.getMonth(), year: now.getFullYear()
          };
        })()
      };
    },
    setDefectTarget: function (n, pin) {
      requireAdmin(pin);
      n = Math.floor(Number(n));
      if (!(n >= 0 && n <= 9999)) throw new Error('Type a number from 0 to 9999');
      db.defectTarget = n;
      return { target: n };
    },
    alsoSendDefect: function (id, p) {
      p = p || {};
      if (p.tab !== 'delivery' && p.tab !== 'postage') throw new Error('Choose Delivery or Postage');
      var cat = '';
      if (p.tab === 'delivery') {
        cat = String(p.category || '');
        if (cat !== 'lalamove' && cat !== 'bus' && cat !== 'pickup') throw new Error('Choose delivery method first');
      }
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.tab !== 'defect') throw new Error('Only a Defect job can be sent on');
      if (j.status === 'deleted') throw new Error('This job was deleted');
      var sentId = j.alsoJobId || '';
      if (!sentId && j.fromCheck) {
        var chk = db.jobs.find(function (x) { return x.defectJobId === id && x.nextJobId; });
        if (chk) sentId = chk.nextJobId;
      }
      var ex = sentId && db.jobs.find(function (x) { return x.id === sentId; });
      if (ex && ex.status !== 'deleted') {
        j.alsoTab = ex.tab; j.alsoJobId = ex.id;
        return JSON.parse(JSON.stringify({ job: ex, defect: j, already: true }));
      }
      var wb = p.tab === 'postage' ? (p.photos || []).filter(Boolean) : [];
      var jsN = Number(j.jsCount) || 0, jP = [], jT = [];
      for (var i = 0; i < j.photoIds.length && (jsN === 0 || i < jsN); i++) {
        if (!j.photoIds[i]) continue;
        jP.push(j.photoIds[i]); jT.push(j.thumbIds[i] || '');
      }
      if (!jP.length && !wb.length) throw new Error('This job has no jobsheet photo to send');
      if (jP.length + wb.length > 6) throw new Error('Max 6 photos per job');
      uid++;
      var u = uid;
      var nj = {
        id: p.clientId || ('j' + u), tab: p.tab, category: cat, note: j.note, jobName: j.jobName || '',
        photoIds: jP.concat(wb.map(function (_, k) { return 'wb' + u + '-' + k; })),
        thumbIds: jT.concat(wb.map(function (_, k) { return 'wbt' + u + '-' + k; })),
        status: 'pending', createdAt: Date.now(), doneAt: '', proofPhotoId: '', proofThumbId: '',
        dueAt: p.dueAt ? Number(p.dueAt) : '', pinnedAt: '', jsCount: p.tab === 'postage' ? jP.length : 0,
        customer: j.customer, folderId: j.folderId, fromCheck: !!j.fromCheck,
        nextTab: '', nextCategory: '', nextDueAt: '', nextJobId: '', alsoDefect: false, defectJobId: '', defectType: '',
        problem: '', problemAt: '', printedAt: '', printPhotoId: '', printThumbId: '',
        deliveredAt: '', deliveredPhotoId: '', deliveredThumbId: '', problemNote: '', deliveredVia: '', deliveredBy: '',
        sentAt: '', probLog: [], alsoTab: '', alsoJobId: ''
      };
      db.jobs.push(nj);
      j.alsoTab = p.tab; j.alsoJobId = nj.id;
      return JSON.parse(JSON.stringify({ job: nj, defect: j, already: false }));
    },
    editJob: function (id, ch, pin) {
      requireAdmin(pin);
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      ch.photos = (ch.photos || []).filter(function (p) { return p && (p.b64 || p.id); });
      if (!ch.photos.length) throw new Error('Photo required');
      j.note = ch.note || ''; j.category = ch.category || '';
      if (ch.jobName !== undefined) j.jobName = String(ch.jobName || '').trim().slice(0, 80);
      if (j.tab === 'test' || (j.tab === 'want' && j.nextTab === 'test')) {
        if (ch.telegram !== undefined) j.telegram = (ch.telegram === 'yes' || ch.telegram === 'no') ? ch.telegram : '';
        if (ch.testKind !== undefined) j.testKind = (ch.testKind === 'sewing' || ch.testKind === 'picture') ? ch.testKind : '';
        if (ch.pic !== undefined) j.pic = String(ch.pic || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        var tj2 = j.tab === 'want' && j.nextJobId && db.jobs.find(function (x) { return x.id === j.nextJobId; });
        if (tj2) { tj2.telegram = j.telegram; tj2.testKind = j.testKind; tj2.pic = j.pic; }
      }
      if (ch.defectType !== undefined && (j.tab === 'defect' || j.alsoDefect)) {
        j.defectType = (ch.defectType === 'designer' || ch.defectType === 'production') ? ch.defectType : '';
        var dj2 = j.tab === 'want' && j.defectJobId && db.jobs.find(function (x) { return x.id === j.defectJobId; });
        if (dj2) dj2.defectType = j.defectType;
      }
      if (ch.dueAt !== undefined) {
        if (j.tab === 'want' && j.nextTab) {
          j.nextDueAt = ch.dueAt || '';
          j.dueAt = '';
          var pj2 = j.nextJobId && db.jobs.find(function (x) { return x.id === j.nextJobId; });
          if (pj2) pj2.dueAt = ch.dueAt || '';
        } else j.dueAt = ch.dueAt || '';
      }
      j.jsCount = ch.jsCount || 0;
      if (ch.customer !== undefined) j.customer = (ch.customer || '').trim() || 'Unassigned';
      j.photoIds = ch.photos.map(function (p, i) { return p.b64 ? ('phnew-' + id + '-' + i) : p.id; });
      j.thumbIds = ch.photos.map(function (p, i) { return p.b64 ? ('thnew-' + id + '-' + i) : (p.thumbId || ''); });
      return JSON.parse(JSON.stringify(j));
    },
    searchHistory: function (q, pin, tab, category) {
      q = String(q || '').toLowerCase().trim();
      var all = db.jobs.slice().reverse().filter(function (j) {
        if (!j.proofPhotoId) return false; // evidence = has a proof photo
        if (j.status === 'deleted') return false;
        if (tab && j.tab !== tab) return false;
        if (category && j.category !== category) return false;
        if (!q) return true;
        return (j.note + ' ' + (j.jobName || '') + ' ' + (j.customer || '') + ' ' + j.category + ' ' + j.tab).toLowerCase().indexOf(q) >= 0;
      });
      all.sort(function (a, b) {
        var oa = (a.deliveredAt || a.sentAt) ? 1 : 0;
        var ob = (b.deliveredAt || b.sentAt) ? 1 : 0;
        if (oa !== ob) return ob - oa;
        var ka = Math.max(Number(a.sentAt || 0), Number(a.deliveredAt || 0), Number(a.doneAt || 0), Number(a.createdAt || 0));
        var kb = Math.max(Number(b.sentAt || 0), Number(b.deliveredAt || 0), Number(b.doneAt || 0), Number(b.createdAt || 0));
        return kb - ka;
      });
      return { results: JSON.parse(JSON.stringify(all.slice(0, 100))), total: all.length, driveFolderId: 'MASTERFOLD' };
    },
    getPerformance: function (pin) {
      requireAdmin(pin);
      var now = new Date();
      function ymd(ts) {
        var d = new Date(Number(ts));
        return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
      }
      var days = [], idx = {};
      for (var k = 13; k >= 0; k--) {
        var ds = new Date(now.getFullYear(), now.getMonth(), now.getDate() - k).getTime();
        var de = new Date(now.getFullYear(), now.getMonth(), now.getDate() - k + 1).getTime() - 1;
        idx[ymd(ds)] = days.length;
        days.push({ ymd: ymd(ds), at: ds, end: de, posted: 0, load: 0, done: 0, left: 0, out: 0 });
      }
      var winStart = days[0].at, startBacklog = 0;
      db.jobs.forEach(function (j) {
        if (j.tab === 'want') return;
        var createdAt = Number(j.createdAt || 0);
        var doneAt = j.proofPhotoId ? Number(j.doneAt || 0) : 0;
        var deliveredAt = Number(j.deliveredAt || 0), sentAt = Number(j.sentAt || 0);
        if (!createdAt) return;
        if (idx[ymd(createdAt)] != null) days[idx[ymd(createdAt)]].posted++;
        if (doneAt && idx[ymd(doneAt)] != null) days[idx[ymd(doneAt)]].done++;
        if (deliveredAt && idx[ymd(deliveredAt)] != null) days[idx[ymd(deliveredAt)]].out++;
        if (sentAt && idx[ymd(sentAt)] != null) days[idx[ymd(sentAt)]].out++;
        var ghost = (j.status === 'archived' && !doneAt);
        if (ghost) return;
        if (createdAt < winStart && (!doneAt || doneAt >= winStart)) startBacklog++;
        for (var k2 = 0; k2 < days.length; k2++) {
          if (createdAt > days[k2].end) continue;
          if (doneAt && doneAt < days[k2].at) continue;
          days[k2].load++;
          if (!doneAt || doneAt > days[k2].end) days[k2].left++;
        }
      });
      days.forEach(function (d) { delete d.end; });
      days.reverse();
      return { days: JSON.parse(JSON.stringify(days)), startBacklog: startBacklog };
    },
    undoSwipe: function (id) {
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.status !== 'got' && j.status !== 'notseen') throw new Error('Nothing to undo');
      j.status = 'pending'; j.doneAt = ''; j.pinnedAt = Date.now();
      var pulledBack = '';
      if (j.nextJobId) {
        var idx = db.jobs.findIndex(function (x) { return x.id === j.nextJobId && x.status === 'pending'; });
        if (idx >= 0) { db.jobs.splice(idx, 1); pulledBack = j.nextJobId; }
        j.nextJobId = '';
      }
      var pulledBackDefect = '';
      if (j.defectJobId) {
        var didx = db.jobs.findIndex(function (x) { return x.id === j.defectJobId && x.status === 'pending'; });
        if (didx >= 0) { db.jobs.splice(didx, 1); pulledBackDefect = j.defectJobId; }
        j.defectJobId = '';
      }
      return { id: id, status: 'pending', pinnedAt: j.pinnedAt, pulledBack: pulledBack, pulledBackDefect: pulledBackDefect };
    },
    askAgain: function (id, pin) {
      requireAdmin(pin);
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      j.status = 'pending'; j.doneAt = ''; j.pinnedAt = Date.now();
      return { id: id, status: 'pending', pinnedAt: j.pinnedAt };
    },
    resetDone: function (pin) {
      requireAdmin(pin);
      var archived = 0, carried = 0, snap = {};
      db.jobs.forEach(function (j) {
        if (j.status === 'archived' || j.status === 'deleted') return;
        var finished = (j.tab === 'want' && j.status === 'got') ||
          (j.status === 'done' && (j.tab === 'defect' || j.tab === 'test' ||
            (j.tab === 'delivery' && j.deliveredAt) ||
            (j.tab === 'postage' && j.sentAt)));
        if (finished) {
          snap[j.id] = j.status; j.status = 'archived'; archived++;
        } else carried++;
      });
      if (archived > 0) db.lastReset = snap;
      return { ok: true, archived: archived, carried: carried };
    },
    undoReset: function (pin) {
      requireAdmin(pin);
      if (!db.lastReset) throw new Error('Nothing to undo');
      var restored = 0;
      db.jobs.forEach(function (j) {
        if (db.lastReset[j.id] && j.status === 'archived') { j.status = db.lastReset[j.id]; restored++; }
      });
      db.lastReset = null;
      return { ok: true, restored: restored };
    },
    updateProof: function (id, proof, proofThumb) {
      if (!proof) throw new Error('Proof photo required');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      j.proofPhotoId = 'reproof-' + id;
      j.proofThumbId = proofThumb ? ('reproofth-' + id) : '';
      j.proofOrigId = '';
      return { id: id, proofPhotoId: j.proofPhotoId, proofThumbId: j.proofThumbId };
    },
    saveProofOriginal: function (id, b64, mime) {
      if (!b64) throw new Error('Photo required');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.tab !== 'test') throw new Error('Full-quality photos are for Test prints only');
      if (!j.proofPhotoId) throw new Error('This job has no proof photo');
      uid++;
      j.proofOrigId = 'orig' + uid;
      db.origs = db.origs || {};
      db.origs[j.proofOrigId] = { bytes: Math.floor(String(b64).length * 3 / 4), mime: mime || 'image/jpeg' };
      return { id: id, proofOrigId: j.proofOrigId };
    },
    deleteProof: function (id) {
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      j.status = 'pending'; j.doneAt = ''; j.proofPhotoId = ''; j.proofThumbId = ''; j.proofOrigId = '';
      j.deliveredAt = ''; j.deliveredPhotoId = ''; j.deliveredThumbId = ''; j.deliveredVia = ''; j.deliveredBy = ''; j.sentAt = '';
      return { id: id, status: 'pending' };
    },
    resetAll: function (pin) {
      requireAdmin(pin);
      var n = 0, snap = {};
      db.jobs.forEach(function (j) {
        if (j.status !== 'archived' && j.status !== 'deleted') { snap[j.id] = j.status; j.status = 'archived'; n++; }
      });
      if (n > 0) db.lastReset = snap;
      return { ok: true, archived: n };
    },
    deleteJob: function (id, pin) {
      requireAdmin(pin);
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.status !== 'deleted') {
        j.probLog = j.probLog || [];
        j.probLog.push({ k: 'delete', at: Date.now(), prev: j.status });
        j.status = 'deleted';
      }
      return { ok: true, id: id };
    },
    restoreJob: function (id, pin) {
      requireAdmin(pin);
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.status !== 'deleted') throw new Error('Job is not deleted');
      var prev = 'pending';
      for (var i = (j.probLog || []).length - 1; i >= 0; i--) {
        if (j.probLog[i].k === 'delete') { prev = j.probLog[i].prev || 'pending'; break; }
      }
      j.status = prev;
      j.probLog.push({ k: 'restore', at: Date.now() });
      return { ok: true, id: id, status: prev };
    },
    getDeletedJobs: function (pin) {
      requireAdmin(pin);
      var out = db.jobs.filter(function (j) { return j.status === 'deleted'; })
        .map(function (j) {
          var c = JSON.parse(JSON.stringify(j));
          c.deletedAt = 0;
          for (var i = (j.probLog || []).length - 1; i >= 0; i--) {
            if (j.probLog[i].k === 'delete') { c.deletedAt = j.probLog[i].at || 0; break; }
          }
          return c;
        });
      out.sort(function (a, b) { return (b.deletedAt || 0) - (a.deletedAt || 0); });
      return { results: out.slice(0, 100) };
    },
    reportStickerNoJob: function (payload) {
      var photos = (payload && payload.photos) || (payload && payload.photo ? [payload.photo] : []);
      var thumbs = (payload && payload.thumbs) || (payload && payload.thumb ? [payload.thumb] : []);
      if (!photos.length) throw new Error('Sticker photo required');
      var job = api.addJob({ tab: 'postage', category: '', note: String((payload && payload.note) || ''),
        jobName: String((payload && payload.jobName) || ''),
        customer: String((payload && payload.customer) || ''), clientId: payload && payload.clientId,
        photos: photos, thumbs: thumbs, dueAt: (payload && payload.dueAt) || '', jsCount: 0 });
      if (job.problem) return job; // repeat of a report that already landed
      var r = api.reportProblem(job.id, 'nojob');
      job.problem = r.problem; job.problemAt = r.problemAt; job.probLog = r.probLog;
      return job;
    },
    reportProblem: function (id, kind, text) {
      var mark = kind === 'sticker' ? 'nosticker' : kind === 'nojob' ? 'nojob' : kind === 'custom' ? 'custom' : 'reported';
      text = String(text || '').trim().slice(0, 300);
      if (mark === 'custom' && !text) throw new Error('Type the problem first');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (mark !== 'custom' && j.tab !== 'delivery' && j.tab !== 'postage' && j.tab !== 'defect' && j.tab !== 'test') throw new Error('Only Delivery/Postage/Defect/Test jobs can be reported');
      if (mark === 'nosticker' && j.tab !== 'postage') throw new Error('No-sticker reports are for Postage jobs');
      if (mark === 'nojob' && j.tab !== 'postage') throw new Error('Got-sticker-no-job reports are for Postage jobs');
      if (j.problem === mark) return { id: id, problem: mark, problemAt: j.problemAt, probLog: j.probLog || [] };
      j.problem = mark; j.problemAt = Date.now(); j.printedAt = '';
      j.probLog = (j.probLog || []).concat([{ k: 'report', kind: mark, at: j.problemAt, text: text }]);
      return { id: id, problem: mark, problemAt: j.problemAt, probLog: JSON.parse(JSON.stringify(j.probLog)) };
    },
    solveProblem: function (id, photo, thumb) {
      if (!photo) throw new Error('Printing photo required');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      var isProblem = j.problem === 'reported' || j.problem === 'nosticker' || j.problem === 'nojob' ||
        j.problem === 'custom' || (j.tab === 'want' && j.status === 'notseen');
      if (!isProblem) throw new Error('This job is not on the Problem page');
      var wasNojob = j.problem === 'nojob';
      j.problem = 'printed'; j.printedAt = Date.now();
      j.printPhotoId = 'print-' + id + '-' + Date.now();
      j.printThumbId = thumb ? ('printth-' + id + '-' + Date.now()) : '';
      j.probLog = (j.probLog || []).concat([
        { k: 'solve', at: j.printedAt, photoId: j.printPhotoId, thumbId: j.printThumbId, note: j.problemNote || '' }]);
      var attached = false;
      if (wasNojob && j.tab === 'postage') {
        j.photoIds.unshift(j.printPhotoId);
        j.thumbIds.unshift(j.printThumbId);
        j.jsCount = (Number(j.jsCount) || 0) + 1;
        attached = true;
      }
      j.problemNote = '';
      return { id: id, problem: 'printed', printedAt: j.printedAt, printPhotoId: j.printPhotoId, printThumbId: j.printThumbId,
               probLog: JSON.parse(JSON.stringify(j.probLog)), attachedJobsheet: attached,
               photoIds: j.photoIds.slice(), thumbIds: j.thumbIds.slice(), jsCount: j.jsCount };
    },
    editProblemReport: function (id, text) {
      text = String(text || '').trim().slice(0, 300);
      if (!text) throw new Error('Type the problem first');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.problem !== 'custom') throw new Error('Only a typed problem can be edited');
      var log = j.probLog || [];
      for (var i = log.length - 1; i >= 0; i--) {
        if (log[i].k === 'report' && log[i].kind === 'custom') { log[i].text = text; break; }
      }
      return { id: id, text: text, probLog: JSON.parse(JSON.stringify(log)) };
    },
    deleteProblemReport: function (id) {
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      var mark = j.problem;
      if (mark !== 'custom' && mark !== 'reported' && mark !== 'nosticker' && mark !== 'nojob') {
        throw new Error('No active report to delete');
      }
      var log = j.probLog || [];
      for (var i2 = log.length - 1; i2 >= 0; i2--) {
        if (log[i2].k === 'report' && log[i2].kind === mark) { log.splice(i2, 1); break; }
      }
      j.problem = log.some(function (e) { return e.k === 'solve'; }) ? 'printed' : '';
      j.problemAt = '';
      return { id: id, problem: j.problem, probLog: JSON.parse(JSON.stringify(log)) };
    },
    deleteSolve: function (id) {
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      var log = j.probLog || [];
      if (j.problem !== 'printed' || !log.length || log[log.length - 1].k !== 'solve') {
        throw new Error('No solved photo to delete');
      }
      var ev = log.pop();
      var pi = ev.photoId ? j.photoIds.indexOf(ev.photoId) : -1;
      if (pi >= 0 && pi < (Number(j.jsCount) || 0)) {
        j.photoIds.splice(pi, 1);
        if (j.thumbIds.length > pi) j.thumbIds.splice(pi, 1);
        j.jsCount--;
      }
      var lastReport = null, prevSolve = null;
      for (var i3 = log.length - 1; i3 >= 0; i3--) {
        if (!lastReport && log[i3].k === 'report') lastReport = log[i3];
        if (!prevSolve && log[i3].k === 'solve') prevSolve = log[i3];
      }
      j.problem = lastReport ? lastReport.kind : '';
      j.problemAt = lastReport ? lastReport.at : '';
      j.printedAt = prevSolve ? prevSolve.at : '';
      j.printPhotoId = prevSolve ? (prevSolve.photoId || '') : '';
      j.printThumbId = prevSolve ? (prevSolve.thumbId || '') : '';
      if (ev.note) j.problemNote = ev.note;
      return { id: id, problem: j.problem, problemAt: j.problemAt, printedAt: j.printedAt,
               probLog: JSON.parse(JSON.stringify(log)), photoIds: j.photoIds.slice(),
               thumbIds: j.thumbIds.slice(), jsCount: j.jsCount };
    },
    setProblemNote: function (id, text) {
      text = String(text || '').slice(0, 300);
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      var isProblem = j.problem === 'reported' || j.problem === 'nosticker' || j.problem === 'nojob' ||
        j.problem === 'custom' || (j.tab === 'want' && j.status === 'notseen');
      if (!isProblem) throw new Error('This job is not on the Problem page');
      j.problemNote = text;
      return { id: id, problemNote: text };
    },
    markSentJnt: function (id) {
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.tab !== 'postage') throw new Error('Sent-to-J&T is for Postage jobs');
      if (j.status !== 'done') throw new Error('Finish the parcel first (Done + proof), then mark Sent');
      j.sentAt = Date.now();
      return { id: id, sentAt: j.sentAt };
    },
    undoSentJnt: function (id) {
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      j.sentAt = '';
      return { id: id, sentAt: '' };
    },
    markDelivered: function (id, via, by) {
      var VIAS = { lalamove: 1, bus: 1, pickup: 1, personal: 1 };
      if (!VIAS[via]) throw new Error('Choose HOW it was delivered');
      if (by !== 'ZH' && by !== 'Bob') throw new Error('Choose who delivered — Bos (ZH) or Bob');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.tab !== 'delivery') throw new Error('Delivered confirmation is for Delivery jobs');
      if (j.status !== 'done') throw new Error('Finish the job first (Done + proof), then confirm delivered');
      j.deliveredAt = Date.now(); j.deliveredVia = via; j.deliveredBy = by;
      return { id: id, deliveredAt: j.deliveredAt, deliveredVia: via, deliveredBy: by };
    },
    removeDelivered: function (id) {
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      j.deliveredAt = ''; j.deliveredPhotoId = ''; j.deliveredThumbId = ''; j.deliveredVia = ''; j.deliveredBy = '';
      return { id: id, deliveredAt: '' };
    },
    sentBus: function (id, proof, proofThumb) {
      if (!proof) throw new Error('Proof photo required');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (j.tab === 'delivery' && j.category === 'bus' && j.status === 'done' && j.proofPhotoId) {
        return { id: id, tab: 'delivery', category: 'bus', status: 'done', doneAt: j.doneAt,
                 proofPhotoId: j.proofPhotoId, proofThumbId: j.proofThumbId, duplicate: true };
      }
      if (j.tab !== 'postage') throw new Error('Only a postage job can be marked Sent bus');
      j.tab = 'delivery'; j.category = 'bus'; j.status = 'done'; j.doneAt = Date.now();
      j.proofPhotoId = 'proof-' + id;
      j.proofThumbId = proofThumb ? ('proofth-' + id) : '';
      return { id: id, tab: 'delivery', category: 'bus', status: 'done', doneAt: j.doneAt,
               proofPhotoId: j.proofPhotoId, proofThumbId: j.proofThumbId };
    },
    updateStatus: function (id, status, proof, proofThumb, pin) {
      if (status === 'archived') requireAdmin(pin);
      if (status === 'done' && !proof) throw new Error('Proof photo required');
      var j = db.jobs.find(function (x) { return x.id === id; });
      if (!j) throw new Error('Job not found');
      if (status === 'done' && j.status === 'done' && j.proofPhotoId) { // repeat of a Done that already landed
        return { id: id, status: 'done', doneAt: j.doneAt, proofPhotoId: j.proofPhotoId,
                 proofThumbId: j.proofThumbId || '', pushed: null, pushedDefect: null, duplicate: true };
      }
      j.status = status;
      if (status !== 'archived') {
        j.doneAt = Date.now();
        if (proof) j.proofPhotoId = 'proof-' + id;
        if (proofThumb) j.proofThumbId = 'proofth-' + id;
      }
      // second destination: a Defect-check job with the JOBSHEET photos only
      var pushedDefect = null;
      if (status === 'got' && j.alsoDefect && !j.defectJobId) {
        uid++;
        var jsN = Number(j.jsCount) || 0;
        var dP = jsN > 0 ? j.photoIds.slice(0, jsN) : j.photoIds.slice();
        var dT = jsN > 0 ? j.thumbIds.slice(0, jsN) : j.thumbIds.slice();
        var dj = {
          id: 'j' + uid, tab: 'defect', category: '', note: j.note, jobName: j.jobName || '', photoIds: dP, thumbIds: dT,
          status: 'pending', createdAt: Date.now(), doneAt: '', proofPhotoId: '', proofThumbId: '',
          dueAt: '', pinnedAt: '', jsCount: dP.length, customer: j.customer, folderId: j.folderId, fromCheck: true,
          nextTab: '', nextCategory: '', nextDueAt: '', nextJobId: '', alsoDefect: false, defectJobId: '',
          defectType: j.defectType || '',
          alsoTab: (j.nextTab && j.nextJobId) ? j.nextTab : '', alsoJobId: (j.nextTab && j.nextJobId) ? j.nextJobId : ''
        };
        db.jobs.push(dj);
        j.defectJobId = dj.id;
        pushedDefect = JSON.parse(JSON.stringify(dj));
      }
      var pushed = null;
      if (status === 'got' && j.nextTab && !j.nextJobId) {
        uid++;
        var pj = {
          id: 'j' + uid, tab: j.nextTab, category: j.nextCategory || '', note: j.note, jobName: j.jobName || '',
          photoIds: j.photoIds.slice(), thumbIds: j.thumbIds.slice(),
          status: 'pending', createdAt: Date.now(), doneAt: '', proofPhotoId: '', proofThumbId: '',
          // the 📄 Jobsheet | 🏷️ Waybill split prepared on the check rides along
          dueAt: j.nextDueAt || '', pinnedAt: '',
          jsCount: (j.nextTab === 'postage' || j.nextTab === 'test') ? (Number(j.jsCount) || 0) : 0,
          customer: j.customer, folderId: j.folderId, fromCheck: true,
          telegram: j.nextTab === 'test' ? (j.telegram || '') : '', testKind: j.nextTab === 'test' ? (j.testKind || '') : '',
          pic: j.nextTab === 'test' ? (j.pic || '') : '',
          nextTab: '', nextCategory: '', nextDueAt: '', nextJobId: ''
        };
        db.jobs.push(pj);
        j.nextJobId = pj.id;
        pushed = JSON.parse(JSON.stringify(pj));
        var sib = j.defectJobId && db.jobs.find(function (x) { return x.id === j.defectJobId; });
        if (sib) { sib.alsoTab = j.nextTab; sib.alsoJobId = pj.id; }
        if (pushedDefect) { pushedDefect.alsoTab = j.nextTab; pushedDefect.alsoJobId = pj.id; }
      }
      return { id: id, status: status, doneAt: j.doneAt, proofPhotoId: j.proofPhotoId || '', proofThumbId: j.proofThumbId || '', pushed: pushed, pushedDefect: pushedDefect };
    }
  };

  function isTestP(p) { return p.tab === 'test' || (p.tab === 'want' && p.nextTab === 'test'); }
  window.__mockdb = db;
  window.__mockapi = api;
  window.__mockcalls = [];

  function makeRunner() {
    var r = { _s: null, _f: null };
    r.withSuccessHandler = function (fn) { r._s = fn; return r; };
    r.withFailureHandler = function (fn) { r._f = fn; return r; };
    Object.keys(api).forEach(function (name) {
      r[name] = function () {
        var args = Array.prototype.slice.call(arguments);
        window.__mockcalls.push({ name: name, at: Date.now() });
        var lat = (window.__mocklat && window.__mocklat[name] != null) ? window.__mocklat[name] : LAT;
        // test hook: window.__mockfail = { addJob: 2 } fails the next 2 calls
        if (window.__mockfail && window.__mockfail[name] > 0) {
          window.__mockfail[name]--;
          setTimeout(function () { if (r._f) r._f(new Error('Network glitch')); }, lat);
          return;
        }
        setTimeout(function () {
          try {
            var res = api[name].apply(null, args);
            if (r._s) r._s(res);
          } catch (e) {
            if (r._f) r._f(e);
          }
        }, lat);
      };
    });
    return r;
  }

  window.google = { script: {} };
  Object.defineProperty(window.google.script, 'run', { get: makeRunner });
})();
