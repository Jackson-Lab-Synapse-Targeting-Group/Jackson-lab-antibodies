# Jackson Lab Antibody Tracker

Antibody inventory tracker for the Jackson Lab. The page is static; the shared
data is stored in a Google Drive file through a small Google Apps Script web app.

The page, this repo and the script URL are public, so the data is protected by a
**shared passphrase** that is NOT stored in this repo.

## Daily use

Open the tracker page. The first time in each browser you are asked for the lab
passphrase. Edits save to the shared data automatically; the page checks for
teammates' changes every 30 seconds. Click the sync status in the header to
re-enter the passphrase.

## Setup / maintenance (lab manager)

1. Create a Google Apps Script project and paste in `apps-script/Code.gs`.
2. Project Settings > Script properties > add `PASSPHRASE` (the shared passphrase).
3. Run `setupDailyBackup` once (authorises Drive access, schedules daily backups).
4. Deploy > New deployment > Web app: Execute as **Me**, access **Anyone**.
5. Put the `/exec` URL in `SYNC_URL` in `antibody-tracker.html` and push.

To change the passphrase: edit the `PASSPHRASE` script property. Everyone is
asked again on their next visit.
To replace a leaked script URL: create a new deployment, update `SYNC_URL`, then
delete the old deployment (Deploy > Manage deployments > Archive).

Data and backups live in Google Drive: `AntibodyTracker/antibodies.json` and
`AntibodyTracker/backups/` (snapshots on save, daily, kept 90 days). To restore,
copy a backup over `antibodies.json` (keep the same file name); the page picks it up.

Never commit passphrases, tokens or data exports to this repo; it is public.


