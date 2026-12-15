/**
 * Jackson Lab Antibody Tracker - shared storage backend (Google Apps Script)
 *
 * Deploy as: Web app, Execute as "Me", Who has access "Anyone".
 * Stores the tracker data in Drive: "AntibodyTracker/antibodies.json"
 * Backups go to:                    "AntibodyTracker/backups/"
 *
 * Protocol (used by antibody-tracker.html):
 *   GET            -> { ok, rev, updated, data }          (data is null if nothing saved yet)
 *   POST (text)    -> body JSON { baseRev, data, force }
 *        success   -> { ok:true,  rev }
 *        conflict  -> { ok:false, conflict:true, rev, data }   (someone saved since you loaded)
 *        rejected  -> { ok:false, error:"..." }
 */

var ROOT_FOLDER   = 'AntibodyTracker';
var BACKUP_FOLDER = 'backups';
var DATA_FILE     = 'antibodies.json';
var BACKUP_KEEP_DAYS = 90;
var BACKUP_MIN_GAP_MIN = 30; // on-save snapshots at most once per 30 min

function doGet(e) {
  var file = getDataFile_(false);
  if (!file) return json_({ ok: true, rev: 0, updated: null, data: null });
  var store = JSON.parse(file.getBlob().getDataAsString());
  return json_({ ok: true, rev: store.rev, updated: store.updated, data: store.data });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Server busy, try again' });
  try {
    var req = JSON.parse(e.postData.contents);
    var data = req.data;
    if (!data || !Array.isArray(data.primary) || !Array.isArray(data.secondary)) {
      return json_({ ok: false, error: 'Bad data shape' });
    }

    var file = getDataFile_(false);
    var store = file ? JSON.parse(file.getBlob().getDataAsString()) : { rev: 0, data: null };

    // Conflict: client was working from an older revision
    if (store.rev !== (req.baseRev || 0) && !req.force) {
      return json_({ ok: false, conflict: true, rev: store.rev, data: store.data });
    }

    // Sanity check: refuse a sudden big shrink (e.g. empty list overwriting everything)
    if (store.data && !req.force) {
      var oldN = store.data.primary.length, newN = data.primary.length;
      if (oldN >= 10 && newN < oldN * 0.5) {
        return json_({ ok: false, error: 'Rejected: save would remove more than half the antibodies (' + oldN + ' -> ' + newN + ')' });
      }
    }

    // Snapshot the previous version (throttled)
    if (file) maybeBackup_(file);

    var out = { rev: store.rev + 1, updated: new Date().toISOString(), data: data };
    var text = JSON.stringify(out);
    if (file) file.setContent(text);
    else getDataFile_(true).setContent(text);

    return json_({ ok: true, rev: out.rev });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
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
