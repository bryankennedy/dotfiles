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
