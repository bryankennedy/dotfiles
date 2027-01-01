{
  description = "Example nix-darwin system flake";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    nix-darwin.url = "github:LnL7/nix-darwin";
    nix-darwin.inputs.nixpkgs.follows = "nixpkgs";

    # Added nix-homebrew input
    nix-homebrew.url = "github:zhaofengli-wip/nix-homebrew";

    # The third-party Homebrew taps, pinned in flake.lock (DOT-41).
    # nix-homebrew.taps below puts each one in place read-only. A bump is a
    # review point: before it merges, read the tap's diff for each file the
    # flake takes. See "The Homebrew taps are pinned in flake.lock" in
    # docs/security-baseline.md.
    homebrew-anomalyco-tap = {
      url = "github:anomalyco/homebrew-tap";
      flake = false;
    };
    homebrew-felixkratz-formulae = {
      url = "github:FelixKratz/homebrew-formulae";
      flake = false;
    };
    homebrew-nikitabobko-tap = {
      url = "github:nikitabobko/homebrew-tap";
      flake = false;
    };
  };

  outputs = inputs@{ self, nix-darwin, nixpkgs, nix-homebrew, ... }:
  let
    configuration = { pkgs, config, ... }:
    let
      # Single source of truth for the primary user's home directory, used
      # below by launchd.user.agents.heic-watch so its paths stay in sync
      # with system.primaryUser instead of being hardcoded twice.
      homeDir = "/Users/bk";

      # Password strength estimator — the Rust CLI wrapper (u32i64/zxcvbn-cli)
      # around zxcvbn-rs, itself a port of Dropbox's zxcvbn. There is no nixpkgs
      # attribute and no Homebrew formula for it, so it is built here straight
      # from the crates.io release. The binary it installs is named `zxcvbn`,
      # not `zxcvbn-cli`.
      #
      # To bump: change `version`, set both hashes to `pkgs.lib.fakeHash`, and
      # rebuild — nix reports the real values in the hash-mismatch errors (src
      # hash first, then cargoHash).
      zxcvbn-cli = pkgs.rustPlatform.buildRustPackage rec {
        pname = "zxcvbn-cli";
        version = "2.0.3";
        src = pkgs.fetchCrate {
          inherit pname version;
          hash = "sha256-GjQxnHwFL8YMAk3HnuMigD1S42jVqhqcjDIdmU/J6Uw=";
        };
        cargoHash = "sha256-JMRmVMHjpeOGi7DcUxY9n78UdPIY5AQ1/IM1ca20L1E=";
      };

      # bun at the version CI installs (INFRA-154). pkgs.bun follows
      # nixpkgs-unstable, so a flake.lock bump would move the Mac's bun off
      # that version without anyone choosing it. This is nixpkgs' own
      # derivation rebuilt from the release zip at bunVersion, checked against
      # a literal hash. bunVersion must equal BUN_VERSION in
      # .forgejo/ci/install-tools.sh; infrastructure's runtime-pins check
      # compares them. To bump: change bunVersion, and paste the SRI form
      # (sha256-<base64>) of bun-darwin-aarch64.zip's sha256 from the
      # release's SHASUMS256.txt after hashing the zip yourself.
      bunVersion = "1.4.4";
      bun = pkgs.bun.overrideAttrs (_: {
        version = bunVersion;
        src = pkgs.fetchurl {
          url = "https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}/bun-darwin-aarch64.zip";
          hash = "sha256-wkDX8My5DCY6hJ/NsJt+5iYw2SE0jtaq/ahrnVd7xRA=";
        };
      });

      # Claude Code managed settings for the Mac (DOT-43). Claude Code reads
      # /Library/Application Support/ClaudeCode/managed-settings.json before
      # the user's and the project's settings, and neither of those can undo
      # an entry in it. The file denies the claude.ai connectors that a
      # session on this Mac does not use. The entries are the ones the fleet's
      # VMs get from the private infrastructure repo (INFRA-320e); the owner
      # chose the same list for the Mac in INFRA-345. Each connector is denied three ways: by server name and by
      # URL in deniedMcpServers, and by tool-name prefix in permissions.deny.
      # claude.ai can rename a connector, and the tool prefix follows the
      # name, so the URL is the entry that survives a rename. Each URL ends in
      # `*`, so a changed path on the same host still matches. The Progress
      # and Claude Docs connectors stay, with the Docs delete tool denied on
      # its own. Names and hosts are from `claude mcp list` on 2026-11-09.
      # A change here fails tests/invariants/claude-managed-settings.test.js
      # until the test moves with it. See docs/decisions/DOT-43.md.
      claudeDeniedConnectors = [
        { server = "claude.ai Gmail"; url = "https://gmailmcp.googleapis.com/*"; prefix = "mcp__claude_ai_Gmail"; }
        { server = "claude.ai Google Drive"; url = "https://drivemcp.googleapis.com/*"; prefix = "mcp__claude_ai_Google_Drive"; }
        { server = "claude.ai Google Calendar"; url = "https://calendarmcp.googleapis.com/*"; prefix = "mcp__claude_ai_Google_Calendar"; }
        # Deprecated, and disconnected from the account on 2026-11-09. Denied
        # in case it is connected again.
        { server = "claude.ai Cloudflare Developer Platform"; url = "https://bindings.mcp.cloudflare.com/*"; prefix = "mcp__claude_ai_Cloudflare_Developer_Platform"; }
      ];
      # The one program that holds the privacy grant for the bookmark sync
      # (docs/decisions/DOT-63.md). It starts the node of the system profile
      # with /etc/bookmark-sync/bookmark-sync, with a clean environment. The
      # source names no Nix store path, so this derivation, and with it the
      # path that holds the grant, changes only when the compiler changes.
      bookmark-sync-launcher = pkgs.runCommandCC "bookmark-sync-launcher" { } ''
        mkdir -p $out/bin
        $CC -O2 -Wall -Wextra -Werror -o $out/bin/bookmark-sync-launcher ${./scripts/bookmark-sync-launcher.c}
      '';

      claudeExtraDeny = [ "mcp__claude_ai_Claude_Docs__delete" ];
      claudeManagedSettings = (pkgs.formats.json { }).generate "claude-managed-settings.json" {
        deniedMcpServers = pkgs.lib.concatMap (c: [ { serverName = c.server; } { serverUrl = c.url; } ]) claudeDeniedConnectors;
        permissions.deny = (map (c: c.prefix) claudeDeniedConnectors) ++ claudeExtraDeny;
      };
    in {
      nix.enable = false;
      system.primaryUser = "bk";

      # The machine's name (networking.computerName, hostName, localHostName)
      # is deliberately not declared here. This repo is public, and a bare
      # host name that resolves nowhere public is private topology, the more
      # so beside the services this file says the Mac runs — see
      # docs/decisions/DOT-17.md. macOS keeps the name already set, and nothing
      # in this flake reads it (the configuration is `.#simple`, not the host
      # name). On a new machine, set it once by hand with
      # `sudo scutil --set ComputerName|HostName|LocalHostName <name>`.

      # List packages installed in system profile.
      # Note: claude-code is intentionally NOT installed via nix or by
      # activation. It is Claude Code's native install in ~/.local/bin, set
      # up once by hand with `claude install`. Its own updater keeps it
      # current, the same as on the VMs (docs/decisions/DOT-50.md).
      environment.systemPackages = [
        bun
        # Video and audio tools: crop, cut and convert recordings. The build has
        # the VideoToolbox encoders. Transcription uses `hex transcribe` and the
        # Hex speech model, not whisper.cpp (docs/decisions/DOT-57.md).
        pkgs.ffmpeg
        pkgs.gitleaks
        pkgs.google-cloud-sdk
        pkgs.imagemagick
        pkgs.mermaid-cli
        pkgs.neovim
        # nodejs_26, not the nodejs alias (24.x). The Node security releases of
        # 2026-10-20 (22.23.4, 24.22.1, 26.12.1) remove emSign ECC Root CA - G3
        # from the built-in root store. At the locked nixpkgs rev the alias
        # still ships 24.21.0, because the 24.22.1 bump is in staging, and
        # nodejs_26 ships 26.12.1 (INFRA-264, docs/decisions/INFRA-264.md).
        # Node 26 becomes Active LTS on 2026-10-28. Keep the major attribute.
        # The alias moves with nixpkgs. This major is the fleet's Node major,
        # and NODE_VERSION in remote/install.sh has the same major.
        # infrastructure's runtime-pins check and
        # tests/remote/install-node.test.js compare the two (INFRA-230).
        # Move both together.
        pkgs.nodejs_26
        # In the system profile so the owner can find it for the Full Disk
        # Access grant: /run/current-system/sw/bin/bookmark-sync-launcher.
        bookmark-sync-launcher
        pkgs.google-clasp
        # OpenSSH with FIDO security key support, which Apple's build lacks
        # (docs/decisions/INFRA-321.md).
        pkgs.openssh
        pkgs.vim
        # Zsh plugins, sourced by zsh/.zshrc from /run/current-system/sw.
        # Pinned by flake.lock instead of cloned at a moving ref (DOT-34).
        pkgs.zsh-autosuggestions
        pkgs.zsh-completions
        pkgs.zsh-syntax-highlighting
        zxcvbn-cli
      ];

      # zsh-syntax-highlighting installs to share/zsh-syntax-highlighting,
      # which the system profile does not link by default.
      environment.pathsToLink = [ "/share/zsh-syntax-highlighting" ];

      # Watches ~/Downloads (e.g. HEIC files dropped in via AirDrop) and
      # converts them to JPG with `sips`. Declared here instead of a raw
      # .plist in ~/Library/LaunchAgents so it's version-controlled and
      # reapplied on every darwin-rebuild switch. See
      # nix-darwin/scripts/convert-heic.sh for the conversion logic.
      launchd.user.agents.heic-watch = {
        serviceConfig = {
          Label = "com.bryan.heicwatch";
          ProgramArguments = [ "${pkgs.bash}/bin/bash" "${./scripts/convert-heic.sh}" "${homeDir}/Downloads" ];
          WatchPaths = [ "${homeDir}/Downloads" ];
          StandardOutPath = "${homeDir}/Library/Logs/heic-watch-stdout.log";
          StandardErrorPath = "${homeDir}/Library/Logs/heic-watch-stderr.log";
          RunAtLoad = true;
        };
      };

      # Runs `agentsview serve` as a persistent background service so the web
      # UI survives logout/reboot without needing a terminal open. Port 58080
      # (not the 8080 default) avoids colliding with common dev-server ports.
      # Bound to the Mac's Tailscale address + --require-auth, so it's reachable
      # over the tailnet and from nowhere else (bearer token lives in
      # ~/.agentsview/config.toml, never committed) — see
      # scripts/agentsview-serve.sh for the port/host/auth setup, and for why
      # it waits for Tailscale rather than falling back to loopback.
      # --no-update-check skips its self-update ping, and
      # AGENTSVIEW_TELEMETRY_ENABLED=0 disables its PostHog usage-stats ping
      # (see LuLu prompt for agentsview connecting out to posthog/GitHub).
      # KeepAlive restarts it if it crashes, or if it exits because Tailscale
      # isn't up yet; RunAtLoad brings it back on every login, including after
      # a restart.
      launchd.user.agents.agentsview-serve = {
        serviceConfig = {
          Label = "com.bryan.agentsview-serve";
          ProgramArguments = [ "${pkgs.bash}/bin/bash" "${./scripts/agentsview-serve.sh}" ];
          EnvironmentVariables = {
            AGENTSVIEW_TELEMETRY_ENABLED = "0";
          };
          StandardOutPath = "${homeDir}/Library/Logs/agentsview-serve-stdout.log";
          StandardErrorPath = "${homeDir}/Library/Logs/agentsview-serve-stderr.log";
          RunAtLoad = true;
          KeepAlive = true;
        };
      };

      # Second, independent AgentsView job: pushes this Mac's session index
      # into the fleet's shared Postgres (`pg push --watch`), so it
      # shows up alongside every VM's on the fleet dashboard — additive
      # to agentsview-serve above, not a replacement for it. The connection
      # credential is deliberately NOT here (this repo is public); see
      # scripts/agentsview-pg-push.sh for where it comes from and what
      # happens when it is missing. KeepAlive/RunAtLoad match
      # agentsview-serve for the same reason: survive logout/reboot with no
      # terminal open.
      launchd.user.agents.agentsview-pg-push = {
        serviceConfig = {
          Label = "com.bryan.agentsview-pg-push";
          ProgramArguments = [ "${pkgs.bash}/bin/bash" "${./scripts/agentsview-pg-push.sh}" ];
          StandardOutPath = "${homeDir}/Library/Logs/agentsview-pg-push-stdout.log";
          StandardErrorPath = "${homeDir}/Library/Logs/agentsview-pg-push-stderr.log";
          RunAtLoad = true;
          KeepAlive = true;
        };
      };

      # Starts the local Rex server at login, so the Mac sessions are there when
      # the Rex app opens (docs/decisions/DOT-62.md). The script exits when the
      # server is up, and Rex keeps the server as a launchd job of its own.
      # KeepAlive runs the script again only after a failed start.
      launchd.user.agents.rex-server = {
        serviceConfig = {
          Label = "com.bryan.rex-server";
          ProgramArguments = [ "${pkgs.bash}/bin/bash" "${./scripts/rex-server-start.sh}" ];
          WorkingDirectory = homeDir;
          StandardOutPath = "${homeDir}/Library/Logs/rex-server-stdout.log";
          StandardErrorPath = "${homeDir}/Library/Logs/rex-server-stderr.log";
          RunAtLoad = true;
          KeepAlive.SuccessfulExit = false;
        };
      };

      # Starts the CI runner on this Mac at login (docs/decisions/DOT-64.md). The
      # script waits until the Mac has a tailnet address and the forge answers.
      # Then it runs ci-on, which starts the Lima VM and the runner in it. With
      # no tailnet or no forge the script exits 1, and KeepAlive runs it again
      # after ThrottleInterval. After a good start it does not run again before
      # the next login, so a runner that ci-off stopped stays stopped.
      # AbandonProcessGroup lets the VM continue after the script exits.
      launchd.user.agents.ci-runner = {
        serviceConfig = {
          Label = "com.bryan.ci-runner";
          ProgramArguments = [ "${pkgs.bash}/bin/bash" "${./scripts/ci-runner-start.sh}" ];
          WorkingDirectory = homeDir;
          StandardOutPath = "${homeDir}/Library/Logs/ci-runner-stdout.log";
          StandardErrorPath = "${homeDir}/Library/Logs/ci-runner-stderr.log";
          RunAtLoad = true;
          KeepAlive.SuccessfulExit = false;
          ThrottleInterval = 60;
          AbandonProcessGroup = true;
        };
      };

      # Copies the Chrome bookmarks into Safari, and iCloud carries them to the
      # iPhone (docs/decisions/DOT-63.md). launchd runs the sync when Chrome
      # saves its bookmarks, and each 30 minutes, which finds a bookmark that
      # was made in Safari. launchd starts bookmark-sync-launcher, so the
      # launcher is the program that needs access to the Safari folder and to
      # the Chrome data. The launcher runs the copy of the script below, which root
      # owns, with --scheduled: each run is a no-op until the owner ran the
      # first sync by hand. A change to the script reaches the schedule at the
      # next darwin-rebuild switch. The stowed ~/bin/bookmark-sync is for a
      # run by hand.
      environment.etc."bookmark-sync/bookmark-sync".source = ../bin/bin/bookmark-sync;
      launchd.user.agents.bookmark-sync = {
        serviceConfig = {
          Label = "com.bryan.bookmark-sync";
          ProgramArguments = [ "${bookmark-sync-launcher}/bin/bookmark-sync-launcher" ];
          WatchPaths = [ "${homeDir}/Library/Application Support/Google/Chrome/Default/Bookmarks" ];
          StartInterval = 1800;
          ProcessType = "Background";
          StandardOutPath = "${homeDir}/Library/Logs/bookmark-sync-stdout.log";
          StandardErrorPath = "${homeDir}/Library/Logs/bookmark-sync-stderr.log";
        };
      };

      # --- HOMEBREW CONFIGURATION START ---
      # This part installs/manages Homebrew itself
      nix-homebrew = {
        enable = true;
        # User owning the Homebrew prefix
        user = "bk";

        # Automatically migrate existing Homebrew installations
        autoMigrate = true;

        # Defaults to true, which writes `eval "$(brew shellenv)"` into
        # /etc/zshrc for every interactive shell. That runs after ~/.zprofile
        # and brew's path_helper moves /opt/homebrew/bin to the front, ahead
        # of ~/.local/bin (the direct herdr install) and ~/.bun/bin (the bun
        # globals). zsh/profile.zsh already sets Homebrew up — with a fallback
        # for the /nix mount race this integration lacks — so one owner, not
        # two.
        enableZshIntegration = false;

        # The third-party taps, from the pinned flake inputs (DOT-41).
        # mutableTaps = false makes Library/Taps one read-only store path.
        # `brew tap` and `brew update` cannot change it. The keys are lower
        # case, because Homebrew looks up the lower-case path.
        mutableTaps = false;
        taps = {
          # Hex dictation (see the casks list)
          "anomalyco/homebrew-tap" = inputs.homebrew-anomalyco-tap;
          # borders, which AeroSpace starts (see the brews list)
          "felixkratz/homebrew-formulae" = inputs.homebrew-felixkratz-formulae;
          # AeroSpace window manager (see the casks list)
          "nikitabobko/homebrew-tap" = inputs.homebrew-nikitabobko-tap;
        };
        # mutableTaps = false also sets HOMEBREW_NO_AUTO_UPDATE=1. Without
        # this, brew never refreshes the core formula and cask data from
        # Homebrew's API, and `brew outdated` stops showing core fixes.
        extraEnv.HOMEBREW_FORCE_API_AUTO_UPDATE = "1";
      };

      # This part manages the apps installed via Homebrew
      homebrew = {
        enable = true;
        # Uninstalls anything not listed here, so this list is the whole Homebrew
        # surface. "uninstall", not "zap": zap also deletes the cask's user data
        # (preferences, caches, app support), and with autoMigrate = true above
        # anything Homebrew learns about that isn't declared here would lose its
        # data on the next switch — the hand-installed Docker Desktop noted in
        # the casks list is exactly that shape. Undeclared casks still go; their
        # settings survive until someone removes them on purpose.
        onActivation.cleanup = "uninstall";
        # The same taps as nix-homebrew.taps above, so brew bundle never
        # taps or untaps one by hand (DOT-41).
        taps = builtins.attrNames config.nix-homebrew.taps;
        brews = [
          # Manage remote and local VMs
          "ansible"
          # Window border highlights for active/inactive windows. AeroSpace
          # starts it (after-startup-command in aerospace/.aerospace.toml).
          "FelixKratz/formulae/borders"
          # Better cat
          "bat"
          # Better top
          "btop"
          # Images in the terminal - Aliases to imgcat
          "chafa"
          "csvlens"
          "duckdb"
          # Disk usage visualization
          "dua-cli"
          "dust"
          # File explorer
          "eza"
          # Terminal file manager
          "fzf"
          # Terminal process manager
          "htop"
          # Go based disk space lookup tool - Fast (installed as `gdu-go` to avoid coreutils conflict)
          "gdu"
          "gh"
          "go"
          # Gmail export utility
          "gyb"
          # Git TUI - Makes single like add/commits easy
          "lazygit"
          # JSON data utility
          "jq"
          # Linux VMs on macOS. The CI runner VM is a Lima instance; bin/bin/ci-on,
          # ci-off and ci-status start, stop and show it (INFRA-534), and the
          # ci-runner agent above starts it at login (DOT-64).
          "lima"
          # Mac App Store CLI, for masApps below. Declared so the uninstall
          # cleanup never removes it.
          "mas"
          # System information
          "fastfetch"
          # Infrastructure as code - open source Terraform fork
          "opentofu"
          # Run a command across multiple ssh sessions
          "pdsh"
          # Sync files to/from cloud storage - used for Google Drive backups
          "rclone"
          # Recursive search
          "ripgrep"
          # Simple terminal
          "starship"
          # Link items in this repo into the home dir
          "stow"
          # Gitea CLI - a formula; the "tea" cask is the unrelated pkgx GUI (ossapp)
          "tea"
          # Puthon to Python
          "thefuck"
          # herdr (agent multiplexer) is deliberately NOT a brew any more. It
          # moved to a direct install in ~/.local/bin (see postActivation
          # below) because herdr's preview update channel is only offered to
          # direct installs — a Homebrew herdr refuses `herdr channel set
          # preview`. Re-adding it here would put a second, stable-only copy
          # on PATH behind ~/.local/bin and confuse `herdr update`.
          # (Tried the herdr-mx fork for its multi-remote single-sidebar view,
          # but its only build predates the upstream cursor-flicker fixes —
          # herdrdev/herdr #930/#967 — so reverted to upstream. Re-trial mx
          # once it rebases on >=0.7.3, or when native multi-remote lands: #334.)
          "tmux"
          # Show files in a directory in a tree
          "tree"
          # Download stuff
          "wget"
          # YubiKey Manager CLI. Checks and configures the FIDO key that the
          # nix OpenSSH above signs with (docs/decisions/INFRA-321.md):
          # `ykman fido info`.
          "ykman"
          # Jump around directories
          "zoxide"
        ];
        casks = [
          "1password"
          "1password-cli"
          "agentsview"
          # Alfred is NOT managed here. Alfred 6 is installed by hand from
          # alfredapp.com as /Applications/Alfred 6.app, and it updates itself.
          # Homebrew has no Alfred 6 cask yet: the "alfred" cask installs
          # Alfred 5.app, and both apps use the bundle ID
          # com.runningwithcrayons.Alfred. Re-adding that cask puts Alfred 5
          # back beside Alfred 6. When an Alfred 6 cask ships, switch to it.
          # Hex dictation, from Anomaly's tap. Hex 3 moved from kitlangton/Hex
          # (cask kitlangton-hex, bundle com.kitlangton.hex2) to anomalyco/hex,
          # and the old app no longer updates. Both casks install
          # /Applications/Hex.app, so the swap was done by hand once: uninstall
          # the old cask, then install this one (docs/decisions/DOT-39.md). The
          # dictation hotkey is set by scripts/hex.sh.
          "anomalyco/tap/hex"
          "audacity"
          "claude"
          "cursor"
          # Container runtime — NOT managed here. Docker Desktop is installed
          # manually from the official .dmg, so there is no Caskroom entry and
          # brew would install a second copy alongside it. Adding the
          # "docker" cask (now renamed "docker-desktop" upstream) would
          # conflict with the manual install; grab updates from Docker instead.
          # Backup CLI
          "duplicacy-cli"
          # Monospace fonts to try in Ghostty with ghostty-font (installed in
          # postActivation below). They have to be declared: in September 2026
          # they were brew-installed by hand, and the next switch's cleanup
          # uninstalled every one, so Ghostty fell back to its built-in font on
          # the next restart. JetBrains Mono needs no cask; Ghostty embeds it.
          "font-0xproto"
          "font-cascadia-code"
          "font-commit-mono"
          "font-dejavu"
          "font-fira-code"
          "font-geist-mono"
          "font-hack"
          "font-ibm-plex-mono"
          "font-inconsolata"
          "font-intel-one-mono"
          "font-iosevka"
          "font-maple-mono"
          "font-martian-mono"
          "font-monaspace"
          "font-source-code-pro"
          "font-victor-mono"
          "ghostty"
          "google-chrome"
          "keycastr"
          # Audible audiobook manager
          "libation"
          # Open-source firewall (Objective-See)
          "lulu"
          # Finder alternative
          "marta"
          "neovide-app"
          "nikitabobko/tap/aerospace"
          "obsidian"
          "raspberry-pi-imager"
          "shottr"
          "tailscale-app"
          "visual-studio-code"
        ];
        # Mac App Store apps, installed with `mas` (declared in brews above).
        # The App Store must already be signed in, and mas can
        # only install an app the Apple ID has "gotten" once, so Xcode's first
        # install may have to be clicked through in the App Store by hand.
        # After that, pointing xcode-select at Xcode and accepting its license
        # are one-time manual steps (docs/SETUP.md), not activation work.
        # The uninstall cleanup above covers this list too: brew bundle runs
        # `mas uninstall` on any App Store app not declared here, so an app
        # installed from the App Store by hand is removed on the next switch.
        masApps = {
          # Full Xcode: the macOS SDKs, simulators and signing that the
          # Command Line Tools alone do not have
          Xcode = 497799835;
          "Amazon Kindle" = 302584613;
          "Brother P-touch Editor" = 1453365242;
          ColorSlurp = 1287239339;
          "Copy 'Em" = 876540291;
        };
      };
      # --- HOMEBREW CONFIGURATION END ---

      # Necessary for using flakes on this system.
      nix.settings.experimental-features = "nix-command flakes";

      # Allow Touch ID for sudo authentication prompts.
      security.pam.services.sudo_local.touchIdAuth = true;

      # macOS system configs
      # Application firewall. macOS keeps a per-app allow/block list that this
      # module does not touch (the rapportd entry below is set in
      # postActivation); these five switches are the global ones. "Block all
      # incoming connections" overrides the per-app list and stops AirDrop
      # (sharingd) from receiving, so it stays off. Stealth mode does not
      # affect AirDrop, which discovers peers over AWDL with Bonjour, so it
      # stays on. Declared here so a click in System Settings cannot silently
      # bring "block all" back; every switch re-applies this state.
      networking.applicationFirewall = {
        enable = true;
        blockAllIncoming = false;
        allowSigned = true;
        allowSignedApp = true;
        enableStealthMode = true;
      };

      system.defaults = {
        dock = {
          autohide = true;
          mineffect = "scale";
          persistent-apps = [ ];
        };
        finder.AppleShowAllExtensions = true;
        # Hide all desktop icons so files placed on the Desktop don't clutter it visually.
        finder.CreateDesktop = false;
        NSGlobalDomain.ApplePressAndHoldEnabled = false;

        # Disable the system-wide "Minimize All" shortcut (⌥⌘M). macOS app-menu
        # key equivalents have no "unbind" value, so we reassign the menu item to
        # an unused combo (⌃⌥⇧⌘M) to free up ⌥⌘M. NSUserKeyEquivalents maps the
        # menu item *title* → shortcut, so the key is case-sensitive and must
        # match exactly what macOS shows in the Window menu ("Minimize All" — the
        # alternate item revealed when Option is held). Placed under
        # CustomUserPreferences.NSGlobalDomain so it applies to all applications
        # (System Settings → Keyboard → Keyboard Shortcuts → App Shortcuts, app
        # "All Applications"). Shortcut syntax: @ Cmd, ~ Opt, ^ Ctrl, $ Shift.
        CustomUserPreferences.NSGlobalDomain.NSUserKeyEquivalents = {
          "Minimize All" = "^~$@m";
        };

        # Rex terminal (the rex package in docs/STRUCTURE.md). Rex keeps the
        # settings of its app in this preferences domain, not in init.lua, so
        # stow cannot carry them. Each key here is one row of the Settings
        # window of Rex. Rex does not document the key names. They come from
        # the app itself, so check them again after a major Rex release.
        # Rex reads these keys when it starts. After a switch changes one,
        # quit Rex and open it again.
        CustomUserPreferences."com.superlogical.rex" = {
          # Settings > Terminal > Selection > Copy on Selection. A selection in
          # a terminal goes to the clipboard with no copy key.
          "Workspace.terminalCopyOnSelect" = true;
          # Settings > Terminal > Typography > Terminal font and Font size.
          # The same font and size that Ghostty shows, so a Rex pane and a
          # Ghostty window look the same. The value is the family name.
          # Ghostty gets 0xProto from ~/.config/ghostty/font.ghostty, the
          # untracked override that ghostty-font writes. The tracked Ghostty
          # config names Monaco. After `ghostty-font reset`, or a new choice
          # there, change this value to match. The font-0xproto cask in the
          # casks list installs the font.
          "Workspace.terminalFontName" = "0xProto";
          "Workspace.terminalFontPointSize" = 16.0;
          # Settings > Interface > Appearance > Color Scheme. Rex follows the
          # light or dark appearance of macOS, as Ghostty does. The theme for
          # each appearance is data, which this block cannot write, so
          # scripts/rex-themes.mjs writes it in postActivation below.
          "Workspace.appearance" = "system";
          # Settings > Terminal > Cursor > Cursor style. A block cursor, as
          # `cursor-style = block` gives in Ghostty. The other values are
          # "bar" and "underline". Force style stays off, so a program can
          # still change the shape. The cursor shader stays off too: the
          # shader file that the Ghostty config names does not exist, so
          # Ghostty shows no trail.
          "Workspace.terminalCursorStyle" = "block";
          # Settings > Interface > Panes > Pane style. The other choice in
          # the app is Compact.
          "Workspace.paneDensity" = "comfortable";
          # Settings > Interface > Active Pane. Rex draws a line on the edges
          # of the pane that has the focus, so the eye finds that pane in a
          # tab with splits. Herdr marks its active pane with its accent
          # color. The color is red from the terminal palette, so its tone
          # comes from the theme. The app can also use its accent or the
          # color of the terminal text. With "fade", the line fades out on
          # the old pane and in on the new one. The app can also move the
          # line, or change it at once.
          "Workspace.showsActivePaneBorder" = true;
          "Workspace.activePaneBorderColor" = "red";
          "Workspace.activePaneBorderTransition" = "fade";
          # Settings > Interface > Inactive Panes. A pane that does not have
          # the focus is fainter than the one that does. The first value is
          # for the content of the pane, and the second is for its surface.
          # The owner set the two sliders by eye on 2026-12-14. The values
          # here are those, to two decimal places.
          "Workspace.inactivePaneContentOpacity" = 0.82;
          "Workspace.inactivePaneSurfaceOpacity" = 0.46;
          # Settings > Notifications > Program Activity. A program in a Rex
          # terminal, such as a coding agent, reports a status: working,
          # blocked, error or done. With these three keys Rex sends a macOS
          # notification when it is in the background, plays a sound, and
          # shows a count on its Dock icon. Herdr does the same with its
          # system toast and its sound. The switches for each status are
          # data, so scripts/rex-activity.mjs writes them in postActivation
          # below. Rex has no rule for a command that only runs for a long
          # time, as `notify-on-command-finish` is in Ghostty.
          "Workspace.showsProgramActivityNotifications" = true;
          "Workspace.playsProgramActivitySounds" = true;
          "Workspace.showsProgramActivityDockBadge" = true;
          # Settings > Notifications > System Notifications > Terminal
          # notifications. A program can send a notification of its own with
          # OSC 9 or OSC 777, as it can in Ghostty.
          "Workspace.allowsTerminalNotifications" = true;
          # Links open in the default browser, never in a Quick Look panel
          # (DOT-56). The terminal view of Rex comes from Ghostty. On a force
          # click, it shows the link in a Quick Look panel. A force click is a
          # firm trackpad press, and a cmd-click often becomes one. That panel is not the
          # browser, so it has none of the sign-ins of the browser. The view
          # does this only when com.apple.trackpad.forceClick is true. This
          # key sets it to false in the Rex domain only, and the app domain
          # comes before the global domain. Force click and Look Up stay on
          # in every other app. A cmd-click then opens the link with the
          # default browser, which is Chrome. cmd+y (client.quick_look)
          # still opens Quick Look when you ask for it.
          "com.apple.trackpad.forceClick" = false;
        };
      };

      # Accessibility: hold Control and scroll to zoom.
      # Spotlight: Cmd+Space → Option+Space (see scripts/spotlight-option-space-hotkey.sh).
      system.activationScripts.postActivation.text = ''
        ln -sf ${pkgs.neovim}/bin/nvim /usr/local/bin/nvim
        /usr/bin/defaults write com.apple.universalaccess closeViewScrollWheelToggle -bool true
        /usr/bin/defaults write com.apple.universalaccess closeViewScrollWheelModifiersInt -int 262144
        # AirDrop receiving mode: "Contacts Only" so only devices signed in to an
        # Apple ID in the owner's Contacts (the owner's own phone included) can
        # see this Mac. It is the macOS default, written here so it survives a
        # change in System Settings. The key is per user, so it runs as bk.
        /usr/bin/sudo -Hu bk /usr/bin/defaults write com.apple.sharingd DiscoverableMode -string "Contacts Only" || echo "postActivation: could not set the AirDrop receiving mode" >&2
        # Continuity daemon (rapportd): allow incoming connections. When an
        # iPhone sends to one of its owner's own devices, it opens the
        # connection to rapportd on the Mac. With rapportd on the firewall's
        # per-app block list the phone shows "waiting" then "failed", while
        # Mac-to-phone works because the Mac opens that connection itself.
        # The nix-darwin module does not manage per-app entries, so the rule
        # is set here. --add is only needed when the daemon is not yet listed.
        /usr/libexec/ApplicationFirewall/socketfilterfw --listapps | /usr/bin/grep -q /usr/libexec/rapportd \
          || /usr/libexec/ApplicationFirewall/socketfilterfw --add /usr/libexec/rapportd >/dev/null \
          || echo "postActivation: could not add rapportd to the firewall list" >&2
        /usr/libexec/ApplicationFirewall/socketfilterfw --unblockapp /usr/libexec/rapportd >/dev/null || echo "postActivation: could not allow incoming connections for rapportd; AirDrop from the phone will fail" >&2
        ${pkgs.bash}/bin/bash ${./scripts/spotlight-option-space-hotkey.sh}
        # Rex themes: copy two Ghostty themes into Rex and select them, so a
        # Rex pane has the colors of a Ghostty window in light and in dark
        # appearance. The two names must be the names in the `theme =` line of
        # ghostty/.config/ghostty/config; tests/nix-darwin/rex-themes.test.js
        # fails when they differ. The script reads the theme files from the
        # Ghostty cask, and it changes only the entries for these two themes.
        # Rex reads the result when it starts.
        /usr/bin/sudo -Hu bk ${bun}/bin/bun ${./scripts/rex-themes.mjs} --light Dawnfox --dark Nightfox || echo "postActivation: rex-themes could not write the Rex themes" >&2
        # Rex program activity: for the blocked, error and done statuses,
        # turn on the tab mark, the notification, the sound and the Dock
        # badge. The script keeps the sound that the owner chose for a
        # status, and it does not touch the working status. Rex reads the
        # result when it starts.
        /usr/bin/sudo -Hu bk ${bun}/bin/bun ${./scripts/rex-activity.mjs} || echo "postActivation: rex-activity could not write the Rex status settings" >&2
        # Karabiner-Elements writes ~/.config/karabiner/karabiner.json again when
        # a setting changes in its window, and that replaces the stow link with
        # a real file. Stow then finds a conflict, and it links all packages or
        # none, so no new tracked file reaches $HOME. That was the state from
        # 2026-11-19 to 2026-12-14. scripts/karabiner-relink.mjs runs before
        # stow. When the real file holds the same settings as the tracked file,
        # it puts the link back. When the settings differ, it changes nothing
        # and says what to do, because only the owner knows which file is
        # correct.
        /usr/bin/sudo -Hu bk ${bun}/bin/bun ${./scripts/karabiner-relink.mjs} || echo "postActivation: karabiner.json is a real file with settings that are not in the repo, so stow links nothing; see the karabiner-relink lines above" >&2
        # Link this repo's dotfiles into $HOME via GNU Stow. This package list is
        # the canonical source of truth for what gets stowed — docs/STRUCTURE.md
        # describes each package but does NOT re-list the tokens, to avoid drift.
        # All packages are stowed together in one invocation so Stow links into
        # existing ~/.config/<app> paths instead of trying to replace all of
        # ~/.config. `|| echo … >&2` so a pre-existing real file (a stow
        # conflict) doesn't abort activation but does land in the switch log —
        # the earlier `|| true` made a broken stow indistinguishable from a
        # clean one.
        #
        # --no-folding is load-bearing, not a style choice. Without it Stow links
        # a whole directory when the target doesn't exist yet — so ~/.claude/commands,
        # ~/.cursor/skills and ~/.gemini were single symlinks INTO this repo, and
        # every file an app wrote there landed in the working tree of a PUBLIC
        # repo. Only hand-maintained .gitignore rules kept them unpublished, and
        # each new plugin needed a new rule. --no-folding creates real directories
        # and symlinks only leaf files, so an app writing a new file writes it to
        # $HOME, where it belongs. This supersedes the old herdr-only `mkdir -p`
        # guard, which solved the same problem for exactly one package.
        #
        # -R (restow) is required to undo folds that already exist: plain
        # --no-folding leaves an existing directory symlink alone. Restow is
        # idempotent, so it is safe on every activation.
        #
        # bin, nvim and claude were stowed by hand and never declared here, which
        # is how ~/.claude/commands became an unmanaged fold into the repo. The
        # list is only a source of truth if it is complete.
        /usr/bin/sudo -Hu bk ${pkgs.stow}/bin/stow -R --no-folding -v -d /Users/bk/src/dotfiles -t /Users/bk ghostty wezterm karabiner zsh vim git starship aerospace gemini cursor tmux herdr rex claude nvim bin || echo "postActivation: stow reported a conflict; run it by hand to see which file" >&2
        # Point this checkout's git hooks at the tracked .githooks/, whose
        # pre-commit runs gitleaks (installed above) over staged changes. This
        # repo is public, so a secret has to be stopped before it is committed,
        # not after. core.hooksPath is per-clone config that git never tracks,
        # so without this line the hook exists in the tree but never runs.
        /usr/bin/sudo -Hu bk ${pkgs.git}/bin/git -C /Users/bk/src/dotfiles config core.hooksPath .githooks || echo "postActivation: could not set core.hooksPath; the gitleaks pre-commit hook is not active" >&2
        # Remove the quarantine flag from the casks that launchd runs, such as
        # duplicacy-cli for the Obsidian backup. With the flag, Gatekeeper
        # kills the tool on its first launch from launchd. The script clears
        # only files that are notarized and signed by the expected team. The
        # brew() wrapper in zsh/aliases-macos.zsh runs it after a manual
        # upgrade. This line runs it after stow puts it in ~/bin.
        /usr/bin/sudo -Hu bk /Users/bk/bin/unquarantine-casks || echo "postActivation: unquarantine-casks left a cask in quarantine; a launchd job that runs it can fail" >&2
        # Claude Code managed settings (DOT-43): the file that claudeManagedSettings
        # above builds. Root-owned and mode 644, so a session that runs as bk
        # reads it and only root writes it. `install` copies a fresh file on
        # every switch, so a hand edit lasts until the next rebuild.
        /usr/bin/install -d -m 755 -o root -g wheel "/Library/Application Support/ClaudeCode" || echo "postActivation: could not create the Claude Code managed settings directory" >&2
        /usr/bin/install -m 644 -o root -g wheel ${claudeManagedSettings} "/Library/Application Support/ClaudeCode/managed-settings.json" || echo "postActivation: could not write the Claude Code managed settings" >&2
        /usr/bin/sudo -Hu bk ${bun}/bin/bun -e "
          const { readFileSync, writeFileSync, mkdirSync } = require('fs');
          const dir = process.env.HOME + '/.claude';
          const file = dir + '/settings.json';
          let cfg = {};
          try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch(_) {}
          cfg.preferredNotifChannel = 'terminal_bell';
          // No telemetry and no error reports. Other env entries stay.
          // zsh/profile.zsh exports the same two, and remote/install.sh sets
          // them on the VMs. CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is not
          // set, because it also stops the updater of the native install.
          // A switch after PR #150 wrote it, so the merge removes it.
          cfg.env = Object.assign(cfg.env || {}, {
            DISABLE_TELEMETRY: '1',
            DISABLE_ERROR_REPORTING: '1',
          });
          delete cfg.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
          // Status line: the stowed claude/.claude/statusline.mjs, which shows
          // the context window use. remote/install.sh sets the same value;
          // tests/claude/statusline.test.js fails when the two differ.
          cfg.statusLine = { type: 'command', command: 'bun ~/.claude/statusline.mjs' };
          cfg.permissions = cfg.permissions || {};
          // User-level permission mode for Claude Code on this Mac. This is the
          // effective default in every project that does not set its own. This
          // repo sets none, so 'auto' applies here too (DOT-44).
          // Recorded in docs/security-baseline.md (pass 2, accepted).
          // The fleet does not set this — remote/install.sh leaves the mode at
          // Claude Code's own default.
          cfg.permissions.defaultMode = 'auto';
          // Standard plugins enabled on every machine, from this repo's own
          // marketplace (_agent/marketplace), which pins each plugin to an
          // upstream commit; scripts/audit-pins.mjs watches the pin (DOT-36).
          // The unpinned frontend-design@claude-plugins-official that earlier
          // switches enabled is removed so only the pinned copy loads.
          // A change here fails tests/invariants/plugin-sources.test.js.
          cfg.extraKnownMarketplaces = cfg.extraKnownMarketplaces || {};
          cfg.extraKnownMarketplaces['dotfiles'] = { source: { source: 'directory', path: '/Users/bk/src/dotfiles/_agent/marketplace' } };
          cfg.enabledPlugins = cfg.enabledPlugins || {};
          delete cfg.enabledPlugins['frontend-design@claude-plugins-official'];
          cfg.enabledPlugins['frontend-design@dotfiles'] = true;
          mkdirSync(dir, { recursive: true });
          writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
        "
        /usr/bin/sudo -Hu bk ${bun}/bin/bun ${./scripts/sync-claude-skills.mjs}
        # Phone push hooks (INFRA-471): bin/bin/agent-notify, which stow links
        # into ~/bin above, merges its Notification and Stop hooks into
        # ~/.claude/settings.json and its PermissionRequest and Stop hooks into
        # ~/.codex/hooks.json. Other hooks stay. The topic is not in the repo:
        # `agent-notify --setup` writes it to ~/.config/agent-notify/env one
        # time on each machine. See docs/decisions/INFRA-471.md.
        /usr/bin/sudo -Hu bk ${bun}/bin/bun /Users/bk/bin/agent-notify --install-hooks || echo "postActivation: agent-notify could not install the agent hooks" >&2
        # npm globals via bun, not nix: wrangler and vite ship faster than
        # nixpkgs packages them. Claude Code is not one of them: it is the
        # native install, which updates itself (see environment.systemPackages). Each is pinned to an exact version
        # so a rebuild installs code that was chosen, not whatever npm served
        # that minute — the same posture as the bun pin in remote/install.sh.
        # Pinning trades auto-freshness for review, so the pin has to be
        # watched: scripts/audit-pins.mjs reads these lines and reports when
        # one falls behind. Bump here, deliberately. `|| echo … >&2`, not
        # `|| true`, so an offline or failed install shows in the switch log
        # instead of silently leaving the old version in place.
        /usr/bin/sudo -Hu bk env PATH="/Users/bk/.bun/bin:$PATH" ${bun}/bin/bun install -g wrangler@4.129.0 || echo "postActivation: wrangler install failed (offline?)" >&2
        /usr/bin/sudo -Hu bk env PATH="/Users/bk/.bun/bin:$PATH" ${bun}/bin/bun install -g vite@8.2.2 || echo "postActivation: vite install failed (offline?)" >&2
        # ghostty-font: live Ghostty font trials, A/B compare and Elo ranking.
        # It lives on the forge (git.bck.dev/bkennedy/ghostty-font) and installs
        # from its public GitHub mirror, so activation needs no forge
        # credentials. Pinned to a commit rather than a tag, because a tag can
        # be moved; audit-pins.mjs compares it to the newest tag's commit. The
        # ghostty package's config includes the override file it writes.
        #
        # Bun will not install this package name at a new git ref over an old
        # one: it reads the two resolutions as a dependency loop and fails with
        # DependencyLoop (bun 1.3.13), which is precisely what bumping the pin
        # asks of it, and --force does not help. Clearing the stale global entry
        # and installing again is the way through — but only for that error.
        # `bun remove` needs no network and would succeed, so retrying on any
        # failure would throw away a working install whenever the switch ran
        # offline, leaving the machine with no ghostty-font at all. Branch on
        # the error text so an offline switch keeps the copy it already has.
        if out=$(/usr/bin/sudo -Hu bk env PATH="/Users/bk/.bun/bin:$PATH" ${bun}/bin/bun install -g github:bryankennedy/ghostty-font#733bfdbdb73b6eab3cf11ea710c92e99101e5f6b 2>&1); then
          printf '%s\n' "$out"
        else
          printf '%s\n' "$out" >&2
          case "$out" in
            *DependencyLoop*)
              /usr/bin/sudo -Hu bk env PATH="/Users/bk/.bun/bin:$PATH" ${bun}/bin/bun remove -g ghostty-font \
                && /usr/bin/sudo -Hu bk env PATH="/Users/bk/.bun/bin:$PATH" ${bun}/bin/bun install -g github:bryankennedy/ghostty-font#733bfdbdb73b6eab3cf11ea710c92e99101e5f6b \
                || echo "postActivation: ghostty-font reinstall after clearing the stale pin failed" >&2
              ;;
            *)
              echo "postActivation: ghostty-font install failed (offline?)" >&2
              ;;
          esac
        fi
        # Impeccable design skills (impeccable.style) for Claude Code, installed
        # into ~/.claude/skills/impeccable — a real directory in $HOME, not this
        # repo, so nothing lands in the public working tree. Goes through a
        # wrapper script (not a bare `bun x impeccable install`) for two
        # reasons: the CLI's own downloader can't follow the redirect chain its
        # bundle URL uses, and — the one that matters — the bundle becomes
        # agent instructions on every switch, so the script pins it to a
        # release tag and verifies the asset's SHA-256 before the CLI unpacks
        # it, and pins the CLI version too. See scripts/impeccable-install.mjs
        # for the pins, the bump procedure and the install flags. Re-running
        # is an update check (no-op when current). audit-pins.mjs watches the
        # skill tag like the npm pins above.
        /usr/bin/sudo -Hu bk env PATH="/Users/bk/.bun/bin:$PATH" ${bun}/bin/bun ${./scripts/impeccable-install.mjs} || echo "postActivation: impeccable install failed (offline, or the pinned bundle hash no longer matches)" >&2
        # herdr: direct install, bootstrapped once. Homebrew's herdr is
        # stable-only (`herdr channel set preview` refuses it), so the binary
        # lives in ~/.local/bin — ahead of /opt/homebrew/bin on PATH via
        # zsh/profile.zsh — and updates itself from herdr.dev via `herdr
        # update`. Runs only when the binary is absent: a pinned re-download
        # here would fight the self-updater and silently downgrade whatever
        # `herdr update` last installed. The channel itself is config, not
        # install state — herdr/.config/herdr/config.toml carries
        # `[update] channel`. The curl|sh trust decision is recorded in
        # docs/security-baseline.md ("The Mac's herdr bootstrap …").
        /usr/bin/sudo -Hu bk env PATH="/usr/bin:/bin:${pkgs.curl}/bin" sh -c 'test -x /Users/bk/.local/bin/herdr || curl -fsSL https://herdr.dev/install.sh | sh' || echo "postActivation: herdr bootstrap failed (offline?)" >&2
      '';

      # Set Git commit hash for darwin-version.
      system.configurationRevision = self.rev or self.dirtyRev or null;

      # Used for backwards compatibility.
      system.stateVersion = 6;

      # The platform the configuration will be used on.
      nixpkgs.hostPlatform = "aarch64-darwin";
    };
  in
  {
    # Build darwin flake using:
    # $ darwin-rebuild build --flake .#simple
    darwinConfigurations."simple" = nix-darwin.lib.darwinSystem {
      # We must include the nix-homebrew module here
      modules = [
        configuration
        nix-homebrew.darwinModules.nix-homebrew
      ];
    };
  };
}
