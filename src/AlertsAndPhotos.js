/**
 * Alerts (change emails, missed-dose checks, 9pm daily summary),
 * Google Drive photo slideshow + email-to-Drive import, and Call notifications.
 */

function sendMailSafe_(to, subject, body) {
  if (!to || typeof MailApp === 'undefined') return false;
  try {
    MailApp.sendEmail({ to: to, subject: subject, body: body });
    return true;
  } catch (e) {
    return false;
  }
}

function sendChangeEmail_(cfg, summary) {
  if (!cfg || !cfg.alertEmail) return;
  var body = summary + '\n\nOpen Parents\' Tablet to review or undo.';
  sendMailSafe_(cfg.alertEmail, "Parents' Tablet: " + summary, body);
  if (cfg.smsGatewayEmail) {
    sendMailSafe_(cfg.smsGatewayEmail, "Parents' Tablet", summary);
  }
}

function parseHHMMToMinutes_(hhmm, fallbackMin) {
  if (!hhmm || hhmm.indexOf(':') === -1) return fallbackMin;
  var p = hhmm.split(':');
  return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0);
}

function isInQuietHours_(now, quietStart, quietEnd) {
  var curMin = now.getHours() * 60 + now.getMinutes();
  var startMin = parseHHMMToMinutes_(quietStart, 21 * 60);
  var endMin = parseHHMMToMinutes_(quietEnd, 8 * 60);
  if (startMin === endMin) return false;
  if (startMin > endMin) {
    return curMin >= startMin || curMin < endMin;
  }
  return curMin >= startMin && curMin < endMin;
}

function parseTodayTimeMs_(now, hhmm) {
  var p = (hhmm || '00:00').split(':');
  return new Date(
    now.getFullYear(), now.getMonth(), now.getDate(),
    parseInt(p[0], 10) || 0, parseInt(p[1], 10) || 0, 0, 0
  ).getTime();
}

function buildDailySummaryText_(dateKey, slots, meds, dayLogs, now) {
  var lines = ["Parents' Tablet — Daily Summary for " + dateKey, ''];
  ['gene', 'peggy'].forEach(function (person) {
    var label = person === 'gene' ? 'GENE' : 'PEGGY';
    lines.push(label + ':');
    var pSlots = slots.filter(function (s) { return s.person === person; })
      .sort(function (a, b) { return a.time.localeCompare(b.time); });

    pSlots.forEach(function (slot) {
      var sMeds = meds.filter(function (m) {
        return m.person === person && m.slotId === slot.id && m.freq !== 'prn' && isMedScheduledForDate(m, now);
      });
      if (!sMeds.length) return;
      lines.push('  ' + slot.name + ' (' + slot.time + '):');
      sMeds.forEach(function (m) {
        var log = dayLogs[m.id];
        var status = log ? ('✓ taken at ' + log.takenAt) : '✗ NOT TICKED';
        lines.push('    - ' + m.name + (m.strength ? ' ' + m.strength : '') + ': ' + status);
      });
    });

    var prns = meds.filter(function (m) { return m.person === person && m.freq === 'prn'; });
    prns.forEach(function (m) {
      var log = dayLogs[m.id];
      if (log) {
        lines.push('  As Needed: ' + m.name + ' used at ' + log.takenAt);
      }
    });
    lines.push('');
  });
  return lines.join('\n');
}

/**
 * Time-driven check (every 15 min): prunes 90-day old data, sends missed-dose alerts
 * (outside quiet hours), and sends the daily summary email at dailySummaryHour (9pm).
 */
function runScheduledChecks(nowOpt) {
  var now = nowOpt || new Date();
  pruneOldData(now);

  var props = getProps_();
  var cfg = getConfig_(props);
  var todayKey = formatDateKey_(now);
  var slots = readJson_(props, STORE_KEYS.SLOTS, []);
  var meds = readJson_(props, STORE_KEYS.MEDS, []);
  var dayLogs = readDayLogs_(props, todayKey);
  var dayAlerts = readDayAlertState_(props, todayKey);
  var nowMs = now.getTime();
  var changed = false;

  // 1. Missed-dose alerts (outside quiet hours)
  if (cfg.alertEmail && !isInQuietHours_(now, cfg.quietStart, cfg.quietEnd)) {
    ['gene', 'peggy'].forEach(function (person) {
      var pSlots = slots.filter(function (s) { return s.person === person; })
        .sort(function (a, b) { return a.time.localeCompare(b.time); });
      var activeWaitUntil = 0;

      pSlots.forEach(function (slot) {
        var sMeds = meds.filter(function (m) {
          return m.person === person && m.slotId === slot.id && m.freq !== 'prn' && isMedScheduledForDate(m, now);
        });
        if (!sMeds.length) return;

        var allTicked = sMeds.every(function (m) { return !!dayLogs[m.id]; });
        var maxTs = 0;
        sMeds.forEach(function (m) {
          if (dayLogs[m.id] && dayLogs[m.id].ts > maxTs) maxTs = dayLogs[m.id].ts;
        });

        if (allTicked) {
          if (slot.waitMinutes && maxTs > 0) {
            var wu = maxTs + slot.waitMinutes * 60000;
            if (wu > activeWaitUntil) activeWaitUntil = wu;
          }
          return;
        }

        var effMs = Math.max(parseTodayTimeMs_(now, slot.time), activeWaitUntil);
        var missedAtMs = effMs + (cfg.missedDelayMin || 120) * 60000;
        if (nowMs >= missedAtMs && !dayAlerts.missedSent[slot.id]) {
          var who = person === 'gene' ? 'Gene' : 'Peggy';
          var unticked = sMeds.filter(function (m) { return !dayLogs[m.id]; })
            .map(function (m) { return m.name; }).join(', ');
          var subj = "Parents' Tablet: " + who + " hasn't ticked " + slot.name + ' meds';
          var body = who + ' has unticked ' + slot.name + ' meds (' + unticked + ').';
          sendMailSafe_(cfg.alertEmail, subj, body);
          if (cfg.smsGatewayEmail) sendMailSafe_(cfg.smsGatewayEmail, 'Missed Meds', body);
          dayAlerts.missedSent[slot.id] = nowMs;
          changed = true;
        }
      });
    });
  }

  // 2. Daily summary email (default 21:00)
  var summaryTargetMin = cfg.dailySummaryTime
    ? parseHHMMToMinutes_(cfg.dailySummaryTime, 21 * 60)
    : ((cfg.dailySummaryHour !== undefined ? cfg.dailySummaryHour : 21) * 60);
  var nowMin = now.getHours() * 60 + now.getMinutes();
  if (cfg.alertEmail && nowMin >= summaryTargetMin && !dayAlerts.summarySent) {
    var summaryBody = buildDailySummaryText_(todayKey, slots, meds, dayLogs, now);
    sendMailSafe_(cfg.alertEmail, "Parents' Tablet: Daily Summary (" + todayKey + ')', summaryBody);
    dayAlerts.summarySent = true;
    changed = true;
  }

  if (changed) {
    writeDayAlertState_(props, todayKey, dayAlerts);
  }
  return dayAlerts;
}

function extractDriveFolderId_(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  var m = s.match(/folders\/([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  return s;
}

function shuffleArray_(arr) {
  for (var i = arr.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function listFolderImagesRest_(folderId, albumName, token) {
  if (!token || typeof UrlFetchApp === 'undefined') return null;
  var safeId = String(folderId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  var out = [];
  var pageToken = '';
  var q = "'" + safeId + "' in parents and trashed = false and mimeType contains 'image/'";
  try {
    do {
      var url = 'https://www.googleapis.com/drive/v3/files'
        + '?q=' + encodeURIComponent(q)
        + '&fields=' + encodeURIComponent('nextPageToken,files(id,name)')
        + '&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true'
        + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
      var resp = UrlFetchApp.fetch(url, {
        headers: { Authorization: 'Bearer ' + token },
        muteHttpExceptions: true
      });
      if (resp.getResponseCode() !== 200) return null;
      var data = JSON.parse(resp.getContentText() || '{}');
      var files = data.files || [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        out.push({
          id: f.id,
          name: f.name || '',
          album: albumName,
          url: 'https://lh3.googleusercontent.com/d/' + f.id + '=w1600'
        });
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken && out.length < 10000);
    return out;
  } catch (e) {
    return null;
  }
}

function listFolderImagesDriveApp_(folder, albumName, deadlineMs) {
  var out = [];
  var files = folder.getFiles();
  while (files.hasNext()) {
    if (Date.now() > deadlineMs) break;
    var f = files.next();
    var mime = f.getMimeType() || '';
    if (mime.indexOf('image/') !== 0) continue;
    var id = f.getId();
    out.push({
      id: id,
      name: f.getName(),
      album: albumName,
      url: 'https://lh3.googleusercontent.com/d/' + id + '=w1600'
    });
  }
  return out;
}

function getDrivePhotos() {
  var props = getProps_();
  var cfg = getConfig_(props);
  var folderId = extractDriveFolderId_(cfg.driveFolderId);
  if (!folderId || typeof DriveApp === 'undefined') return [];

  try {
    var deadlineMs = Date.now() + 25000;
    var token = (typeof ScriptApp !== 'undefined') ? ScriptApp.getOAuthToken() : '';
    var folder = DriveApp.getFolderById(folderId);
    var subs = [];
    var subIt = folder.getFolders();
    while (subIt.hasNext()) {
      subs.push(subIt.next());
    }
    subs.sort(function (a, b) {
      return a.getName().localeCompare(b.getName());
    });

    var out = [];
    for (var i = 0; i < subs.length; i++) {
      if (Date.now() > deadlineMs) break;
      var sub = subs[i];
      var subName = sub.getName();
      var subItems = listFolderImagesRest_(sub.getId(), subName, token);
      if (subItems === null) subItems = listFolderImagesDriveApp_(sub, subName, deadlineMs);
      out = out.concat(subItems);
    }

    if (Date.now() <= deadlineMs) {
      var rootItems = listFolderImagesRest_(folderId, '', token);
      if (rootItems === null) rootItems = listFolderImagesDriveApp_(folder, '', deadlineMs);
      out = out.concat(rootItems);
    }

    return shuffleArray_(out);
  } catch (e) {
    return null;
  }
}

function getPhotoDataUrl(fileId) {
  if (!fileId || typeof Utilities === 'undefined') return '';
  try {
    if (typeof UrlFetchApp !== 'undefined' && typeof ScriptApp !== 'undefined') {
      var resp = UrlFetchApp.fetch('https://drive.google.com/thumbnail?id=' + encodeURIComponent(fileId) + '&sz=w1280', {
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
        muteHttpExceptions: true
      });
      if (resp.getResponseCode() === 200) {
        var tb = resp.getBlob();
        var ct = tb.getContentType() || 'image/jpeg';
        if (ct.indexOf('image/') === 0) {
          return 'data:' + ct + ';base64,' + Utilities.base64Encode(tb.getBytes());
        }
      }
    }
    if (typeof DriveApp !== 'undefined') {
      var blob = DriveApp.getFileById(fileId).getBlob();
      var mime = blob.getContentType() || 'image/jpeg';
      var b64 = Utilities.base64Encode(blob.getBytes());
      if (b64.length < 8000000) {
        return 'data:' + mime + ';base64,' + b64;
      }
    }
  } catch (e) {}
  return '';
}

function cleanVideoTitle_(rawName) {
  return String(rawName || 'Family Video').replace(/\.(mp4|mov|m4v|webm|avi|3gp|mkv)$/i, '');
}

function formatShortVideoDate_(ms) {
  if (!ms) return '';
  var d = new Date(ms);
  if (isNaN(d.getTime())) return '';
  var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return months[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
}

function getDriveVideos() {
  var props = getProps_();
  var cfg = getConfig_(props);
  var folderId = extractDriveFolderId_(cfg.videoFolderId);
  if (!folderId || typeof DriveApp === 'undefined') return [];

  var safeId = String(folderId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return [];
  var watched = readJson_(props, STORE_KEYS.WATCHED_VIDEOS, []);
  var viewedMap = readJson_(props, STORE_KEYS.VIDEO_VIEWED_AT, {});
  var seenBeforeMs = parseInt(props.getProperty(STORE_KEYS.VIDEO_SEEN_BEFORE_MS) || '0', 10) || 0;

  if (typeof UrlFetchApp !== 'undefined' && typeof ScriptApp !== 'undefined') {
    try {
      var token = ScriptApp.getOAuthToken();
      var q = "'" + safeId + "' in parents and trashed = false and mimeType contains 'video/'";
      var allFiles = [];
      var pageToken = '';
      do {
        var url = 'https://www.googleapis.com/drive/v3/files'
          + '?q=' + encodeURIComponent(q)
          + '&orderBy=' + encodeURIComponent('createdTime desc')
          + '&fields=' + encodeURIComponent('nextPageToken,files(id,name,createdTime,size)')
          + '&pageSize=500&supportsAllDrives=true&includeItemsFromAllDrives=true'
          + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
        var resp = UrlFetchApp.fetch(url, {
          headers: { Authorization: 'Bearer ' + token },
          muteHttpExceptions: true
        });
        if (resp.getResponseCode() !== 200) { allFiles = null; break; }
        var data = JSON.parse(resp.getContentText() || '{}');
        var batch = data.files || [];
        for (var i = 0; i < batch.length; i++) allFiles.push(batch[i]);
        pageToken = data.nextPageToken || '';
      } while (pageToken && allFiles.length < 5000);

      if (allFiles !== null) {
        return allFiles.map(function (f) {
          var cms = f.createdTime ? new Date(f.createdTime).getTime() : 0;
          return {
            id: f.id,
            name: cleanVideoTitle_(f.name),
            sizeBytes: parseInt(f.size || '0', 10) || 0,
            createdMs: cms,
            lastViewedMs: viewedMap[f.id] || 0,
            dateStr: formatShortVideoDate_(cms),
            thumbUrl: 'https://lh3.googleusercontent.com/d/' + f.id + '=w480',
            previewUrl: 'https://drive.google.com/file/d/' + f.id + '/preview',
            watched: (seenBeforeMs > 0 && cms <= seenBeforeMs) || watched.indexOf(f.id) !== -1
          };
        });
      }
    } catch (e) {}
  }

  try {
    var deadlineMs = Date.now() + 20000;
    var folder = DriveApp.getFolderById(safeId);
    var it = folder.getFiles();
    var rawList = [];
    while (it.hasNext()) {
      if (Date.now() > deadlineMs) break;
      var f = it.next();
      var mime = f.getMimeType() || '';
      if (mime.indexOf('video/') === 0) {
        var id = f.getId();
        var cms2 = f.getDateCreated() ? f.getDateCreated().getTime() : 0;
        rawList.push({
          id: id,
          name: cleanVideoTitle_(f.getName()),
          sizeBytes: f.getSize ? (f.getSize() || 0) : 0,
          createdMs: cms2,
          lastViewedMs: viewedMap[id] || 0,
          dateStr: formatShortVideoDate_(cms2),
          thumbUrl: 'https://lh3.googleusercontent.com/d/' + id + '=w480',
          previewUrl: 'https://drive.google.com/file/d/' + id + '/preview',
          watched: (seenBeforeMs > 0 && cms2 <= seenBeforeMs) || watched.indexOf(id) !== -1
        });
      }
    }
    rawList.sort(function (a, b) { return (b.createdMs || 0) - (a.createdMs || 0); });
    return rawList;
  } catch (e2) {
    return [];
  }
}

function getVideoData(fileId) {
  if (!fileId || typeof DriveApp === 'undefined' || typeof Utilities === 'undefined') return null;
  var props = getProps_();
  var cfg = getConfig_(props);
  var folderId = extractDriveFolderId_(cfg.videoFolderId);
  if (!folderId) return null;

  try {
    var file = DriveApp.getFileById(fileId);
    var inFolder = false;
    var parents = file.getParents();
    while (parents.hasNext()) {
      if (parents.next().getId() === folderId) {
        inFolder = true;
        break;
      }
    }
    if (!inFolder) return null;

    var size = file.getSize();
    if (size > 34 * 1024 * 1024) {
      return { fallbackIframe: true };
    }
    var blob = file.getBlob();
    var mime = blob.getContentType() || 'video/mp4';
    return {
      mime: mime,
      b64: Utilities.base64Encode(blob.getBytes())
    };
  } catch (e) {
    return { fallbackIframe: true };
  }
}

function cleanHtmlTitle_(rawName) {
  return String(rawName || 'Family Tree').replace(/\.html?$/i, '').trim() || 'Family Tree';
}

function isHtmlFile_(name, mime) {
  var m = String(mime || '').toLowerCase();
  var n = String(name || '').toLowerCase();
  return m === 'text/html' || /\.html?$/.test(n);
}

function getDriveTrees() {
  var props = getProps_();
  var cfg = getConfig_(props);
  var folderId = extractDriveFolderId_(cfg.treeFolderId);
  if (!folderId || typeof DriveApp === 'undefined') return [];

  var safeId = String(folderId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return [];

  if (typeof UrlFetchApp !== 'undefined' && typeof ScriptApp !== 'undefined') {
    try {
      var token = ScriptApp.getOAuthToken();
      var q = "'" + safeId + "' in parents and trashed = false";
      var allFiles = [];
      var pageToken = '';
      do {
        var url = 'https://www.googleapis.com/drive/v3/files'
          + '?q=' + encodeURIComponent(q)
          + '&fields=' + encodeURIComponent('nextPageToken,files(id,name,mimeType,modifiedTime,size)')
          + '&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true'
          + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
        var resp = UrlFetchApp.fetch(url, {
          headers: { Authorization: 'Bearer ' + token },
          muteHttpExceptions: true
        });
        if (resp.getResponseCode() !== 200) { allFiles = null; break; }
        var data = JSON.parse(resp.getContentText() || '{}');
        var batch = data.files || [];
        for (var i = 0; i < batch.length; i++) {
          if (isHtmlFile_(batch[i].name, batch[i].mimeType)) allFiles.push(batch[i]);
        }
        pageToken = data.nextPageToken || '';
      } while (pageToken && allFiles.length < 500);

      if (allFiles !== null) {
        var mapped = allFiles.map(function (f) {
          return {
            id: f.id,
            name: cleanHtmlTitle_(f.name),
            modifiedMs: f.modifiedTime ? new Date(f.modifiedTime).getTime() : 0
          };
        });
        mapped.sort(function (a, b) { return a.name.localeCompare(b.name); });
        return mapped;
      }
    } catch (e) {}
  }

  try {
    var folder = DriveApp.getFolderById(safeId);
    var it = folder.getFiles();
    var list = [];
    while (it.hasNext()) {
      var f = it.next();
      if (isHtmlFile_(f.getName(), f.getMimeType())) {
        list.push({
          id: f.getId(),
          name: cleanHtmlTitle_(f.getName()),
          modifiedMs: f.getLastUpdated() ? f.getLastUpdated().getTime() : 0
        });
      }
    }
    list.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return list;
  } catch (e2) {
    return [];
  }
}

function getTreeHtml(fileId) {
  if (!fileId || typeof DriveApp === 'undefined') return null;
  var props = getProps_();
  var cfg = getConfig_(props);
  var folderId = extractDriveFolderId_(cfg.treeFolderId);
  if (!folderId) return null;

  try {
    var file = DriveApp.getFileById(fileId);
    var inFolder = false;
    var parents = file.getParents();
    while (parents.hasNext()) {
      if (parents.next().getId() === folderId) {
        inFolder = true;
        break;
      }
    }
    if (!inFolder) return null;
    if (file.getSize() > 10 * 1024 * 1024) return null;
    return {
      id: fileId,
      name: cleanHtmlTitle_(file.getName()),
      html: file.getBlob().getDataAsString('UTF-8')
    };
  } catch (e) {
    return null;
  }
}

function formatEtDateAndTime_(isoStr) {
  if (!isoStr) return null;
  var norm = String(isoStr).replace(/T(\d{2}:\d{2})Z$/, 'T$1:00Z');
  var dt = new Date(norm);
  if (isNaN(dt.getTime())) return null;
  if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
    var dKey = Utilities.formatDate(dt, 'America/New_York', 'yyyy-MM-dd');
    var hhmm = Utilities.formatDate(dt, 'America/New_York', 'HH:mm');
    var tStr = (hhmm === '00:00') ? 'Time TBD' : Utilities.formatDate(dt, 'America/New_York', 'h:mm a');
    return { dateISO: dKey, timeStr: tStr };
  }
  try {
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: 'numeric', minute: '2-digit', hour12: false
    }).formatToParts(dt);
    var map = {};
    parts.forEach(function (p) { map[p.type] = p.value; });
    var h24 = parseInt(map.hour || '0', 10) % 24;
    var min = map.minute || '00';
    var dateISO = map.year + '-' + map.month + '-' + map.day;
    if (h24 === 0 && min === '00') return { dateISO: dateISO, timeStr: 'Time TBD' };
    var ap = h24 >= 12 ? 'PM' : 'AM';
    var h12 = (h24 % 12) || 12;
    return { dateISO: dateISO, timeStr: h12 + ':' + min + ' ' + ap };
  } catch (e) {
    return null;
  }
}

function parseEspnRavensEvents_(events, isPostseason) {
  if (!Array.isArray(events)) return [];
  var out = [];
  events.forEach(function (ev) {
    var dtInfo = formatEtDateAndTime_(ev && ev.date);
    if (!dtInfo) return;
    var comp = (ev.competitions && ev.competitions[0]) || {};
    var competitors = comp.competitors || [];
    var oppName = '';
    var isAway = false;
    competitors.forEach(function (c) {
      var abbr = (c && c.team && c.team.abbreviation) || '';
      var disp = (c && c.team && (c.team.displayName || c.team.name)) || '';
      if (abbr === 'BAL' || /Ravens/i.test(disp)) {
        isAway = (c.homeAway === 'away');
      } else if (disp) {
        oppName = disp;
      }
    });
    if (!oppName && ev.name) {
      oppName = String(ev.name).replace(/Baltimore Ravens\s*(at|vs\.?)\s*/i, '').replace(/\s*(at|vs\.?)\s*Baltimore Ravens/i, '').trim();
    }
    var tvList = [];
    (comp.broadcasts || []).forEach(function (b) {
      var sn = (b && b.media && b.media.shortName) || '';
      if (sn && tvList.indexOf(sn) === -1) tvList.push(sn);
      (b && b.names || []).forEach(function (n) {
        if (n && tvList.indexOf(n) === -1) tvList.push(n);
      });
    });
    out.push({
      d: dtInfo.dateISO,
      opp: oppName || 'Opponent',
      at: isAway,
      t: dtInfo.timeStr,
      tv: tvList.join(' / '),
      post: !!isPostseason
    });
  });
  return out;
}

function getRavensSchedule(forceRefreshOpt) {
  var props = getProps_();
  var cached = readJson_(props, STORE_KEYS.RAVENS_CACHE, null);
  var nowMs = Date.now();
  var ttlMs = 12 * 60 * 60 * 1000;
  var opponents2027 = 'Home: Bengals, Browns, Steelers, Chiefs, Chargers, Cardinals, 49ers (+1 AFC South) · Away: Bengals, Browns, Steelers, Broncos, Raiders, Rams, Seahawks (+1 AFC East)';

  if (!forceRefreshOpt && cached && Array.isArray(cached.games) && cached.games.length > 0 && (nowMs - (cached.ts || 0) < ttlMs)) {
    return { games: cached.games, opponents2027: opponents2027 };
  }

  if (typeof UrlFetchApp === 'undefined') {
    return { games: (cached && cached.games) || [], opponents2027: opponents2027 };
  }

  var curYear = new Date().getFullYear();
  var years = [2026, 2027];
  if (years.indexOf(curYear) === -1) years.push(curYear);
  if (years.indexOf(curYear + 1) === -1) years.push(curYear + 1);

  var byDate = {};
  years.forEach(function (yr) {
    [2, 3].forEach(function (stype) {
      try {
        var url = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/bal/schedule?season=' + yr + '&seasontype=' + stype;
        var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' } });
        if (resp.getResponseCode() === 200) {
          var json = JSON.parse(resp.getContentText() || '{}');
          var parsed = parseEspnRavensEvents_(json.events || [], stype === 3);
          parsed.forEach(function (g) { byDate[g.d] = g; });
        }
      } catch (e) {}
    });
  });

  var merged = Object.keys(byDate).sort().map(function (k) { return byDate[k]; });
  if (merged.length > 0) {
    var payload = { ts: nowMs, games: merged };
    while (payload.games.length > 1 && JSON.stringify(payload).length > 7500) {
      payload.games.shift();
    }
    try { writeJson_(props, STORE_KEYS.RAVENS_CACHE, payload); } catch (e2) {}
    return { games: payload.games, opponents2027: opponents2027 };
  }
  return { games: (cached && cached.games) || [], opponents2027: opponents2027 };
}

function getGreetingPhotoData(rawUrl) {
  if (!rawUrl || typeof DriveApp === 'undefined' || typeof Utilities === 'undefined') return '';
  var clean = String(rawUrl).trim();
  var m = clean.match(/\/d\/([a-zA-Z0-9_-]+)/) || clean.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (!m) return '';
  var props = getProps_();
  var list = typeof readGreetingsOrInit_ === 'function' ? readGreetingsOrInit_(props) : [];
  var allowed = list.some(function (g) { return g && String(g.photoUrl || '').trim() === clean; });
  if (!allowed) return '';

  try {
    var b64 = '';
    var mime = 'image/jpeg';
    if (typeof UrlFetchApp !== 'undefined') {
      try {
        var fetchOpts = { muteHttpExceptions: true };
        if (typeof ScriptApp !== 'undefined') {
          fetchOpts.headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
        }
        var thumbResp = UrlFetchApp.fetch('https://drive.google.com/thumbnail?id=' + encodeURIComponent(m[1]) + '&sz=w800', fetchOpts);
        if (thumbResp.getResponseCode() === 200) {
          var tb = thumbResp.getBlob();
          var ct = tb.getContentType() || '';
          if (ct.indexOf('image/') === 0) {
            mime = ct;
            b64 = Utilities.base64Encode(tb.getBytes());
          }
        }
      } catch (err) {}
    }
    if (!b64) {
      var file = DriveApp.getFileById(m[1]);
      var blob = file.getBlob();
      mime = blob.getContentType() || 'image/jpeg';
      b64 = Utilities.base64Encode(blob.getBytes());
    }
    if (b64 && b64.length < 1800000) {
      return 'data:' + mime + ';base64,' + b64;
    }
  } catch (e) {}
  return '';
}

function getAvatarMap() {
  var props = getProps_();
  var cfg = getConfig_(props);
  var contacts = Array.isArray(cfg.meetContacts) ? cfg.meetContacts : [];
  var map = {};
  if (typeof DriveApp === 'undefined' || typeof Utilities === 'undefined') return map;

  contacts.forEach(function (c) {
    var raw = c && c.photoUrl ? String(c.photoUrl).trim() : '';
    if (!raw || map[raw]) return;
    var m = raw.match(/\/d\/([a-zA-Z0-9_-]+)/) || raw.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (!m) return;
    try {
      var b64 = '';
      var mime = 'image/jpeg';
      if (typeof UrlFetchApp !== 'undefined') {
        try {
          var fetchOpts = { muteHttpExceptions: true };
          if (typeof ScriptApp !== 'undefined') {
            fetchOpts.headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
          }
          var thumbResp = UrlFetchApp.fetch('https://drive.google.com/thumbnail?id=' + encodeURIComponent(m[1]) + '&sz=w300', fetchOpts);
          if (thumbResp.getResponseCode() === 200) {
            var tb = thumbResp.getBlob();
            var ct = tb.getContentType() || '';
            if (ct.indexOf('image/') === 0) {
              mime = ct;
              b64 = Utilities.base64Encode(tb.getBytes());
            }
          }
        } catch (err) {}
      }
      if (!b64) {
        var file = DriveApp.getFileById(m[1]);
        var blob = file.getBlob();
        mime = blob.getContentType() || 'image/jpeg';
        b64 = Utilities.base64Encode(blob.getBytes());
      }
      if (b64 && b64.length < 600000) {
        map[raw] = 'data:' + mime + ';base64,' + b64;
      }
    } catch (e) {}
  });
  return map;
}

/**
 * Checks unread emails with image attachments and saves them into the Drive photo folder.
 */
function importPhotoEmails() {
  var props = getProps_();
  var cfg = getConfig_(props);
  var folderId = extractDriveFolderId_(cfg.driveFolderId);
  if (!folderId || typeof GmailApp === 'undefined' || typeof DriveApp === 'undefined') return 0;

  var folder = DriveApp.getFolderById(folderId);
  var threads = GmailApp.search('to:me has:attachment is:unread', 0, 20);
  var savedCount = 0;

  threads.forEach(function (thread) {
    var savedInThread = 0;
    var msgs = thread.getMessages();
    msgs.forEach(function (msg) {
      if (!msg.isUnread()) return;
      var atts = msg.getAttachments({ includeInlineImages: false, includeAttachments: true });
      atts.forEach(function (att) {
        var ct = att.getContentType() || '';
        if (ct.indexOf('image/') === 0) {
          var blob = att.copyBlob();
          if (blob.getBytes().length >= 15360) {
            folder.createFile(blob);
            savedCount++;
            savedInThread++;
          }
        }
      });
    });
    if (savedInThread > 0) thread.markRead();
  });
  return savedCount;
}

function notifyCall(who, customUrl) {
  var props = getProps_();
  var cfg = getConfig_(props);
  var key = String(who || 'tom').toLowerCase();
  var name = who ? (who.charAt(0).toUpperCase() + who.slice(1)) : 'Tom';
  var email = '';
  var meetUrl = customUrl || '';

  if (key === 'tom') {
    name = 'Tom';
    email = cfg.alertEmail;
    meetUrl = meetUrl || cfg.meetUrlTom;
  } else if (key === 'katie') {
    name = 'Katie';
    email = cfg.katieEmail;
    meetUrl = meetUrl || cfg.meetUrlKatie;
  } else if (key === 'matt') {
    name = 'Matt';
    meetUrl = meetUrl || cfg.meetUrlMatt;
  } else if (key === 'laura') {
    name = 'Laura';
    meetUrl = meetUrl || cfg.meetUrlLaura;
  }

  if (Array.isArray(cfg.meetContacts)) {
    var match = cfg.meetContacts.find(function (c) {
      return c.name && c.name.toLowerCase() === key;
    });
    if (match) {
      if (!meetUrl && match.url) meetUrl = match.url;
      if (!email && match.email) email = match.email;
    }
  }

  var emailed = false;
  if (email) {
    var body = 'Gene & Peggy tapped "Call ' + name + '" on the tablet.' +
      (meetUrl ? '\n\nTap to join Google Meet:\n' + meetUrl : '');
    emailed = sendMailSafe_(email, "Parents' Tablet: Call " + name, body);
    if (key === 'tom' && cfg.smsGatewayEmail) {
      sendMailSafe_(cfg.smsGatewayEmail, 'Tablet Call', 'Parents tapped Call Tom: ' + (meetUrl || 'open Meet'));
    }
  }
  return { ok: true, who: name, meetUrl: meetUrl || '', emailed: emailed };
}

/**
 * Run once from the Apps Script editor to enable 15-minute background checks
 * (missed-dose alerts, 9pm daily summary, 90-day cleanup, and email photo import).
 */
function installTriggers() {
  if (typeof ScriptApp === 'undefined') return;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runScheduledChecks').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('importPhotoEmails').timeBased().everyMinutes(15).create();
  return 'Triggers installed';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isInQuietHours_: isInQuietHours_,
    extractDriveFolderId_: extractDriveFolderId_,
    buildDailySummaryText_: buildDailySummaryText_,
    runScheduledChecks: runScheduledChecks,
    notifyCall: notifyCall,
    getDriveTrees: getDriveTrees,
    getTreeHtml: getTreeHtml,
    parseEspnRavensEvents_: parseEspnRavensEvents_,
    getRavensSchedule: getRavensSchedule,
    getGreetingPhotoData: getGreetingPhotoData
  };
}
