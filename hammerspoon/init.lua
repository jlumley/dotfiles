-- Hammerspoon config, shared by the Shopify work Mac and the personal Mac (dotfiles).
-- Window management and the work Mac's hotkeys are parked (see README, Notes).

-- `hs` command-line tool, e.g. `hs -c 'hs.reload()'` or `hs -c 'hs.inspect(appKeys)'`.
require("hs.ipc")

-- Chrome on the Shopify work Mac, Firefox on the personal Mac. The work Mac is the one
-- with Shopify's tec agent installed.
local function onWorkMac()
  return hs.fs.attributes(os.getenv("HOME") .. "/.local/state/tec") ~= nil
end
local browser = onWorkMac() and "Google Chrome" or "Firefox"

-- Single-keystroke app switching: alt+key launches or focuses the app.
-- Global so `hs -c 'hs.inspect(appKeys)'` shows this machine's mapping.
appKeys = {
  u = "kitty",
  i = browser,
  o = "Slack",
  p = "Spotify",
}

for key, app in pairs(appKeys) do
  hs.hotkey.bind({ "alt" }, key, function()
    hs.application.launchOrFocus(app)
  end)
end
