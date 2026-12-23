-- Rex configuration.
-- This file holds the key bindings from ~/.tmux.conf.
-- The Herdr, Ghostty and WezTerm files gave no key bindings that Rex can use.

-- tmux prefix: ctrl+a. Each tmux prefix binding is a sequence that starts with ctrl+a.

-- ~/.tmux.conf:50 send the prefix key to the program in the pane.
rex.bind("ctrl+a>ctrl+a", "pane.send_key", { key = "ctrl+a" })

-- ~/.tmux.conf:53 reload the configuration.
rex.bind("ctrl+a>r", "client.config.reload")

-- ~/.tmux.conf:56-57 split the pane.
rex.bind("ctrl+a>shift+\\", "pane.split", { direction = "right" })
rex.bind("ctrl+a>-", "pane.split", { direction = "down" })

-- ~/.tmux.conf:62 open a new tab.
rex.bind("ctrl+a>c", "client.tab.new")

-- ~/.tmux.conf:69 open a new tab. The ssh commands and the split are not migrated.
rex.bind("ctrl+a>shift+p", "client.tab.new")

-- ~/.tmux.conf:72-75 focus a pane with the vi direction keys.
rex.bind("ctrl+a>h", "pane.focus", { direction = "left" })
rex.bind("ctrl+a>j", "pane.focus", { direction = "down" })
rex.bind("ctrl+a>k", "pane.focus", { direction = "up" })
rex.bind("ctrl+a>l", "pane.focus", { direction = "right" })

-- ~/.tmux.conf:78-81 resize the pane, one step for each sequence.
rex.bind("ctrl+a>shift+left", "pane.resize", { amount = 5, direction = "left" })
rex.bind("ctrl+a>shift+right", "pane.resize", { amount = 5, direction = "right" })
rex.bind("ctrl+a>shift+up", "pane.resize", { amount = 5, direction = "up" })
rex.bind("ctrl+a>shift+down", "pane.resize", { amount = 5, direction = "down" })

-- The repeat mode replaces `bind -r` from tmux. Rex has no repeat timer.
-- Press ctrl+a, then ctrl+r, to enter the mode. Press enter or escape to leave it.
rex.mode("repeat", { exclusive = true })
rex.bind("ctrl+a>ctrl+r", "client.mode.enter", { name = "repeat" })
rex.bind("repeat/enter", "client.mode.exit")
rex.bind("repeat/escape", "client.mode.exit")

-- ~/.tmux.conf:78-81 resize the pane again and again in the repeat mode.
rex.bind("repeat/shift+left", "pane.resize", { amount = 5, direction = "left" })
rex.bind("repeat/shift+right", "pane.resize", { amount = 5, direction = "right" })
rex.bind("repeat/shift+up", "pane.resize", { amount = 5, direction = "up" })
rex.bind("repeat/shift+down", "pane.resize", { amount = 5, direction = "down" })

-- Open a second app window, show a local session in it, and give it the focus.
--
-- The session is the one with the label `local`. The action creates it only
-- when it is missing. `session=LABEL` names another session. `client=LABEL`
-- names the app when the action runs from the CLI.
--
-- The Rex app runs an action on the Mac, but a `rex.call` goes to the server
-- of the focused session, which can be a VM. So the action runs the `rex` CLI,
-- which uses the server of this machine when no REX_ variable names another.
--
-- The app starts its server with a PATH that does not hold `rex`, so the
-- action uses the CLI inside Rex.app. On a VM, `rex` is on the PATH.
local APP_CLI = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"

local function rex_cli()
  local file = io.open(APP_CLI, "r")
  if file == nil then return "rex" end
  file:close()
  return APP_CLI
end

-- Runs the CLI against the server of this machine and returns its JSON output.
local LOCAL_ENV = { REX_SERVER = false, REX_SESSION = false, REX_BLOCK = false, REX_CLIENT = false }

local function local_rex(...)
  local out, err = rex.exec({ rex_cli(), ... }, { env = LOCAL_ENV, timeout = 10 })
  if out == nil or not out.ok then
    error("the local rex command failed: " .. tostring(err or out.stderr), 0)
  end
  return rex.json.decode(out.stdout)
end

local function local_session(label)
  for _, s in ipairs(local_rex("ls", "--json").sessions or {}) do
    if s.label == label then return s.session_id end
  end
  return local_rex("new", label, "--cwd", os.getenv("HOME"), "--json").session_id
end

-- Opens the window, then shows the session in it. The second command starts
-- when the new window has the focus, so the session goes to that window.
-- `rex.client.queue` can put the session in the first window instead, behind
-- the new one. The commands run detached, so the action does not wait for the
-- app that waits for the action. They need Remote Control in the Rex app.
local OPEN_AND_SHOW = [[
"$1" -C "$2" do client.window.new && "$1" -C "$2" do session.select session_id="$3"
]]

rex.action({
  name = "local_window",
  title = "Open a Local Window",
  description = "Opens a second window and shows the `local` session of this machine.",
  category = "Sessions",
  args = { session = "string?", client = "string?" },
  run = function(ctx, args)
    if ctx.client_id == nil then error("local_window needs the Rex app", 0) end
    local id = local_session(args.session or "local")
    local client = args.client or ctx.client_id
    local _, err = rex.exec.start(
      { "/bin/sh", "-c", OPEN_AND_SHOW, "sh", rex_cli(), client, id },
      { env = LOCAL_ENV, detach = true }
    )
    if err ~= nil then error("could not open the window: " .. tostring(err), 0) end
  end,
})
rex.bind("ctrl+a>shift+n", "local_window")

-- Default sessions (INFRA-450).
--
-- The `bootstrap` action creates each default session that the server does
-- not have. It finds a session by its label, so a second run creates nothing.
-- Run it with `rex do bootstrap`. Use `rex do bootstrap dry_run=true` to see
-- what it would create. `file=PATH` reads another list, for a test.
-- bin/bin/rex-up runs it on this machine and on each
-- registered host.
--
-- The list of sessions is not in this file, because it is different on each
-- machine. The action reads it from sessions.json in the Rex config
-- directory. That file is not tracked here. A machine with no such file gets
-- one session, `scratch`. The file has this form:
--
--   { "sessions": [
--       { "label": "agent", "kind": "agent", "cwd": "~/src/app" },
--       { "label": "ops", "kind": "shell" } ] }
--
-- A session has one window. The kind sets what the window holds:
--   shell  one terminal.
--   agent  two terminals side by side. The left one starts Claude Code.
-- Rex shows the status of an agent for each tab, so an agent session holds
-- one agent only. `cwd` is optional, and the default is the home directory.
--
-- The action passes no environment and no secret to a terminal. Rex saves
-- the command line of a program that it can resume as plain text.
local SHELL_FLAVOR = "com.superlogical.terminal.shell"
local SESSION_KINDS = { shell = true, agent = true }
local DEFAULT_SESSIONS = { { label = "scratch", kind = "shell" } }

local function sessions_file()
  local dir = os.getenv("XDG_CONFIG_HOME")
  if dir == nil or dir == "" then dir = os.getenv("HOME") .. "/.config" end
  return dir .. "/rex/sessions.json"
end

-- The sessions that this machine must have. A file that is wrong stops the
-- action with a message, so a bad list never creates a session.
local function wanted_sessions(from)
  local path = from or sessions_file()
  local file = io.open(path, "r")
  if file == nil then
    if from ~= nil then error("could not read " .. path) end
    return DEFAULT_SESSIONS
  end
  local text = file:read("*a")
  file:close()
  local ok, data = pcall(rex.json.decode, text)
  if not ok or type(data) ~= "table" or type(data.sessions) ~= "table" then
    error(path .. " must hold a JSON object with a `sessions` list")
  end
  local seen = {}
  for i, s in ipairs(data.sessions) do
    local where = path .. ": session " .. i
    if type(s) ~= "table" or type(s.label) ~= "string" or s.label == "" or #s.label > 128 then
      error(where .. " must have a `label` of 1 to 128 characters")
    end
    if not SESSION_KINDS[s.kind] then
      error(where .. " (" .. s.label .. ") must have the `kind` shell or agent")
    end
    if s.cwd ~= nil and (type(s.cwd) ~= "string" or s.cwd == "") then
      error(where .. " (" .. s.label .. ") has a `cwd` that is not a path")
    end
    if seen[s.label] then error(where .. " repeats the label " .. s.label) end
    seen[s.label] = true
  end
  return data.sessions
end

-- Rex does not expand `~` in the directory of a new terminal, so a path
-- such as ~/src/app becomes a full path here.
local function full_path(path)
  if path == "~" or path:sub(1, 2) == "~/" then
    return os.getenv("HOME") .. path:sub(2)
  end
  return path
end

local function terminal(cwd, input)
  local block = { flavor = SHELL_FLAVOR }
  if cwd ~= nil or input ~= nil then
    block.options = { cwd = cwd and full_path(cwd), initial_input = input }
  end
  return rex.layout.block(block)
end

local function session_layout(s)
  if s.kind == "agent" then
    -- The shell types the command, so Claude Code runs below an interactive
    -- shell. When the agent stops, the terminal stays open.
    return rex.layout.horizontal(0.5, terminal(s.cwd, "claude\n"), terminal(s.cwd))
  end
  return terminal(s.cwd)
end

rex.action({
  name = "bootstrap",
  title = "Create the Default Sessions",
  description = "Creates each default session of this machine that is missing.",
  category = "Sessions",
  args = { dry_run = "boolean?", file = "string?" },
  run = function(_, args)
    local wanted = wanted_sessions(args.file)
    local listed, err = rex.call("session.list")
    if listed == nil then error("could not list the sessions: " .. tostring(err)) end
    local present = {}
    for _, s in ipairs(listed.sessions or {}) do present[s.label] = true end

    local result = { expected = {}, missing = {}, created = {} }
    for _, s in ipairs(wanted) do
      table.insert(result.expected, s.label)
      if not present[s.label] then
        table.insert(result.missing, s.label)
        if not args.dry_run then
          local made, why = rex.call("session.create", {
            label = s.label,
            initial_windows = { { window_label = s.label, layout = session_layout(s) } },
          })
          if made == nil then
            error("could not create the session " .. s.label .. ": " .. tostring(why))
          end
          table.insert(result.created, s.label)
        end
      end
    end
    return result
  end,
})
