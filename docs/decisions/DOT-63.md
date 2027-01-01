### DOT-63 — Copy the Chrome bookmarks into Safari

**Decision.** `bin/bin/bookmark-sync` copies the Chrome bookmarks into Safari, one way. Chrome is the source of truth. iCloud carries the Safari bookmarks to the iPhone. A launchd user agent in `nix-darwin/flake.nix`, `bookmark-sync`, runs the script when Chrome saves its bookmarks, and each 30 minutes. It starts the script through a small launcher, which is the one program that holds the privacy grant.

**Where each bookmark goes.**

| Chrome | Safari |
|---|---|
| Bookmarks bar | Favorites |
| Other Bookmarks | The top level of the bookmarks |
| Mobile Bookmarks | A folder named "Mobile Bookmarks", only when it holds a bookmark |

The script reads the `Default` Chrome profile. `BOOKMARK_SYNC_CHROME` names a different file. The script skips the pages that only Chrome can open, such as `chrome://` pages.

**What a conflict is.** A conflict is a Safari bookmark that the script does not own and whose address is not in Chrome. The script never changes a conflict and never deletes it. The Reading List is not a conflict.

- `bookmark-sync conflicts` lists each conflict. `bookmark-sync conflicts --open` opens the list in Chrome.
- Each sync writes the list to `~/Library/Application Support/bookmark-sync/conflicts.html`.
- A notification on the Mac tells the owner about each new conflict, one time.

To resolve a conflict, add the bookmark in Chrome, or delete it in Safari. When Chrome has a bookmark with the same address, the next sync removes the Safari copy, because the copy from Chrome is now in its Chrome folder. Two addresses that differ only by a last `/` are the same address. A Safari folder that this step makes empty goes too.

**What the script owns.** The state file, `state.json` in the same folder, maps each Safari bookmark that the script made to its Chrome bookmark. The script removes a bookmark only in two cases: the script owns it and Chrome no longer has it in that place, or Chrome now has its address. An owned folder that holds a conflict stays. If the state file is lost, the script takes over each Safari item that has the same folder, name and address as a Chrome item, and it makes no second copy.

A rename or a move in Chrome removes the Safari item and adds a new one. A change that the owner makes in Safari to an owned item goes back to the Chrome form on the next sync.

**The Safari file has no documented format.** Safari keeps its bookmarks in `~/Library/Safari/Bookmarks.plist`, and it has no interface for them. The script relies on these facts. Each one was checked on macOS 27.3.1 on 2026-12-31, with test bookmarks, in the log of the sync agent and in the file.

- The iCloud sync agent sends only the changes that the top-level `Sync.Changes` array lists. An item that has no entry never reaches iCloud. The script writes an `Add` entry for each new item, a folder before what it holds. It writes a `Delete` entry for each removed item, with the `ServerID` and the `Data` of that item, the items of a folder before the folder.
- The agent sends the entries when Safari starts. Then it clears the array and gives each new item a `Sync` dict. Nothing outside Safari can start the agent. So after a write, the script opens Safari hidden, waits until the array is empty, and quits Safari. It quits Safari only while Safari is still hidden. A Safari that the owner started to use stays open.
- Safari and the agent take a lock around a write: a folder named `lock` next to the file, with `details.plist` that names the holder. The script takes the same lock, and it writes only when the file still holds the bytes that it read.
- **A write while Safari runs breaks the sync data.** In the test, Safari loaded the new file and saved it again without the top-level `ServerData` and without the change entries. On its next start, the agent logged `Database sync data is unreadable, reset all sync data and attempt a migration again`, and it removed the iCloud record of each bookmark from the file. The file that Safari wrote before the test was put back, and the next sync of the agent ended with `Success`. So the script writes only while Safari does not run. It checks this before the write, again under the lock, and a last time just before the new file takes the place of the old one. Safari does not take the lock when it starts. So a Safari that starts in the moment between the last check and the rename can still see the file change. That window is one system call, and the script cannot close it.

**The guards.**

- While Safari runs, a sync does not change the Safari file. It still records the conflicts and shows the notification for a new one. It writes the file at the first run after Safari quits. The check reads `pgrep`: only the exit status 1 means that Safari does not run.
- A file whose `Sync` dict is not in the known form gets no write. The known form is `CloudKitMigrationState` 3 with `ServerData`. A file with no `CloudKitMigrationState` has iCloud bookmarks off, and the script then writes no change entries.
- When Chrome has no bookmarks, or fewer than 70% of the count at the last sync, the sync stops and shows a notification. `bookmark-sync --force` goes on. This stops a Chrome profile that was reset from emptying Safari.
- Before each write, the script copies the file to `~/Library/Application Support/bookmark-sync/backups/`. It keeps the newest 20 copies.
- The script reads its own output back before the write, and `plutil -lint` must accept it.
- After an upload, the script checks that each new item has an iCloud record. If one has none, it shows a notification.
- The launchd agent runs `bookmark-sync --scheduled`. That run does nothing until the owner ran one sync by hand, because the first sync changes many bookmarks. When a scheduled run fails, a notification shows the error, one time for each new error. Each error is also in `~/Library/Logs/bookmark-sync-stderr.log`.

**Why the script has its own reader and writer for the file.** The file is a binary property list. A conversion to XML with `plutil` loses the fraction of a second of each date. The reader and the writer in the script keep each value as it is. A round trip of the real file gave the same property list, value for value.

**Permissions, and why there is a launcher.** macOS protects the Safari folder and the data folder of Chrome. On macOS 27.3, the owner gave the launcher access to two folders only, in System Settings > Privacy & Security > Files & Folders: `~/Library/Safari` and the Google Chrome data. A run from launchd with those two folders was good on 2027-01-01. Full Disk Access also works, but it is a larger grant than the script needs. On a macOS version that does not offer a folder grant, Full Disk Access is the only grant that opens the Safari folder. macOS gives the grant of a launchd job to the program that launchd starts, and to each child of that program. If launchd started `node`, the grant would be on the `node` of the system profile, and each script that launchd starts with that `node` would have it. The owner chose a program of its own on 2027-01-01.

`nix-darwin/scripts/bookmark-sync-launcher.c` is that program. The flake builds it, and launchd starts it with no argument.

- It starts `/run/current-system/sw/bin/node` with `/etc/bookmark-sync/bookmark-sync` and `--scheduled`. Both paths belong to root. The second one is a copy of the script that nix-darwin links from the Nix store.
- It starts `node` as a child and waits. It does not replace itself with `node`, because the grant would then be the grant of `node`.
- The script never writes through a link in its state folder. Any program of the user can change that folder, and a scheduled run can reach files that such a program cannot. The script refuses a state folder or a backups folder that is a link, it makes each backup as a new file, and it writes each other file as a new file that takes the place of the old one.
- It gives the child an environment of its own: `HOME` and `USER` from the user database, a fixed `PATH`, and its own path for the error message. So `NODE_OPTIONS`, and the variables that move the files of the script, do not reach `node`.
- Its source names no Nix store path. So the program, and the path that holds the grant, change only when the compiler changes. An update of Node.js or of the script keeps the grant.

The cost: a change to the script reaches the schedule at the next `compy`. The stowed `~/bin/bookmark-sync` is for a run by hand, from a terminal that has its own access.

The grant goes to `/run/current-system/sw/bin/bookmark-sync-launcher`. When the program changes, macOS no longer accepts the grant. The scheduled run then stops with a message that names the program, and a notification shows it. To quit Safari, the launcher needs the Automation permission for Safari. macOS asks one time.

**What this does not cover.**

- The order in a folder. A new bookmark goes to the end of its Safari folder.
- A second Chrome profile.
- A bookmark that the owner adds on the iPhone. It comes to the Mac through iCloud, and it is then a conflict as any other Safari bookmark.
- A Safari that stays open. The sync waits until Safari quits.
- A change of the file format in a later Safari. The guards stop the write when the `Sync` dict changes. They cannot see a change in how the agent reads the entries. After a macOS update, run `bookmark-sync --dry-run`, and look at the log of the first sync.

**To put a backup back.** Quit Safari. Copy a file from the backups folder over `~/Library/Safari/Bookmarks.plist`. Open Safari. A backup holds the iCloud records of its time, so use the newest one that is correct.

**To go back.** Remove the agent, the launcher, the `/etc` entry, the script, its test and this record. Run `compy`. The bookmarks that the script made stay in Safari. Delete them in Safari, and delete `~/Library/Application Support/bookmark-sync`.
