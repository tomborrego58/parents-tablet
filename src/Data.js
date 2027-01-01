/**
 * Data storage, scheduling, edit history (with Undo), settings, and 90-day cleanup
 * for Parents' Tablet. Uses PropertiesService only; no real health data or emails
 * are stored in this file.
 */

var STORE_KEYS = {
  SLOTS: 'pt_slots_v1',
  MEDS: 'pt_meds_v1',
  LOGS: 'pt_logs_v1',
  HISTORY: 'pt_history_v1',
  CONFIG: 'pt_config_v1',
  ALERTS: 'pt_alert_state_v1',
  TODOS: 'pt_todos_v1',
  NOTES: 'pt_notes_v1',
  WATCHED_VIDEOS: 'pt_watched_videos_v1',
  VIDEO_VIEWED_AT: 'pt_video_viewed_v1',
  VIDEO_SEEN_BEFORE_MS: 'pt_video_seen_before_ms',
  GREETINGS: 'pt_greetings_v1',
  RAVENS_CACHE: 'pt_ravens_sched_v1',
  RING: 'pt_ring_v1'
};

var RETENTION_DAYS = 90;
var APP_BUILD_VERSION = 69;

function getDefaultConfig_() {
  return {
    alertEmail: '',
    smsGatewayEmail: '',
    katieEmail: '',
    meetUrlTom: '',
    meetUrlKatie: '',
    meetUrlMatt: '',
    meetUrlLaura: '',
    meetContacts: [],
    driveFolderId: '',
    videoFolderId: '',
    treeFolderId: '',
    doctorName: 'Doctor',
    doctorPhone: '',
    quietStart: '21:00',
    quietEnd: '08:00',
    missedDelayMin: 120,
    soundType: 'chime',
    soundRepeat: 1,
    alarmBanner: 'yes',
    snoozeMin: 10,
    dailySummaryTime: '21:00',
    theme: 'light',
    medFormat: 'qty_first',
    photoCycleSec: 6,
    ravensGreetings: 'yes'
  };
}

function getProps_() {
  return PropertiesService.getScriptProperties();
}

function readJson_(props, key, fallback) {
  var raw = props.getProperty(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function writeJson_(props, key, value) {
  props.setProperty(key, JSON.stringify(value));
}

function clone_(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function formatDateKey_(date) {
  if (typeof Utilities !== 'undefined' && typeof Session !== 'undefined') {
    return Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  var y = date.getFullYear();
  var m = String(date.getMonth() + 1).padStart(2, '0');
  var d = String(date.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

function formatTimeHHMM_(date) {
  if (typeof Utilities !== 'undefined' && typeof Session !== 'undefined') {
    return Utilities.formatDate(date, Session.getScriptTimeZone(), 'HH:mm');
  }
  var h = String(date.getHours()).padStart(2, '0');
  var min = String(date.getMinutes()).padStart(2, '0');
  return h + ':' + min;
}

function makeId_(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
}

/**
 * Returns true if a med is scheduled on the given Date.
 * freq: 'daily' | 'weekly' | 'days' | 'prn'
 * days: array of weekday ints (0=Sun .. 6=Sat)
 */
function isMedScheduledForDate(med, date) {
  if (!med || !med.freq) return false;
  if (med.freq === 'daily') return true;
  if (med.freq === 'prn') return true;
  if (med.freq === 'weekly' || med.freq === 'days') {
    var dow = date.getDay();
    var days = Array.isArray(med.days) ? med.days : [];
    return days.indexOf(dow) !== -1;
  }
  return false;
}

function getConfig_(props) {
  var saved = readJson_(props, STORE_KEYS.CONFIG, {});
  var defaults = getDefaultConfig_();
  var out = {};
  Object.keys(defaults).forEach(function (k) {
    out[k] = (saved[k] !== undefined && saved[k] !== null) ? saved[k] : defaults[k];
  });
  return out;
}

var LOG_KEY_PREFIX = 'pt_log_';
var ALERT_KEY_PREFIX = 'pt_alert_';
var HIST_KEY_PREFIX = 'pt_hist_';
var MAX_HISTORY_ENTRIES = 25;

function readDayLogs_(props, dateKey) {
  var raw = props.getProperty(LOG_KEY_PREFIX + dateKey);
  if (raw) {
    try { return JSON.parse(raw); } catch (e) {}
  }
  var legacy = readJson_(props, STORE_KEYS.LOGS, {});
  return (legacy && legacy[dateKey]) ? legacy[dateKey] : {};
}

function writeDayLogs_(props, dateKey, dayLogs) {
  writeJson_(props, LOG_KEY_PREFIX + dateKey, dayLogs || {});
}

function readDayAlertState_(props, dateKey) {
  var raw = props.getProperty(ALERT_KEY_PREFIX + dateKey);
  if (raw) {
    try { return JSON.parse(raw); } catch (e) {}
  }
  var legacy = readJson_(props, STORE_KEYS.ALERTS, {});
  return (legacy && legacy[dateKey]) ? legacy[dateKey] : { missedSent: {}, summarySent: false };
}

function writeDayAlertState_(props, dateKey, dayAlerts) {
  writeJson_(props, ALERT_KEY_PREFIX + dateKey, dayAlerts || { missedSent: {}, summarySent: false });
}

function deletePropSafe_(props, key) {
  try {
    if (typeof props.deleteProperty === 'function') props.deleteProperty(key);
    else props.setProperty(key, '');
  } catch (e) {}
}

function saveConfig(configInput, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var cur = getConfig_(props);
    var allowed = Object.keys(getDefaultConfig_());
    allowed.forEach(function (k) {
      if (configInput && configInput[k] !== undefined) {
        cur[k] = configInput[k];
      }
    });
    cur.missedDelayMin = Math.max(15, parseInt(cur.missedDelayMin, 10) || 120);
    var parsedRepeat = parseInt(cur.soundRepeat, 10);
    cur.soundRepeat = isNaN(parsedRepeat) ? 1 : Math.max(0, Math.min(5, parsedRepeat));
    cur.snoozeMin = Math.max(1, Math.min(60, parseInt(cur.snoozeMin, 10) || 10));
    cur.photoCycleSec = Math.max(2, Math.min(120, parseInt(cur.photoCycleSec, 10) || 6));
    if (!cur.dailySummaryTime || String(cur.dailySummaryTime).indexOf(':') === -1) {
      cur.dailySummaryTime = '21:00';
    }
    writeJson_(props, STORE_KEYS.CONFIG, cur);
    return cur;
  });
}

function getDefaultSlots_() {
  return [
    { id: 'g-wake', person: 'gene', name: 'Wake up', time: '07:00', waitMinutes: 120 },
    { id: 'g-am', person: 'gene', name: 'Morning', time: '08:00' },
    { id: 'g-din', person: 'gene', name: 'With dinner', time: '18:00' },
    { id: 'g-bed', person: 'gene', name: 'Bedtime', time: '20:30' },
    { id: 'p-am', person: 'peggy', name: 'Morning', time: '08:00' },
    { id: 'p-bed', person: 'peggy', name: 'Bedtime', time: '21:00' }
  ];
}

function readSlotsOrInit_(props) {
  var slots = readJson_(props, STORE_KEYS.SLOTS, null);
  if (Array.isArray(slots) && slots.length > 0) return slots;
  var def = getDefaultSlots_();
  writeJson_(props, STORE_KEYS.SLOTS, def);
  return def;
}

/**
 * Removes logs, alert flags, and history entries older than RETENTION_DAYS (90 days).
 */
function pruneOldData(nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var cutoffMs = now.getTime() - RETENTION_DAYS * 86400000;
    var cutoffKey = formatDateKey_(new Date(cutoffMs));

    var allLogs = readJson_(props, STORE_KEYS.LOGS, {});
    var logsChanged = false;
    Object.keys(allLogs).forEach(function (k) {
      if (k < cutoffKey) {
        delete allLogs[k];
        logsChanged = true;
      }
    });
    if (logsChanged) {
      if (Object.keys(allLogs).length) writeJson_(props, STORE_KEYS.LOGS, allLogs);
      else deletePropSafe_(props, STORE_KEYS.LOGS);
    }

    var alerts = readJson_(props, STORE_KEYS.ALERTS, {});
    var alertsChanged = false;
    Object.keys(alerts).forEach(function (k) {
      if (k < cutoffKey) {
        delete alerts[k];
        alertsChanged = true;
      }
    });
    if (alertsChanged) {
      if (Object.keys(alerts).length) writeJson_(props, STORE_KEYS.ALERTS, alerts);
      else deletePropSafe_(props, STORE_KEYS.ALERTS);
    }

    var history = readJson_(props, STORE_KEYS.HISTORY, []);
    var keepIds = {};
    var filtered = [];
    history.forEach(function (h) {
      if ((h.ts || 0) >= cutoffMs) {
        keepIds[h.id] = true;
        if (h.prevSlots || h.prevMeds) {
          writeJson_(props, HIST_KEY_PREFIX + h.id, { prevSlots: h.prevSlots, prevMeds: h.prevMeds });
        }
        filtered.push({
          id: h.id,
          ts: h.ts,
          dateKey: h.dateKey,
          timeStr: h.timeStr,
          summary: h.summary,
          undone: !!h.undone
        });
      } else if (h && h.id) {
        deletePropSafe_(props, HIST_KEY_PREFIX + h.id);
      }
    });
    if (filtered.length !== history.length) {
      writeJson_(props, STORE_KEYS.HISTORY, filtered);
    }

    if (typeof props.getProperties === 'function') {
      var allProps = props.getProperties() || {};
      Object.keys(allProps).forEach(function (k) {
        if (k.indexOf(LOG_KEY_PREFIX) === 0) {
          var dk = k.slice(LOG_KEY_PREFIX.length);
          if (dk < cutoffKey) deletePropSafe_(props, k);
        } else if (k.indexOf(ALERT_KEY_PREFIX) === 0) {
          var ak = k.slice(ALERT_KEY_PREFIX.length);
          if (ak < cutoffKey) deletePropSafe_(props, k);
        } else if (k.indexOf(HIST_KEY_PREFIX) === 0) {
          var hid = k.slice(HIST_KEY_PREFIX.length);
          if (!keepIds[hid]) deletePropSafe_(props, k);
        }
      });
    }
    return { cutoffKey: cutoffKey };
  });
}

function recordHistoryAndNotify_(props, summary, prevSlots, prevMeds, nowOpt) {
  var now = nowOpt || new Date();
  var cutoffMs = now.getTime() - RETENTION_DAYS * 86400000;
  var rawHistory = readJson_(props, STORE_KEYS.HISTORY, []);
  var history = [];
  rawHistory.forEach(function (h) {
    if ((h.ts || 0) < cutoffMs) {
      if (h && h.id) deletePropSafe_(props, HIST_KEY_PREFIX + h.id);
      return;
    }
    if (h.prevSlots || h.prevMeds) {
      writeJson_(props, HIST_KEY_PREFIX + h.id, { prevSlots: h.prevSlots, prevMeds: h.prevMeds });
    }
    history.push({
      id: h.id,
      ts: h.ts,
      dateKey: h.dateKey,
      timeStr: h.timeStr,
      summary: h.summary,
      undone: !!h.undone
    });
  });

  var newId = makeId_('h');
  writeJson_(props, HIST_KEY_PREFIX + newId, {
    prevSlots: clone_(prevSlots),
    prevMeds: clone_(prevMeds)
  });

  history.unshift({
    id: newId,
    ts: now.getTime(),
    dateKey: formatDateKey_(now),
    timeStr: formatTimeHHMM_(now),
    summary: summary,
    undone: false
  });

  if (history.length > MAX_HISTORY_ENTRIES) {
    var dropped = history.slice(MAX_HISTORY_ENTRIES);
    dropped.forEach(function (d) {
      if (d && d.id) deletePropSafe_(props, HIST_KEY_PREFIX + d.id);
    });
    history = history.slice(0, MAX_HISTORY_ENTRIES);
  }
  writeJson_(props, STORE_KEYS.HISTORY, history);

  var cfg = getConfig_(props);
  if (cfg.alertEmail && typeof sendChangeEmail_ === 'function') {
    sendChangeEmail_(cfg, summary);
  }
  return history;
}

/**
 * Loads current slots, meds, today's tick-off logs, settings, and recent history.
 */
function getAppState(nowOpt, dateKeyOpt) {
  var props = getProps_();
  var explicitKey = '';
  var now = null;
  if (typeof nowOpt === 'string') {
    explicitKey = nowOpt;
    now = new Date();
  } else {
    now = nowOpt || new Date();
    explicitKey = dateKeyOpt || '';
  }
  var todayKey = (/^\d{4}-\d{2}-\d{2}$/.test(explicitKey)) ? explicitKey : formatDateKey_(now);

  var slots = readSlotsOrInit_(props);
  var meds = readJson_(props, STORE_KEYS.MEDS, []);
  var todayLogs = readDayLogs_(props, todayKey);
  var history = readJson_(props, STORE_KEYS.HISTORY, []).map(function (h) {
    return {
      id: h.id,
      dateKey: h.dateKey,
      timeStr: h.timeStr,
      summary: h.summary,
      undone: !!h.undone
    };
  });

  return {
    slots: slots,
    meds: meds,
    todayLogs: todayLogs,
    todayKey: todayKey,
    serverNowMs: now.getTime(),
    appBuildVersion: APP_BUILD_VERSION,
    config: getConfig_(props),
    history: history,
    todos: readJson_(props, STORE_KEYS.TODOS, []),
    notes: readJson_(props, STORE_KEYS.NOTES, []),
    greetings: readGreetingsOrInit_(props),
    ringPayload: getActiveRing(now)
  };
}

function withLock_(fn) {
  var lock = (typeof LockService !== 'undefined') ? LockService.getScriptLock() : null;
  if (lock) lock.waitLock(10000);
  try {
    return fn();
  } finally {
    if (lock) lock.releaseLock();
  }
}

function toggleMedDose(medId, dateKeyOpt, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var dateKey = dateKeyOpt || formatDateKey_(now);
    var dayLogs = readDayLogs_(props, dateKey);

    if (dayLogs[medId]) {
      delete dayLogs[medId];
    } else {
      dayLogs[medId] = {
        takenAt: formatTimeHHMM_(now),
        ts: now.getTime()
      };
    }

    writeDayLogs_(props, dateKey, dayLogs);

    return {
      todayKey: dateKey,
      todayLogs: dayLogs,
      serverNowMs: now.getTime()
    };
  });
}

function clearPersonLogs(person, dateKeyOpt, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var dateKey = dateKeyOpt || formatDateKey_(now);
    var meds = readJson_(props, STORE_KEYS.MEDS, []);
    var dayLogs = readDayLogs_(props, dateKey);

    var personMedIds = {};
    meds.forEach(function (m) {
      if (m.person === person) personMedIds[m.id] = true;
    });
    Object.keys(dayLogs).forEach(function (mid) {
      if (personMedIds[mid]) delete dayLogs[mid];
    });

    writeDayLogs_(props, dateKey, dayLogs);

    return {
      todayKey: dateKey,
      todayLogs: dayLogs,
      serverNowMs: now.getTime()
    };
  });
}

function saveMed(medInput, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var slots = readSlotsOrInit_(props);
    var meds = readJson_(props, STORE_KEYS.MEDS, []);
    var prevMeds = clone_(meds);

    var rawDays = Array.isArray(medInput.days) ? medInput.days.map(Number).filter(function (d) { return d >= 0 && d <= 6; }) : [];
    var freq = medInput.freq || 'daily';
    if (freq === 'weekly' && rawDays.length > 1) rawDays = [rawDays[0]];
    if ((freq === 'weekly' || freq === 'days') && rawDays.length === 0) {
      throw new Error('Please choose at least one day of the week.');
    }
    var pSlots = slots.filter(function (s) { return s.person === (medInput.person === 'peggy' ? 'peggy' : 'gene'); });
    var chosenSlotId = freq === 'prn' ? '' : (medInput.slotId || (pSlots[0] ? pSlots[0].id : ''));

    var clean = {
      id: medInput.id || makeId_('m'),
      person: medInput.person === 'peggy' ? 'peggy' : 'gene',
      slotId: chosenSlotId,
      name: String(medInput.name || '').trim(),
      strength: String(medInput.strength || '').trim(),
      dose: String(medInput.dose || '').trim(),
      note: String(medInput.note || '').trim(),
      warning: String(medInput.warning || '').trim(),
      freq: freq,
      days: rawDays
    };
    if (!clean.name) throw new Error('Medication name is required.');

    var idx = meds.findIndex(function (m) { return m.id === clean.id; });
    var verb = idx >= 0 ? 'Edited' : 'Added';
    if (idx >= 0) {
      meds[idx] = clean;
    } else {
      meds.push(clean);
    }

    writeJson_(props, STORE_KEYS.MEDS, meds);
    var who = clean.person === 'peggy' ? 'Peggy' : 'Gene';
    recordHistoryAndNotify_(props, verb + ' ' + who + ': ' + clean.name, slots, prevMeds, now);
    return getAppState(now);
  });
}

function deleteMed(medId, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var slots = readJson_(props, STORE_KEYS.SLOTS, []);
    var meds = readJson_(props, STORE_KEYS.MEDS, []);
    var prevMeds = clone_(meds);

    var target = meds.find(function (m) { return m.id === medId; });
    if (!target) return getAppState(now);

    meds = meds.filter(function (m) { return m.id !== medId; });
    writeJson_(props, STORE_KEYS.MEDS, meds);

    var who = target.person === 'peggy' ? 'Peggy' : 'Gene';
    recordHistoryAndNotify_(props, 'Deleted ' + who + ': ' + target.name, slots, prevMeds, now);
    return getAppState(now);
  });
}

function saveSlot(slotInput, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var slots = readJson_(props, STORE_KEYS.SLOTS, []);
    var meds = readJson_(props, STORE_KEYS.MEDS, []);
    var prevSlots = clone_(slots);

    var idx = slots.findIndex(function (s) { return s.id === slotInput.id; });
    if (idx < 0) throw new Error('Slot not found.');

    var updated = clone_(slots[idx]);
    if (slotInput.time) updated.time = String(slotInput.time).trim();
    if (slotInput.name) updated.name = String(slotInput.name).trim();
    if (slotInput.note !== undefined) updated.note = String(slotInput.note || '').trim();
    if (slotInput.waitMinutes !== undefined) {
      var wm = parseInt(slotInput.waitMinutes, 10);
      if (wm > 0) updated.waitMinutes = wm;
      else delete updated.waitMinutes;
    }

    slots[idx] = updated;
    writeJson_(props, STORE_KEYS.SLOTS, slots);

    var who = updated.person === 'peggy' ? 'Peggy' : 'Gene';
    recordHistoryAndNotify_(props, 'Updated ' + who + ' slot ' + updated.name + ' to ' + updated.time, prevSlots, meds, now);
    return getAppState(now);
  });
}

function undoHistory(historyId, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var history = readJson_(props, STORE_KEYS.HISTORY, []);
    var entry = history.find(function (h) { return h.id === historyId; });
    if (!entry || entry.undone) return getAppState(now);

    var curSlots = readJson_(props, STORE_KEYS.SLOTS, []);
    var curMeds = readJson_(props, STORE_KEYS.MEDS, []);
    var snap = readJson_(props, HIST_KEY_PREFIX + historyId, null);
    var restoreSlots = (snap && snap.prevSlots) ? snap.prevSlots : (entry.prevSlots || curSlots);
    var restoreMeds = (snap && snap.prevMeds) ? snap.prevMeds : (entry.prevMeds || curMeds);

    writeJson_(props, STORE_KEYS.SLOTS, restoreSlots);
    writeJson_(props, STORE_KEYS.MEDS, restoreMeds);

    entry.undone = true;
    writeJson_(props, STORE_KEYS.HISTORY, history);

    recordHistoryAndNotify_(props, 'Undid: ' + entry.summary, curSlots, curMeds, now);
    return getAppState(now);
  });
}

/**
 * Seeds purely fictional example data for testing without exposing real health data.
 */
function seedExampleData() {
  var props = getProps_();
  var slots = [
    { id: 'g-wake', person: 'gene', name: 'Wake up', time: '07:00', waitMinutes: 120 },
    { id: 'g-am', person: 'gene', name: 'Morning', time: '08:00' },
    { id: 'g-din', person: 'gene', name: 'With dinner', time: '18:00' },
    { id: 'g-bed', person: 'gene', name: 'Bedtime', time: '20:30' },
    { id: 'p-am', person: 'peggy', name: 'Morning', time: '08:00' },
    { id: 'p-bed', person: 'peggy', name: 'Bedtime', time: '21:00' }
  ];
  var meds = [
    { id: 'm1', person: 'gene', slotId: 'g-wake', name: 'Example med W', strength: '50 mcg', dose: '1 tablet', note: 'empty stomach', freq: 'daily' },
    { id: 'm2', person: 'gene', slotId: 'g-am', name: 'Example med A', strength: '20 mg', dose: '1 capsule', note: 'after food', freq: 'daily' },
    { id: 'm3', person: 'gene', slotId: 'g-am', name: 'Example med B', strength: '25 mg', dose: '3 tablets = 75 mg', warning: 'Example handling warning: wash hands after touching', freq: 'daily' },
    { id: 'm4', person: 'gene', slotId: 'g-din', name: 'Example med C', strength: '10 mg', dose: '1 tablet', freq: 'daily' },
    { id: 'm5', person: 'gene', slotId: 'g-bed', name: 'Example weekly shot', strength: '1 dose', dose: '1 pen', note: 'Saturday only', freq: 'weekly', days: [6] },
    { id: 'm6', person: 'peggy', slotId: 'p-am', name: 'Example med P1', strength: '25 mg', dose: '1 tablet', warning: 'Check HR + BP before taking; hold for HR < 60 BPM', freq: 'daily' },
    { id: 'm7', person: 'peggy', slotId: 'p-am', name: 'Example med P2', strength: '40 mg', dose: '1 tablet', note: 'before meals · do not crush', freq: 'daily' },
    { id: 'm8', person: 'peggy', slotId: 'p-bed', name: 'Example med P3', strength: '10 mg', dose: '1 tablet', freq: 'daily' },
    { id: 'm9', person: 'peggy', slotId: 'p-bed', name: 'Example 2x/week med', strength: '10 mcg', dose: '1 tablet', note: 'Mon & Thu', freq: 'days', days: [1, 4] },
    { id: 'm10', person: 'peggy', slotId: '', name: 'Example inhaler', strength: '90 mcg', dose: '2 puffs', note: 'every 4 hours if needed', freq: 'prn' }
  ];
  writeJson_(props, STORE_KEYS.SLOTS, slots);
  writeJson_(props, STORE_KEYS.MEDS, meds);
  return { slots: slots.length, meds: meds.length };
}

function capArrayUnder8KB_(arr) {
  var copy = arr.slice();
  while (copy.length > 0 && JSON.stringify(copy).length > 8000) {
    var doneIdx = -1;
    for (var i = copy.length - 1; i >= 0; i--) {
      if (copy[i] && copy[i].done) { doneIdx = i; break; }
    }
    if (doneIdx >= 0) copy.splice(doneIdx, 1);
    else copy.pop();
  }
  return copy;
}

function saveTodos(todos) {
  return withLock_(function () {
    var props = getProps_();
    var clean = capArrayUnder8KB_(Array.isArray(todos) ? todos : []);
    writeJson_(props, STORE_KEYS.TODOS, clean);
    return clean;
  });
}

function saveNotes(notes) {
  return withLock_(function () {
    var props = getProps_();
    var clean = capArrayUnder8KB_(Array.isArray(notes) ? notes : []);
    writeJson_(props, STORE_KEYS.NOTES, clean);
    return clean;
  });
}

function markVideoWatched(videoId, wasViewedOpt, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var watched = readJson_(props, STORE_KEYS.WATCHED_VIDEOS, []);
    if (videoId && watched.indexOf(videoId) === -1) {
      watched.push(videoId);
      if (watched.length > 200) watched = watched.slice(-200);
      writeJson_(props, STORE_KEYS.WATCHED_VIDEOS, watched);
    }
    if (videoId && wasViewedOpt !== false) {
      var now = nowOpt || new Date();
      var viewedMap = readJson_(props, STORE_KEYS.VIDEO_VIEWED_AT, {});
      viewedMap[videoId] = now.getTime();
      var keys = Object.keys(viewedMap);
      if (keys.length > 150) {
        keys.sort(function (a, b) { return (viewedMap[b] || 0) - (viewedMap[a] || 0); });
        var trimmed = {};
        for (var i = 0; i < 150; i++) trimmed[keys[i]] = viewedMap[keys[i]];
        viewedMap = trimmed;
      }
      writeJson_(props, STORE_KEYS.VIDEO_VIEWED_AT, viewedMap);
    }
    return watched;
  });
}

function markAllVideosSeen(maxCreatedMsOpt, nowOpt) {
  return withLock_(function () {
    var props = getProps_();
    var now = nowOpt || new Date();
    var prev = parseInt(props.getProperty(STORE_KEYS.VIDEO_SEEN_BEFORE_MS) || '0', 10) || 0;
    var passed = parseInt(maxCreatedMsOpt || '0', 10) || 0;
    var cutoff = Math.max(now.getTime(), prev, passed);
    props.setProperty(STORE_KEYS.VIDEO_SEEN_BEFORE_MS, String(cutoff));
    writeJson_(props, STORE_KEYS.WATCHED_VIDEOS, []);
    return { seenBeforeMs: cutoff };
  });
}

function getDefaultGreetings_() {
  return [
    { id: 'g-nyd', rule: 'yearly', date: '01/01', theme: 'newyear', title: 'Happy New Year, Mom & Dad!', message: 'Wishing you health, happiness, and wonderful family memories all year long!', photoUrl: '' },
    { id: 'g-momday', rule: 'mothers_day', date: '', theme: 'love', title: "Happy Mother's Day, Mom!", message: "Wishing you the happiest Mother's Day! Thank you for everything — we love you!", photoUrl: '' },
    { id: 'g-dadday', rule: 'fathers_day', date: '', theme: 'love', title: "Happy Father's Day, Dad!", message: "Wishing you a wonderful Father's Day! Thank you for everything — we love you!", photoUrl: '' },
    { id: 'g-july4', rule: 'yearly', date: '07/04', theme: 'patriotic', title: 'Happy 4th of July!', message: 'Hope you both have a wonderful 4th of July!', photoUrl: '' },
    { id: 'g-thx', rule: 'thanksgiving', date: '', theme: 'autumn', title: 'Happy Thanksgiving, Mom & Dad!', message: 'So grateful for both of you today and every day! Love you!', photoUrl: '' },
    { id: 'g-xmas', rule: 'yearly', date: '12/25', theme: 'holiday', title: 'Merry Christmas, Mom & Dad!', message: 'Wishing you the warmest, happiest Christmas! Love you both so much!', photoUrl: '' }
  ];
}

function computeGreetingDateISO(g, year) {
  if (!g || !year) return '';
  var y = parseInt(year, 10);
  if (!y) return '';
  var pad2 = function (n) { return String(n).padStart(2, '0'); };
  var rule = String(g.rule || 'yearly');

  if (rule === 'mothers_day') {
    var may1 = new Date(y, 4, 1);
    var dayM = 1 + ((7 - may1.getDay()) % 7) + 7;
    return y + '-05-' + pad2(dayM);
  }
  if (rule === 'fathers_day') {
    var jun1 = new Date(y, 5, 1);
    var dayF = 1 + ((7 - jun1.getDay()) % 7) + 14;
    return y + '-06-' + pad2(dayF);
  }
  if (rule === 'thanksgiving') {
    var nov1 = new Date(y, 10, 1);
    var dayT = 1 + ((4 - nov1.getDay() + 7) % 7) + 21;
    return y + '-11-' + pad2(dayT);
  }
  if (rule === 'easter') {
    var a = y % 19, b = Math.floor(y / 100), c = y % 100;
    var d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    var g1 = Math.floor((b - f + 1) / 3);
    var h = (19 * a + b - d - g1 + 15) % 30;
    var i = Math.floor(c / 4), k = c % 4;
    var l = (32 + 2 * e + 2 * i - h - k) % 7;
    var m = Math.floor((a + 11 * h + 22 * l) / 451);
    var month = Math.floor((h + l - 7 * m + 114) / 31);
    var dayE = ((h + l - 7 * m + 114) % 31) + 1;
    return y + '-' + pad2(month) + '-' + pad2(dayE);
  }
  var raw = String(g.date || '').trim();
  if (!raw) return '';
  if (rule === 'once') {
    var isoM = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (isoM) return isoM[1] + '-' + pad2(isoM[2]) + '-' + pad2(isoM[3]);
    var usM = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (usM) return usM[3] + '-' + pad2(usM[1]) + '-' + pad2(usM[2]);
    return '';
  }
  var md = raw.match(/^(\d{1,2})[\/\-](\d{1,2})$/);
  if (md) return y + '-' + pad2(md[1]) + '-' + pad2(md[2]);
  return '';
}

function readGreetingsOrInit_(props) {
  var raw = props.getProperty(STORE_KEYS.GREETINGS);
  if (raw === null || raw === undefined || raw === '') {
    return getDefaultGreetings_();
  }
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : getDefaultGreetings_();
  } catch (e) {
    return getDefaultGreetings_();
  }
}

function saveGreetings(list) {
  return withLock_(function () {
    var props = getProps_();
    var arr = Array.isArray(list) ? list : [];
    var cleaned = arr.map(function (g, idx) {
      return {
        id: String((g && g.id) || ('g-' + Date.now() + '-' + idx)),
        rule: String((g && g.rule) || 'yearly'),
        date: String((g && g.date) || '').trim(),
        theme: String((g && g.theme) || 'holiday'),
        title: String((g && g.title) || '').trim(),
        message: String((g && g.message) || '').trim(),
        photoUrl: String((g && g.photoUrl) || '').trim()
      };
    }).filter(function (g) {
      return g.title || g.message;
    });
    var capped = capArrayUnder8KB_(cleaned);
    writeJson_(props, STORE_KEYS.GREETINGS, capped);
    return capped;
  });
}

function sanitizeMeetRoomUrl_(raw) {
  var s = String(raw || '').trim();
  if (!s) return '';
  if (/^meet\.google\.com\//i.test(s)) s = 'https://' + s;
  if (/^http:\/\/meet\.google\.com\//i.test(s)) s = 'https://' + s.slice(7);
  if (!/^https:\/\/meet\.google\.com(\/[a-zA-Z0-9_\-\/?=&%.]*)?$/i.test(s)) return '';
  return s.slice(0, 240);
}

function getActiveRing(nowOpt) {
  var props = getProps_();
  var now = nowOpt || new Date();
  var nowMs = now.getTime();
  var ring = readJson_(props, STORE_KEYS.RING, null);
  if (!ring || typeof ring !== 'object' || !ring.id) {
    return { ring: null, isActive: false, remainingMs: 0, serverNowMs: nowMs };
  }
  var isActive = ring.status === 'ringing' && nowMs < Number(ring.expiresMs || 0);
  var remainingMs = isActive ? Math.max(0, Number(ring.expiresMs) - nowMs) : 0;
  return {
    ring: ring,
    isActive: isActive,
    remainingMs: remainingMs,
    serverNowMs: nowMs
  };
}

function triggerRingTablet(input, nowOpt) {
  var props = getProps_();
  var now = nowOpt || new Date();
  var nowMs = now.getTime();
  var src = input && typeof input === 'object' ? input : {};
  var caller = String(src.caller || 'Family').trim().slice(0, 60) || 'Family';
  var url = sanitizeMeetRoomUrl_(src.url || '');
  var email = String(src.email || '').trim().slice(0, 120);
  var photoUrl = String(src.photoUrl || '').trim().slice(0, 400);
  var durationMs = 90000;
  var ring = {
    id: makeId_('ring'),
    caller: caller,
    url: url,
    email: email,
    photoUrl: photoUrl,
    createdMs: nowMs,
    expiresMs: nowMs + durationMs,
    status: 'ringing'
  };
  writeJson_(props, STORE_KEYS.RING, ring);
  return {
    ring: ring,
    isActive: true,
    remainingMs: durationMs,
    serverNowMs: nowMs
  };
}

function respondRingTablet(ringId, action, nowOpt) {
  var props = getProps_();
  var now = nowOpt || new Date();
  var nowMs = now.getTime();
  var ring = readJson_(props, STORE_KEYS.RING, null);
  if (!ring || typeof ring !== 'object' || !ring.id) {
    return { ring: null, isActive: false, remainingMs: 0, serverNowMs: nowMs };
  }
  if (!ringId || String(ring.id) === String(ringId)) {
    ring.status = (action === 'answered') ? 'answered' : 'dismissed';
    ring.respondedMs = nowMs;
    writeJson_(props, STORE_KEYS.RING, ring);
  }
  var isActive = ring.status === 'ringing' && nowMs < Number(ring.expiresMs || 0);
  return {
    ring: ring,
    isActive: isActive,
    remainingMs: isActive ? Math.max(0, Number(ring.expiresMs) - nowMs) : 0,
    serverNowMs: nowMs
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    STORE_KEYS: STORE_KEYS,
    RETENTION_DAYS: RETENTION_DAYS,
    APP_BUILD_VERSION: APP_BUILD_VERSION,
    getDefaultConfig_: getDefaultConfig_,
    getDefaultGreetings_: getDefaultGreetings_,
    computeGreetingDateISO: computeGreetingDateISO,
    saveGreetings: saveGreetings,
    sanitizeMeetRoomUrl_: sanitizeMeetRoomUrl_,
    getActiveRing: getActiveRing,
    triggerRingTablet: triggerRingTablet,
    respondRingTablet: respondRingTablet,
    isMedScheduledForDate: isMedScheduledForDate,
    getAppState: getAppState,
    toggleMedDose: toggleMedDose,
    clearPersonLogs: clearPersonLogs,
    saveMed: saveMed,
    deleteMed: deleteMed,
    saveSlot: saveSlot,
    undoHistory: undoHistory,
    saveConfig: saveConfig,
    saveTodos: saveTodos,
    saveNotes: saveNotes,
    markVideoWatched: markVideoWatched,
    markAllVideosSeen: markAllVideosSeen,
    pruneOldData: pruneOldData,
    seedExampleData: seedExampleData,
    formatDateKey_: formatDateKey_,
    formatTimeHHMM_: formatTimeHHMM_,
    getProps_: getProps_,
    getConfig_: getConfig_,
    readJson_: readJson_,
    writeJson_: writeJson_,
    readDayLogs_: readDayLogs_,
    writeDayLogs_: writeDayLogs_,
    readDayAlertState_: readDayAlertState_,
    writeDayAlertState_: writeDayAlertState_,
    LOG_KEY_PREFIX: LOG_KEY_PREFIX,
    ALERT_KEY_PREFIX: ALERT_KEY_PREFIX,
    HIST_KEY_PREFIX: HIST_KEY_PREFIX
  };
}
