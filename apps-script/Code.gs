/**
 * Jackson Lab Antibody Tracker - shared storage backend (Google Apps Script)
 *
 * Deploy as: Web app, Execute as "Me", Who has access "Anyone".
 * Access is protected by a shared passphrase stored in Script Properties
 * (Project Settings > Script properties > PASSPHRASE). It is NOT in the code.
 *
 * Stores the tracker data in Drive: "AntibodyTracker/antibodies.json"
 * Backups go to:                    "AntibodyTracker/backups/"
 *
 * Protocol (POST only, body is JSON sent as text/plain):
 *   { pass, action:"load" }                    -> { ok, rev, updated, data }
 *   { pass, action:"save", baseRev, data }     -> { ok:true, rev }
 *                                              or { ok:false, conflict:true, rev, data }
 *                                              or { ok:false, error }
 *   Wrong/missing passphrase                   -> { ok:false, auth:true }
 * GET returns only a status line and never any data.
 */

var ROOT_FOLDER   = 'AntibodyTracker';
var BACKUP_FOLDER = 'backups';
var DATA_FILE     = 'antibodies.json';
var BACKUP_KEEP_DAYS = 90;
var BACKUP_MIN_GAP_MIN = 30; // on-save snapshots at most once per 30 min
var MAX_FAILS = 10;          // wrong-passphrase attempts allowed...
var FAIL_WINDOW_SEC = 600;   // ...per 10 minutes (across all callers)
var MAX_BODY_BYTES = 2000000;

function doGet(e) {
  return json_({ ok: true, service: 'antibody-tracker', note: 'POST required' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Server busy, try again' });
  try {
    if (!e.postData || e.postData.contents.length > MAX_BODY_BYTES) {
      return json_({ ok: false, error: 'Bad request' });
    }
    var req = JSON.parse(e.postData.contents);

    var auth = checkPass_(req.pass);
    if (auth !== true) return json_({ ok: false, auth: true, error: auth });

    var file = getDataFile_(false);
    var store = file ? JSON.parse(file.getBlob().getDataAsString()) : { rev: 0, data: null };

    if (req.action === 'load') {
      return json_({ ok: true, rev: store.rev || 0, updated: store.updated || null, data: store.data || null });
    }
    if (req.action !== 'save') return json_({ ok: false, error: 'Unknown action' });

    var data = req.data;
    if (!data || !Array.isArray(data.primary) || !Array.isArray(data.secondary)) {
      return json_({ ok: false, error: 'Bad data shape' });
    }

    // Conflict: client was working from an older revision
    if ((store.rev || 0) !== (req.baseRev || 0)) {
      return json_({ ok: false, conflict: true, rev: store.rev || 0, data: store.data || null });
    }

    // Sanity check: refuse a sudden big shrink (e.g. empty list overwriting everything).
    // To intentionally remove many entries, restore/edit the file in Drive instead.
    if (store.data) {
      var oldN = store.data.primary.length, newN = data.primary.length;
      if (oldN >= 10 && newN < oldN * 0.5) {
        return json_({ ok: false, error: 'Rejected: save would remove more than half the antibodies (' + oldN + ' -> ' + newN + ')' });
      }
    }

    // Snapshot the previous version (throttled)
    if (file) maybeBackup_(file);

    var out = { rev: (store.rev || 0) + 1, updated: new Date().toISOString(), data: data };
    var text = JSON.stringify(out);
    if (file) file.setContent(text);
    else getDataFile_(true).setContent(text);

    return json_({ ok: true, rev: out.rev });
  } catch (err) {
    return json_({ ok: false, error: 'Server error' });
  } finally {
    lock.releaseLock();
  }
}

/** Returns true if the passphrase is right, otherwise an error string. Includes a global lockout. */
function checkPass_(pass) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('fails') || 0);
  if (fails >= MAX_FAILS) return 'Too many wrong attempts - try again in 10 minutes';
  var real = PropertiesService.getScriptProperties().getProperty('PASSPHRASE');
  if (!real) return 'Server passphrase not set';
  if (typeof pass === 'string' && pass.length === real.length) {
    var diff = 0;
    for (var i = 0; i < real.length; i++) diff |= pass.charCodeAt(i) ^ real.charCodeAt(i);
    if (diff === 0) return true;
  }
  cache.put('fails', String(fails + 1), FAIL_WINDOW_SEC);
  return 'Wrong passphrase';
}

/** Run once from the editor (Run > setupDailyBackup) to enable a daily snapshot + cleanup. */
function setupDailyBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(2).create();
  dailyBackup();
}

function dailyBackup() {
  var file = getDataFile_(false);
  if (file) {
    var name = 'antibodies-daily-' + Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd') + '.json';
    var folder = backupFolder_();
    var existing = folder.getFilesByName(name);
    while (existing.hasNext()) existing.next().setTrashed(true);
    file.makeCopy(name, folder);
  }
  // Cleanup old backups
  var cutoff = Date.now() - BACKUP_KEEP_DAYS * 86400000;
  var files = backupFolder_().getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (f.getDateCreated().getTime() < cutoff) f.setTrashed(true);
  }
}

// ---- helpers ----
function maybeBackup_(file) {
  var folder = backupFolder_();
  var latest = 0, files = folder.getFiles();
  while (files.hasNext()) {
    var t = files.next().getDateCreated().getTime();
    if (t > latest) latest = t;
  }
  if (Date.now() - latest < BACKUP_MIN_GAP_MIN * 60000) return;
  var stamp = Utilities.formatDate(new Date(), 'UTC', "yyyy-MM-dd'T'HH-mm-ss");
  file.makeCopy('antibodies-' + stamp + '.json', folder);
}

function rootFolder_() {
  var it = DriveApp.getFoldersByName(ROOT_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(ROOT_FOLDER);
}

function backupFolder_() {
  var root = rootFolder_();
  var it = root.getFoldersByName(BACKUP_FOLDER);
  return it.hasNext() ? it.next() : root.createFolder(BACKUP_FOLDER);
}

function getDataFile_(create) {
  var root = rootFolder_();
  var it = root.getFilesByName(DATA_FILE);
  if (it.hasNext()) return it.next();
  return create ? root.createFile(DATA_FILE, '{}', MimeType.PLAIN_TEXT) : null;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
