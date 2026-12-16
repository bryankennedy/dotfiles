# DOT-56: Rex opens links in Chrome, not in a Quick Look panel

## Problem

A cmd-click on a link in a Rex terminal sometimes opens a small panel in Rex,
not a Chrome tab. The panel has none of the sign-ins of Chrome, so a page that
needs a Google sign-in does not load.

## Cause

Chrome is the default browser on the Mac, so the usual link path is correct.
The panel is a Quick Look panel. The terminal view of Rex comes from Ghostty
(`GhosttyTerminal.SurfaceView`). On a force click, that view shows Quick Look
for the text under the pointer, and for a link that is a web preview. The view
does this only when the defaults key `com.apple.trackpad.forceClick` is true.
That key is the System Settings row Trackpad > Look up & data detectors >
Force Click with One Finger. It is on on this Mac. A firm cmd-click on the
trackpad becomes a force click, so it opens the panel.

Rex has no setting of its own for this. The Settings window and the Rex
documentation have no "open links in" row. The Rex binary links no web view
for links other than Quick Look.

## Decision

Write `com.apple.trackpad.forceClick = false` in the `com.superlogical.rex`
domain, in `system.defaults.CustomUserPreferences` of `nix-darwin/flake.nix`.
`NSUserDefaults` reads the app domain before the global domain, so only Rex
sees the change. Force click and Look Up stay on in all other apps.

## Rejected options

- **Turn off force click for the whole Mac** (`NSGlobalDomain`). It fixes Rex,
  but it also removes Look Up from every other app.
- **A `rex.on("terminal.url_clicked")` script that opens Chrome.** The config
  file gets no events, so the script must run all the time in a terminal. It
  also does not stop the Quick Look panel.

## Check after a Rex release

The key name comes from the Ghostty source that Rex embeds. If a future Rex
shows the panel again, check `strings` of the Rex binary for
`com.apple.trackpad.forceClick`.
