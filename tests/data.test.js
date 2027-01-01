const test = require('node:test');
const assert = require('node:assert/strict');
const data = require('../src/Data.js');
const alerts = require('../src/AlertsAndPhotos.js');

// Expose Data.js helpers globally so AlertsAndPhotos.js can call them just like Apps Script global scope
Object.assign(global, data);

function installMockServices(initial = {}) {
  const store = { ...initial };
  const sentEmails = [];
  global.PropertiesService = {
    getScriptProperties() {
      return {
        getProperty(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setProperty(k, v) {
          const s = String(v);
          if (s.length > 9216) throw new Error('Property value is too large: ' + k + ' (' + s.length + ' bytes)');
          store[k] = s;
        },
        deleteProperty(k) { delete store[k]; },
        getProperties() { return { ...store }; }
      };
    }
  };
  global.LockService = {
    getScriptLock() {
      return { waitLock() {}, releaseLock() {} };
    }
  };
  global.MailApp = {
    sendEmail(opts) { sentEmails.push(opts); }
  };
  return { store, sentEmails };
}

test('isMedScheduledForDate handles daily, weekly (Sat), days (Mon/Thu), and prn', () => {
  const sat = new Date(2026, 10, 21); // Nov 21, 2026 = Saturday (6)
  const mon = new Date(2026, 10, 23); // Nov 23, 2026 = Monday (1)
  const thu = new Date(2026, 10, 26); // Nov 26, 2026 = Thursday (4)
  const tue = new Date(2026, 10, 24); // Nov 24, 2026 = Tuesday (2)

  assert.equal(data.isMedScheduledForDate({ freq: 'daily' }, mon), true);
  assert.equal(data.isMedScheduledForDate({ freq: 'prn' }, tue), true);

  const weeklySat = { freq: 'weekly', days: [6] };
  assert.equal(data.isMedScheduledForDate(weeklySat, sat), true);
  assert.equal(data.isMedScheduledForDate(weeklySat, mon), false);

  const monThu = { freq: 'days', days: [1, 4] };
  assert.equal(data.isMedScheduledForDate(monThu, mon), true);
  assert.equal(data.isMedScheduledForDate(monThu, thu), true);
  assert.equal(data.isMedScheduledForDate(monThu, tue), false);
});

test('toggleMedDose records and undoes dose timestamps in PropertiesService', () => {
  installMockServices();
  const now = new Date(2026, 10, 23, 8, 5, 0);

  const res1 = data.toggleMedDose('m1', '2026-11-23', now);
  assert.equal(res1.todayLogs.m1.takenAt, '08:05');
  assert.equal(res1.todayLogs.m1.ts, now.getTime());

  const state = data.getAppState(now);
  assert.equal(state.todayKey, '2026-11-23');
  assert.equal(state.todayLogs.m1.takenAt, '08:05');

  const res2 = data.toggleMedDose('m1', '2026-11-23', now);
  assert.equal(res2.todayLogs.m1, undefined);
});

test('saveMed, saveSlot, deleteMed, and undoHistory work with history & notifications', () => {
  installMockServices();
  data.seedExampleData();
  const now = new Date(2026, 10, 23, 10, 0, 0);

  const s1 = data.saveMed({
    person: 'peggy',
    slotId: 'p-am',
    name: 'Example New Med',
    strength: '10 mg',
    dose: '1 tablet',
    freq: 'daily'
  }, now);
  assert.equal(s1.meds.length, 11);
  assert.equal(s1.history.length, 1);
  assert.match(s1.history[0].summary, /Added Peggy: Example New Med/);

  const s2 = data.saveSlot({ id: 'p-am', time: '08:30' }, now);
  const pAm = s2.slots.find((s) => s.id === 'p-am');
  assert.equal(pAm.time, '08:30');

  const added = s1.meds.find((m) => m.name === 'Example New Med');
  const s3 = data.deleteMed(added.id, now);
  assert.equal(s3.meds.length, 10);

  // Undo the delete
  const delHistId = s3.history[0].id;
  const s4 = data.undoHistory(delHistId, now);
  assert.equal(s4.meds.length, 11);
});

test('pruneOldData removes logs, alerts, and history older than 90 days', () => {
  const { store } = installMockServices();
  const now = new Date(2026, 10, 23, 12, 0, 0);
  store[data.STORE_KEYS.LOGS] = JSON.stringify({
    '2026-01-01': { m1: { takenAt: '08:00', ts: 1 } },
    '2026-11-22': { m1: { takenAt: '08:00', ts: 2 } }
  });
  store[data.STORE_KEYS.HISTORY] = JSON.stringify([
    { id: 'old', ts: new Date(2026, 0, 1).getTime(), summary: 'old' },
    { id: 'new', ts: new Date(2026, 10, 22).getTime(), summary: 'new' }
  ]);

  data.pruneOldData(now);
  const logs = JSON.parse(store[data.STORE_KEYS.LOGS]);
  const hist = JSON.parse(store[data.STORE_KEYS.HISTORY]);
  assert.equal(logs['2026-01-01'], undefined);
  assert.ok(logs['2026-11-22']);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].id, 'new');
});

test('quiet hours, Drive folder ID extraction, missed-dose (2h) & 9pm summary work', () => {
  const { sentEmails } = installMockServices();
  data.seedExampleData();
  data.saveConfig({ alertEmail: 'test@example.com', quietStart: '21:00', quietEnd: '08:00', missedDelayMin: 120, dailySummaryTime: '21:00', soundType: 'none', meetUrlMatt: 'https://meet.google.com/aaa', meetUrlLaura: 'https://meet.google.com/bbb' });

  // Test clearPersonLogs clears only that person's logs
  data.toggleMedDose('m1', '2026-11-23', new Date(2026, 10, 23, 7, 5, 0)); // gene
  data.toggleMedDose('m6', '2026-11-23', new Date(2026, 10, 23, 8, 5, 0)); // peggy
  const afterClear = data.clearPersonLogs('gene', '2026-11-23', new Date(2026, 10, 23, 8, 6, 0));
  assert.equal(afterClear.todayLogs.m1, undefined);
  assert.ok(afterClear.todayLogs.m6);
  // Reset for missed-dose check
  data.clearPersonLogs('peggy', '2026-11-23', new Date(2026, 10, 23, 8, 7, 0));

  assert.equal(alerts.isInQuietHours_(new Date(2026, 10, 23, 22, 0, 0), '21:00', '08:00'), true);
  assert.equal(alerts.isInQuietHours_(new Date(2026, 10, 23, 7, 30, 0), '21:00', '08:00'), true);
  assert.equal(alerts.isInQuietHours_(new Date(2026, 10, 23, 10, 30, 0), '21:00', '08:00'), false);
  assert.equal(alerts.extractDriveFolderId_('https://drive.google.com/drive/folders/1AbC_xyz-99?usp=sharing'), '1AbC_xyz-99');

  // At 10:30 am, 08:00 Morning slot is 2.5h overdue -> sends missed-dose emails (no duplicates on second run)
  alerts.runScheduledChecks(new Date(2026, 10, 23, 10, 30, 0));
  const missedCount = sentEmails.length;
  assert.ok(missedCount >= 1);
  alerts.runScheduledChecks(new Date(2026, 10, 23, 10, 45, 0));
  assert.equal(sentEmails.length, missedCount);

  // At 9:05 pm (inside quiet hours, >= dailySummaryHour 21) -> sends 1 daily summary email
  alerts.runScheduledChecks(new Date(2026, 10, 23, 21, 5, 0));
  assert.equal(sentEmails.length, missedCount + 1);
  assert.match(sentEmails[sentEmails.length - 1].subject, /Daily Summary/);
});

test('saveTodos, saveNotes, and markVideoWatched persist in PropertiesService', () => {
  installMockServices();
  data.saveTodos([{ text: 'Tue, Dec 1 · NLT 10:00 — Mail gifts (Gene)', done: false }]);
  data.saveNotes([{ text: 'Call pharmacy', date: 'Nov 24' }]);
  const watched = data.markVideoWatched('vid_123');
  assert.deepEqual(watched, ['vid_123']);

  const st = data.getAppState(new Date(2026, 10, 24, 12, 0, 0));
  assert.equal(st.todos.length, 1);
  assert.equal(st.notes.length, 1);
});

test('Code.js dispatchApi_ routes whitelisted actions and rejects unknown actions', () => {
  installMockServices();
  const code = require('../src/Code.js');
  const st = code.dispatchApi_('apiGetState', []);
  assert.ok(Array.isArray(st.meds));
  assert.throws(() => code.dispatchApi_('unknownAction', []), /Unknown action/);
});

test('sharded logs, alerts, and history stay under 9KB limit and prune cleanly', () => {
  const { store } = installMockServices();
  data.seedExampleData();
  const base = new Date(2026, 7, 1, 9, 0, 0); // Aug 1, 2026

  // Simulate 100 days of logs across 10 meds
  for (let d = 0; d < 100; d++) {
    const dt = new Date(base.getTime() + d * 86400000);
    const dk = data.formatDateKey_(dt);
    for (let m = 1; m <= 10; m++) {
      data.toggleMedDose('m' + m, dk, dt);
    }
  }

  // Simulate 30 med edits (would have crashed 9KB limit before sharding)
  for (let i = 0; i < 30; i++) {
    data.saveSlot({ id: 'p-am', time: i % 2 === 0 ? '08:05' : '08:10' }, new Date(base.getTime() + 99 * 86400000));
  }

  // Every property key must be < 9KB
  Object.keys(store).forEach((k) => {
    assert.ok(store[k].length < 9216, `Key ${k} exceeded 9KB (${store[k].length})`);
  });

  // Prune 100 days later -> old sharded log keys removed
  const pruneNow = new Date(base.getTime() + 100 * 86400000);
  data.pruneOldData(pruneNow);
  assert.equal(store[data.LOG_KEY_PREFIX + '2026-08-01'], undefined);
  assert.ok(store[data.LOG_KEY_PREFIX + data.formatDateKey_(new Date(base.getTime() + 99 * 86400000))]);
});

test('saveConfig preserves soundRepeat=0 and photoCycleSec', () => {
  installMockServices();
  const cfg = data.saveConfig({ soundRepeat: 0, photoCycleSec: 8 });
  assert.equal(cfg.soundRepeat, 0);
  assert.equal(cfg.photoCycleSec, 8);
});

test('clean deploy initializes default slots, validates weekly days, honors client dateKey, and caps todos <8KB', () => {
  const { store } = installMockServices();
  // Clean deploy has default slots automatically
  const st0 = data.getAppState('2026-11-28');
  assert.equal(st0.todayKey, '2026-11-28');
  assert.ok(st0.slots.length >= 6);

  // Weekly med with empty days throws
  assert.throws(() => data.saveMed({
    person: 'gene',
    name: 'Weekly Test',
    freq: 'weekly',
    days: []
  }), /at least one day/);

  // Weekly med with multiple days trims to 1 day and auto-assigns first slot
  const st1 = data.saveMed({
    person: 'gene',
    name: 'Weekly Test',
    freq: 'weekly',
    days: [2, 5]
  }, new Date(2026, 10, 28, 9, 0, 0));
  const savedMed = st1.meds.find((m) => m.name === 'Weekly Test');
  assert.deepEqual(savedMed.days, [2]);
  assert.ok(savedMed.slotId);

  // 120 todos capped safely under 9KB
  const bigTodos = [];
  for (let i = 0; i < 120; i++) {
    bigTodos.push({
      desc: 'Long task description item number ' + i + ' with extra text to test 9KB guard',
      dateISO: '2026-11-28',
      timeStr: '10:00 a',
      who: 'Both',
      from: 'Tom',
      done: i % 2 === 0
    });
  }
  const capped = data.saveTodos(bigTodos);
  assert.ok(capped.length < 120);
  assert.ok(store[data.STORE_KEYS.TODOS].length <= 8000);
});

test('markAllVideosSeen stores a compact watermark timestamp for unlimited archive videos', () => {
  const { store } = installMockServices();
  data.markVideoWatched('old_vid_1');
  const now = new Date(2026, 10, 29, 8, 0, 0);
  const res = data.markAllVideosSeen(now.getTime() + 5000, now);
  assert.equal(res.seenBeforeMs, now.getTime() + 5000);
  assert.equal(store[data.STORE_KEYS.VIDEO_SEEN_BEFORE_MS], String(now.getTime() + 5000));
  assert.equal(store[data.STORE_KEYS.WATCHED_VIDEOS], '[]');
});

test('Family Tree Drive APIs list .html files, enforce folder parent security, and dispatch via Code.js', () => {
  installMockServices();
  Object.assign(global, alerts);
  const code = require('../src/Code.js');

  const cfg = data.saveConfig({ treeFolderId: 'https://drive.google.com/drive/folders/TREE_FOLDER_99?usp=sharing' });
  assert.ok(cfg.treeFolderId.includes('TREE_FOLDER_99'));

  const mockFiles = [
    { id: 'f2', name: 'Wattles Side.html', mime: 'text/html', parent: 'TREE_FOLDER_99', body: '<html>Wattles</html>' },
    { id: 'f1', name: 'Borrego Side.htm', mime: 'text/plain', parent: 'TREE_FOLDER_99', body: '<html>Borrego</html>' },
    { id: 'f3', name: 'ignore-photo.jpg', mime: 'image/jpeg', parent: 'TREE_FOLDER_99', body: 'img' },
    { id: 'outside', name: 'Secret.html', mime: 'text/html', parent: 'OTHER_FOLDER', body: 'secret' }
  ];

  global.DriveApp = {
    getFolderById(fid) {
      assert.equal(fid, 'TREE_FOLDER_99');
      const inFolder = mockFiles.filter((f) => f.parent === fid);
      let idx = 0;
      return {
        getFiles() {
          return {
            hasNext() { return idx < inFolder.length; },
            next() {
              const f = inFolder[idx++];
              return {
                getId() { return f.id; },
                getName() { return f.name; },
                getMimeType() { return f.mime; },
                getLastUpdated() { return new Date(2026, 11, 20); }
              };
            }
          };
        }
      };
    },
    getFileById(fileId) {
      const f = mockFiles.find((x) => x.id === fileId);
      if (!f) throw new Error('Not found');
      let pDone = false;
      return {
        getName() { return f.name; },
        getSize() { return f.body.length; },
        getParents() {
          return {
            hasNext() { return !pDone; },
            next() { pDone = true; return { getId() { return f.parent; } }; }
          };
        },
        getBlob() {
          return { getDataAsString() { return f.body; } };
        }
      };
    }
  };

  const trees = code.dispatchApi_('apiGetTrees', []);
  assert.equal(trees.length, 2);
  assert.equal(trees[0].name, 'Borrego Side');
  assert.equal(trees[1].name, 'Wattles Side');

  const okTree = code.dispatchApi_('apiGetTreeHtml', ['f1']);
  assert.equal(okTree.name, 'Borrego Side');
  assert.equal(okTree.html, '<html>Borrego</html>');

  const blocked = code.dispatchApi_('apiGetTreeHtml', ['outside']);
  assert.equal(blocked, null);

  delete global.DriveApp;
});

test('Special Day Greetings compute exact floating holiday dates across years and parse Ravens ET game days', () => {
  installMockServices();
  Object.assign(global, alerts);
  const code = require('../src/Code.js');

  // Mother's Day (2nd Sun in May): 2026-05-10, 2027-05-09, 2028-05-14
  assert.equal(data.computeGreetingDateISO({ rule: 'mothers_day' }, 2026), '2026-05-10');
  assert.equal(data.computeGreetingDateISO({ rule: 'mothers_day' }, 2027), '2027-05-09');
  assert.equal(data.computeGreetingDateISO({ rule: 'mothers_day' }, 2028), '2028-05-14');

  // Father's Day (3rd Sun in June): 2026-06-21, 2027-06-20, 2028-06-18
  assert.equal(data.computeGreetingDateISO({ rule: 'fathers_day' }, 2026), '2026-06-21');
  assert.equal(data.computeGreetingDateISO({ rule: 'fathers_day' }, 2027), '2027-06-20');
  assert.equal(data.computeGreetingDateISO({ rule: 'fathers_day' }, 2028), '2028-06-18');

  // Thanksgiving (4th Thu in Nov): 2026-11-26, 2027-11-25, 2028-11-23
  assert.equal(data.computeGreetingDateISO({ rule: 'thanksgiving' }, 2026), '2026-11-26');
  assert.equal(data.computeGreetingDateISO({ rule: 'thanksgiving' }, 2027), '2027-11-25');
  assert.equal(data.computeGreetingDateISO({ rule: 'thanksgiving' }, 2028), '2028-11-23');

  // Fixed yearly & one-time dates
  assert.equal(data.computeGreetingDateISO({ rule: 'yearly', date: '12/25' }, 2027), '2027-12-25');
  assert.equal(data.computeGreetingDateISO({ rule: 'once', date: '2027-03-14' }, 2027), '2027-03-14');

  // Persist greetings via Code.js dispatchApi_
  const saved = code.dispatchApi_('apiSaveGreetings', [[
    { id: 'g1', rule: 'yearly', date: '12/25', theme: 'holiday', title: 'Merry Christmas!', message: 'Love you!', photoUrl: '' }
  ]]);
  assert.equal(saved.length, 1);
  assert.equal(data.getAppState().greetings[0].title, 'Merry Christmas!');

  // Ravens ESPN UTC -> Eastern Time date & kickoff conversion (including night games & TBD)
  const games = alerts.parseEspnRavensEvents_([
    {
      date: '2026-12-20T18:00Z',
      competitions: [{
        competitors: [
          { homeAway: 'away', team: { abbreviation: 'BAL', displayName: 'Baltimore Ravens' } },
          { homeAway: 'home', team: { abbreviation: 'PIT', displayName: 'Pittsburgh Steelers' } }
        ],
        broadcasts: [{ media: { shortName: 'CBS' } }]
      }]
    },
    {
      date: '2027-01-01T01:15Z', // Thu Dec 31, 2026 at 8:15 PM ET!
      competitions: [{
        competitors: [
          { homeAway: 'away', team: { abbreviation: 'BAL', displayName: 'Baltimore Ravens' } },
          { homeAway: 'home', team: { abbreviation: 'CIN', displayName: 'Cincinnati Bengals' } }
        ],
        broadcasts: [{ media: { shortName: 'Prime Video' } }]
      }]
    },
    {
      date: '2027-01-10T05:00Z', // Midnight ET = Time TBD placeholder
      competitions: [{
        competitors: [
          { homeAway: 'home', team: { abbreviation: 'BAL', displayName: 'Baltimore Ravens' } },
          { homeAway: 'away', team: { abbreviation: 'PIT', displayName: 'Pittsburgh Steelers' } }
        ],
        broadcasts: []
      }]
    }
  ], false);

  assert.equal(games.length, 3);
  assert.deepEqual(games[0], { d: '2026-12-20', opp: 'Pittsburgh Steelers', at: true, t: '1:00 PM', tv: 'CBS', post: false });
  assert.deepEqual(games[1], { d: '2026-12-31', opp: 'Cincinnati Bengals', at: true, t: '8:15 PM', tv: 'Prime Video', post: false });
  assert.deepEqual(games[2], { d: '2027-01-10', opp: 'Pittsburgh Steelers', at: false, t: 'Time TBD', tv: '', post: false });
});

test('Remote Ring Tablet lifecycle: trigger, sanitize Meet room URLs, expire at 90s, and answer/dismiss', () => {
  installMockServices();
  Object.assign(global, data);
  const code = require('../src/Code.js');

  // External non-Meet URLs must be stripped for safety
  assert.equal(data.sanitizeMeetRoomUrl_('https://evil.example.com/room'), '');
  assert.equal(data.sanitizeMeetRoomUrl_('meet.google.com/abc-defg-hij'), 'https://meet.google.com/abc-defg-hij');

  const t0 = new Date('2027-01-01T14:00:00Z');
  const triggered = data.triggerRingTablet({
    caller: 'Tom',
    url: 'meet.google.com/abc-defg-hij',
    email: 'family@example.com'
  }, t0);
  assert.equal(triggered.isActive, true);
  assert.equal(triggered.remainingMs, 90000);
  assert.equal(triggered.ring.caller, 'Tom');
  assert.equal(triggered.ring.url, 'https://meet.google.com/abc-defg-hij');

  // Mid-ring check at +30s
  const mid = data.getActiveRing(new Date(t0.getTime() + 30000));
  assert.equal(mid.isActive, true);
  assert.equal(mid.remainingMs, 60000);

  // Expiry check at +91s
  const expired = data.getActiveRing(new Date(t0.getTime() + 91000));
  assert.equal(expired.isActive, false);
  assert.equal(expired.remainingMs, 0);

  // Answering via RPC dispatchApi_ stops active ring immediately
  const viaRpc = code.dispatchApi_('apiRingTablet', [{ caller: 'Katie', url: 'https://evil.example.com/x' }]);
  assert.equal(viaRpc.isActive, true);
  assert.equal(viaRpc.ring.url, '');
  const answered = code.dispatchApi_('apiRespondRing', [viaRpc.ring.id, 'answered']);
  assert.equal(answered.isActive, false);
  assert.equal(answered.ring.status, 'answered');
});
