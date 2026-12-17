-- botco's cockpit as an nvim front end: the same inbox, managers and board as botco/tui.ts, to
-- compare the two. Each view is a real buffer holding only its rows, so counts, gg/G, ctrl-d/u,
-- / and n/N, and visual mode are vim's own; the board's group titles are virtual lines, which j/k
-- never land on. Data comes from `botco json` and actions go through botco's own verbs (go,
-- restart, archive, hire), run the way the node TUI runs them, so nothing here decides what is
-- safe to stop: bash does. Plain Lua on nvim builtins, no plugins.
--
-- Started as `nvim +Botco` (the herdr popup) it fills the window and quitting quits nvim; from a
-- running nvim it is a float and quitting closes the float.

local M = {}

local api = vim.api
local ns = api.nvim_create_namespace 'botco'
local ERROR = vim.log.levels.ERROR

-- ---------------------------------------------------------------------------------------------
-- What the views list. Names, asks and notes come from `botco json`, already cleaned, but a line
-- of a buffer can't hold a newline, so everything is flattened again here.
-- ---------------------------------------------------------------------------------------------

local VIEWS = { 'inbox', 'managers', 'board' }
local TITLES = { inbox = 'Inbox', managers = 'Managers', board = 'Board' }

local GROUPS = {
  { id = 'needs', title = 'Needs you', hl = 'BotcoNeeds' },
  { id = 'blocked', title = 'Blocked on others', hl = 'BotcoHeadBlocked' },
  { id = 'working', title = 'Working', hl = 'BotcoHeadWorking' },
  { id = 'open', title = 'Open', hl = 'BotcoHeadOpen' },
}

-- The highlight and symbol of each manager state, as the node TUI draws them.
local STATES = {
  ['needs you'] = { 'BotcoNeeds', '◆' },
  blocked = { 'BotcoBlocked', '■' },
  working = { 'BotcoWorking', '●' },
  idle = { 'BotcoIdle', '○' },
  done = { 'BotcoDone', '✓' },
  closed = { 'BotcoClosed', '·' },
  unknown = { 'BotcoUnknown', '?' },
}

local HINTS = {
  inbox = 'j/k move · enter go · y yank · gt views · / search · o hire · q quit',
  managers = 'j/k move · enter go · o hire · r restart · dd archive · y yank · gt views · q quit',
  board = 'j/k move · enter go · y yank · gt views · / search · o hire · q quit',
}

local EMPTY = { inbox = 'Nothing is waiting on you.', managers = 'No managers. o hires one.' }

local function clean(text)
  if type(text) ~= 'string' then
    return ''
  end
  return (text:gsub('%c+', ' '):gsub('%s+', ' '):gsub('^ ', ''):gsub(' $', ''))
end

-- The last line of a command's output with its escape sequences removed, which is what the node
-- TUI shows of a verb that ran.
local function last_line(text)
  local plain = ((text or ''):gsub('\27%[[%d;?]*%a', ''))
  local last = ''
  for line in plain:gmatch '[^\n]+' do
    line = clean(line)
    if line ~= '' then
      last = line
    end
  end
  return last
end

local function pad(text, width)
  return text .. (' '):rep(math.max(0, width - vim.fn.strdisplaywidth(text)))
end

local function row_key(view, row)
  return view == 'managers' and row.name or row.name .. '\n' .. row.text
end

-- The rows of each view from what `botco json` printed. Board rows are bucketed by group so the
-- headers can sit above each group whatever order they came in.
local function rows_of(data)
  local rows = { inbox = {}, managers = {}, board = {} }
  for _, a in ipairs(data.inbox or {}) do
    table.insert(rows.inbox, { name = clean(a.name), text = clean(a.ask) })
  end
  for _, m in ipairs(data.managers or {}) do
    local state = clean(m.state)
    state = state == 'closed' and state or (m.needs and 'needs you') or (STATES[state] and state) or 'unknown'
    table.insert(rows.managers, { name = clean(m.name), text = state, tab = clean(m.tab) })
  end
  for _, g in ipairs(GROUPS) do
    for _, n in ipairs(data.board or {}) do
      if n.group == g.id then
        table.insert(rows.board, { name = clean(n.name), text = clean(n.text), group = g.id })
      end
    end
  end
  return rows
end

-- ---------------------------------------------------------------------------------------------
-- Colours: everforest, as the node TUI draws them. Plain colours link to the colourscheme's own
-- groups; the first one of each list that exists wins, so another scheme still gets colour.
-- ---------------------------------------------------------------------------------------------

local COLOURS = {
  orange = { 'Orange', 'WarningMsg' },
  red = { 'Red', 'DiagnosticError' },
  yellow = { 'Yellow', 'DiagnosticWarn' },
  green = { 'Green', 'DiagnosticOk' },
  blue = { 'Blue', 'DiagnosticInfo' },
  grey = { 'Grey', 'Comment' },
  faint = { 'LineNr', 'Comment' },
}

local function first(names, key)
  for _, name in ipairs(names) do
    local value = api.nvim_get_hl(0, { name = name, link = false })[key]
    if value then
      return value, name
    end
  end
end

local function define_highlights()
  local function set(group, def)
    api.nvim_set_hl(0, group, def)
  end
  local function link(group, colour)
    local _, name = first(COLOURS[colour], 'fg')
    set(group, name and { link = name } or {})
  end
  local function fg(colour)
    return (first(COLOURS[colour], 'fg'))
  end

  link('BotcoName', 'green')
  link('BotcoGrey', 'grey')
  link('BotcoFaint', 'faint')
  link('BotcoBlocked', 'red')
  link('BotcoWorking', 'yellow')
  link('BotcoIdle', 'green')
  link('BotcoDone', 'blue')
  link('BotcoClosed', 'faint')
  link('BotcoUnknown', 'grey')
  set('BotcoNeeds', { fg = fg 'orange', bold = true })
  set('BotcoHeadBlocked', { fg = fg 'red', bold = true })
  set('BotcoHeadWorking', { fg = fg 'yellow', bold = true })
  set('BotcoHeadOpen', { fg = fg 'blue', bold = true })

  -- The winbar: one band, so every colour that is used on it carries the band's background.
  local band = first({ 'CursorLine', 'ColorColumn' }, 'bg')
  set('BotcoBar', { bg = band })
  set('BotcoTab', { fg = fg 'grey', bg = band })
  set('BotcoTabOn', { fg = fg 'green', bg = first({ 'StatusLine', 'Pmenu' }, 'bg'), bold = true })
  set('BotcoBarFaint', { fg = fg 'faint', bg = band })
  set('BotcoBarGrey', { fg = fg 'grey', bg = band })
  set('BotcoBarRed', { fg = fg 'red', bg = band })
  set('BotcoBarYellow', { fg = fg 'yellow', bg = band })
end

-- ---------------------------------------------------------------------------------------------
-- The seams to the outside, plain fields so a test can replace them: where botco is, how its data
-- is read, how a verb is run, how a row is yanked, and how nvim quits.
-- ---------------------------------------------------------------------------------------------

-- bin/botco of the repo this config lives in: <repo>/nvim/nvim/lua/botco/init.lua is five levels
-- below it, as botco/tui.ts finds the same file from its own place.
local function repo_bin()
  local root = vim.uv.fs_realpath(debug.getinfo(1, 'S').source:sub(2))
  for _ = 1, 5 do
    root = vim.fs.dirname(root)
  end
  return vim.fs.joinpath(root, 'bin', 'botco')
end

M.bin = repo_bin()

-- Runs a command without waiting; `done` runs on the main loop. Returns what can be killed.
local function spawn(cmd, opts, done)
  local ok, job = pcall(vim.system, cmd, opts, vim.schedule_wrap(done))
  if not ok then
    vim.schedule(function()
      done { code = 1, stderr = tostring(job) }
    end)
    return nil
  end
  return job
end

-- `botco json`, read in the background: done(true, data) or done(false, why).
function M.read(done)
  return spawn({ M.bin, 'json' }, { text = true, timeout = 60000 }, function(out)
    if out.code ~= 0 then
      local why = last_line(out.stderr)
      return done(false, why ~= '' and why or (out.code == 124 and 'timed out' or 'exit ' .. out.code))
    end
    local ok, data = pcall(vim.json.decode, out.stdout or '', { luanil = { object = true, array = true } })
    if not ok or type(data) ~= 'table' then
      return done(false, 'its output is not JSON')
    end
    done(true, data)
  end)
end

-- A botco verb in its own session with its output in a file, as the node TUI runs it: a verb can
-- take minutes (it waits for a manager to go quiet) and must run to its end even when the popup
-- is closed, since stopping a restart half way would leave a manager's tab without its omp.
-- done(ok, last line of its output).
local verbs = 0
function M.run_verb(args, done)
  verbs = verbs + 1
  local log = ('%s-botco-%d'):format(vim.fn.tempname(), verbs)
  local script = 'umask 077; log=$1; shift; exec "$@" >"$log" 2>&1'
  spawn({ 'sh', '-c', script, 'sh', log, M.bin, unpack(args) }, { detach = true, stdout = false, stderr = false }, function(out)
    local text = ''
    local file = io.open(log)
    if file then
      text = file:read '*a'
      file:close()
      os.remove(log)
    end
    local last = last_line(text)
    done(out.code == 0, last ~= '' and last or last_line(out.stderr))
  end)
end

function M.yank(text)
  vim.fn.setreg('"', text)
  vim.fn.setreg('+', text)
end

function M.quit()
  vim.cmd 'qa!'
end

-- ---------------------------------------------------------------------------------------------
-- The cockpit: one window showing one of three buffers.
-- ---------------------------------------------------------------------------------------------

local cockpit -- the open one, or nil
local busy = '' -- what a running verb is doing, "" when none: one at a time, as in the node TUI

local function say(msg, level)
  vim.notify(msg, level or vim.log.levels.INFO, { title = 'botco' })
end

-- Handlers run on nvim's loop: an error in one is a message, never a Lua stack trace.
local function safe(fn)
  return function(...)
    local ok, err = pcall(fn, ...)
    if not ok then
      say('botco: ' .. (tostring(err):gsub('^.-:%d+: ', '')), ERROR)
    end
  end
end

local function valid(c)
  return c and not c.closed and api.nvim_win_is_valid(c.win)
end

-- The winbar: the three views with their counts, and on the right what is going on: a running
-- verb, the last error of reading data, or the keys of this view, then the cursor row.
local function winbar(c)
  local bar = {}
  for _, v in ipairs(VIEWS) do
    local n = c.loaded and #c.rows[v] or '…'
    table.insert(bar, ('%%#%s# %s %s %%#BotcoBar# '):format(v == c.view and 'BotcoTabOn' or 'BotcoTab', TITLES[v], n))
  end
  local hl, text = 'BotcoBarFaint', HINTS[c.view]
  if busy ~= '' then
    hl, text = 'BotcoBarYellow', busy .. '…'
  elseif c.err ~= '' then
    hl, text = 'BotcoBarRed', c.err
  end
  table.insert(bar, ('%%#BotcoBar#%%=%%<%%#%s#%s '):format(hl, (text:gsub('%%', '%%%%'))))
  if #c.rows[c.view] > 0 then
    table.insert(bar, '%#BotcoBarGrey# %l/%L ')
  end
  return table.concat(bar)
end

local function update_bar(c)
  c = c or cockpit
  if valid(c) then
    api.nvim_set_option_value('winbar', winbar(c), { win = c.win })
  end
end

-- One line of a view and the highlights on it, as {byte from, byte to, group}.
local function row_line(view, row, width)
  local line, spans
  if view == 'managers' then
    local look = STATES[row.text] or STATES.unknown
    local state = look[2] .. ' ' .. row.text
    line = pad(state, 11) .. '  '
    spans = { { 0, #state, look[1] }, { #line, #line + #row.name, 'BotcoName' } }
    line = line .. pad(row.name, width)
    if row.tab ~= '' then
      local tab = ('tab "%s"'):format(row.tab)
      table.insert(spans, { #line + 2, #line + 2 + #tab, 'BotcoGrey' })
      line = line .. '  ' .. tab
    end
  else
    line = pad(row.name, width) .. '  ' .. row.text
    spans = { { 0, #row.name, 'BotcoName' } }
  end
  return (line:gsub('%s+$', '')), spans
end

-- Rewrites a view's buffer from its rows. Returns false, touching nothing, when it would read
-- the same, so a refresh that changed nothing doesn't move anything.
local function render(c, view)
  local rows = c.rows[view]
  local lines, marks, same = {}, {}, { c.loaded and 'loaded' or 'loading' }
  local function mark(row, col, opts)
    table.insert(marks, { row, col, opts })
  end

  if #rows == 0 then
    lines[1] = ''
    if view ~= 'board' then
      mark(0, 0, { virt_text = { { ' ' .. (c.loaded and EMPTY[view] or 'loading…'), 'BotcoFaint' } }, virt_text_pos = 'overlay' })
    end
  else
    local width = 0
    for _, row in ipairs(rows) do
      width = math.max(width, vim.fn.strdisplaywidth(row.name))
    end
    -- the board's rows sit under their group's title, so they are indented a little further
    local indent = view == 'board' and '   ' or ' '
    for i, row in ipairs(rows) do
      local line, spans = row_line(view, row, width)
      lines[i] = line
      table.insert(same, row.group or '')
      mark(i - 1, 0, { virt_text = { { indent } }, virt_text_pos = 'inline' })
      for _, s in ipairs(spans) do
        if s[1] < #line then
          mark(i - 1, s[1], { end_col = math.min(s[2], #line), hl_group = s[3] })
        end
      end
    end
  end

  if view == 'board' then
    -- A title is a virtual line above the group's first row; the titles of empty groups pile up
    -- above the next row, or below the last one, so every group shows with its count.
    local pending, at = {}, 1
    for _, g in ipairs(GROUPS) do
      local count = 0
      for _, row in ipairs(rows) do
        count = count + (row.group == g.id and 1 or 0)
      end
      table.insert(pending, { { ' ' .. g.title, g.hl }, { ' ' .. (c.loaded and count or '…'), 'BotcoFaint' } })
      if count > 0 then
        mark(at - 1, 0, { virt_lines = pending, virt_lines_above = true })
        pending = {}
      end
      at = at + count
    end
    if #pending > 0 then
      mark(math.max(#rows, 1) - 1, 0, { virt_lines = pending, virt_lines_above = #rows == 0 })
    end
  end

  local sig = table.concat(lines, '\n') .. '\0' .. table.concat(same, '\n')
  if sig == c.sig[view] then
    return false
  end
  c.sig[view] = sig

  local buf = c.bufs[view]
  vim.bo[buf].modifiable = true
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  vim.bo[buf].modifiable = false
  vim.bo[buf].modified = false
  api.nvim_buf_clear_namespace(buf, ns, 0, -1)
  for _, m in ipairs(marks) do
    api.nvim_buf_set_extmark(buf, ns, m[1], m[2], m[3])
  end
  return true
end

-- New rows for a view, with the cursor kept on the row it was on (matched by name and text, the
-- nearest one when there are several) and that row kept on the same line of the screen.
local function set_rows(c, view, rows)
  local shown = view == c.view and valid(c)
  local line = shown and api.nvim_win_get_cursor(c.win)[1] or c.line[view]
  local old = c.rows[view][line]
  local key = old and row_key(view, old)
  c.rows[view] = rows

  local to = line
  if key then
    local best
    for i, row in ipairs(rows) do
      if row_key(view, row) == key and (not best or math.abs(i - line) < math.abs(best - line)) then
        best = i
      end
    end
    to = best or line
  end
  to = math.max(1, math.min(to, #rows))

  local saved = shown and api.nvim_win_call(c.win, vim.fn.winsaveview)
  if render(c, view) and shown then
    saved.lnum, saved.col, saved.curswant = to, 0, 0
    saved.topline = math.max(1, saved.topline + to - line)
    api.nvim_win_call(c.win, function()
      vim.fn.winrestview(saved)
    end)
  end
  c.line[view] = to
end

-- 'listchars' and 'fillchars' fall back to the global value whenever a window shows another
-- buffer, so they are set again on every switch (the other window options stay put). A row
-- longer than the window ends in … as in the node TUI, the rest is a scroll away; fillchars
-- hides the ~ after the last row.
local function look_of_rows(win)
  api.nvim_set_option_value('listchars', 'extends:…,precedes:…', { win = win })
  api.nvim_set_option_value('fillchars', 'eob: ', { win = win })
end

local function show(c, view)
  if not valid(c) then
    return
  end
  if view ~= c.view then
    c.line[c.view] = api.nvim_win_get_cursor(c.win)[1]
    c.view = view
    api.nvim_win_set_buf(c.win, c.bufs[view])
    look_of_rows(c.win)
    api.nvim_win_set_cursor(c.win, { math.max(1, math.min(c.line[view], api.nvim_buf_line_count(c.bufs[view]))), 0 })
  end
  update_bar(c)
end

local function current()
  local c = cockpit
  if valid(c) then
    return c.rows[c.view][api.nvim_win_get_cursor(c.win)[1]]
  end
end

-- Reads everything again; a read that finishes after a newer one started is dropped, and the
-- older one is stopped.
local function load(c)
  c.generation = c.generation + 1
  local mine = c.generation
  if c.job then
    pcall(c.job.kill, c.job, 15)
    c.job = nil
  end
  local done = false
  local job = M.read(safe(function(ok, data)
    done = true
    if c.closed or mine ~= c.generation then
      return
    end
    c.job = nil
    if ok then
      c.err = type(data.error) == 'string' and clean(data.error) or ''
      c.loaded = true
      local rows = rows_of(data)
      for _, v in ipairs(VIEWS) do
        set_rows(c, v, rows[v])
      end
    else
      c.err = "can't list managers: " .. data
      c.loaded = true
      for _, v in ipairs(VIEWS) do
        set_rows(c, v, c.rows[v])
      end
    end
    update_bar(c)
  end))
  if not done then
    c.job = job
  end
end

-- Closes the cockpit: its job, its autocommands, its window (when it is a float) and buffers.
-- Called from a window or buffer event, the window and buffers go on the next tick, since they
-- are in the middle of closing.
local function close(c, from_event)
  if c.closed then
    return
  end
  c.closed = true
  if cockpit == c then
    cockpit = nil
  end
  if c.job then
    pcall(c.job.kill, c.job, 15)
  end
  pcall(api.nvim_del_augroup_by_id, c.group)
  local function teardown()
    if not c.standalone and api.nvim_win_is_valid(c.win) then
      pcall(api.nvim_win_close, c.win, true)
    end
    for _, buf in pairs(c.bufs) do
      if api.nvim_buf_is_valid(buf) then
        pcall(api.nvim_buf_delete, buf, { force = true })
      end
    end
  end
  if from_event then
    vim.schedule(teardown)
  else
    teardown()
  end
end

-- Done with the cockpit: quit nvim when it is the whole of it, else close the float.
local function leave(c)
  if not c then
    return
  end
  close(c)
  if c.standalone then
    M.quit()
  end
end

-- ---------------------------------------------------------------------------------------------
-- Actions. They run botco's verbs and nothing else; a verb finishing is followed by a re-read.
-- ---------------------------------------------------------------------------------------------

-- effect: { label, steps = { {verb, args...}, ... }, after = 'quit' | 'refresh' }.
local function run(effect)
  if busy ~= '' then
    return say(busy .. ': wait for it to finish', ERROR)
  end
  busy = effect.label
  update_bar()

  local function step(i)
    local args = effect.steps[i]
    M.run_verb(
      args,
      safe(function(ok, last)
        if not ok then
          busy = ''
          update_bar()
          say(('%s failed: %s'):format(effect.label, last ~= '' and last or 'see botco ' .. args[1]), ERROR)
        elseif i < #effect.steps then
          return step(i + 1)
        else
          busy = ''
          update_bar()
          if effect.after == 'quit' and cockpit then
            return leave(cockpit)
          end
          if last ~= '' then
            say(last)
          end
        end
        if cockpit then
          load(cockpit)
        end
      end)
    )
  end
  step(1)
end

-- go, restart or archive the manager `name`, or the one under the cursor.
local function act(verb, name)
  if not name then
    local row = current()
    if not row then
      return say 'nothing selected (open :Botco, or give a name)'
    end
    name = row.name
  end
  if verb == 'go' then
    run { label = 'opening ' .. name, steps = { { 'go', name } }, after = 'quit' }
  elseif verb == 'restart' then
    run { label = 'restarting ' .. name, steps = { { 'restart', name } }, after = 'refresh' }
  else
    -- the one verb that asks first, with no as the answer to a bare enter, as the node TUI does
    if vim.fn.confirm(('Archive %s?'):format(name), '&Yes\n&No', 2) ~= 1 then
      return say 'nothing archived'
    end
    run { label = 'archiving ' .. name, steps = { { 'archive', name } }, after = 'refresh' }
  end
end

local function hire(org, swimlane)
  if not (org and org:match '^%S+$' and swimlane and swimlane:match '^%S+$') then
    return say('hire takes an org and a swimlane, one word each', ERROR)
  end
  local name = org .. ' · ' .. swimlane
  run { label = 'hiring ' .. name, steps = { { 'hire', org, swimlane }, { 'go', name } }, after = 'quit' }
end

local function ask_hire()
  vim.ui.input({ prompt = 'Hire in org: ' }, function(org)
    if not org then
      return
    end
    vim.ui.input({ prompt = 'Swimlane: ' }, function(swimlane)
      if swimlane then
        safe(hire)(vim.trim(org), vim.trim(swimlane))
      end
    end)
  end)
end

local function yank()
  local row = current()
  if not row then
    return say 'nothing selected'
  end
  local text = cockpit.view == 'managers' and row.name or row.text
  local ok, err = pcall(M.yank, text)
  if not ok then
    return say('yank failed: ' .. tostring(err), ERROR)
  end
  say('yanked: ' .. (vim.fn.strcharlen(text) > 80 and vim.fn.strcharpart(text, 0, 80) .. '…' or text))
end

local function view_step(c, by)
  local at
  for i, v in ipairs(VIEWS) do
    at = v == c.view and i or at
  end
  show(c, VIEWS[(at - 1 + by) % #VIEWS + 1])
end

-- 1, 2 and 3 are views and also the start of a count (10G, 2gt, 3j), which vim has no way to ask
-- a mapping about. A digit after the digits of a count is one of them: vim takes the count typed
-- so far with the mapping, so it is typed again with this digit. A lone digit is a digit too when
-- something is typed within 'timeoutlen' (what vim waits for a mapped key that might go on); else
-- it was a view.
local function digit(n)
  return function()
    local c = cockpit
    local so_far = vim.v.count > 0 and tostring(vim.v.count) or ''
    local typed = so_far ~= '' or vim.wait(vim.o.timeoutlen, function()
      return vim.fn.getchar(1) ~= 0
    end, 10)
    if typed then
      api.nvim_feedkeys(so_far .. n, 'ni', false)
    else
      show(c, VIEWS[n])
    end
  end
end

local function install_keys(c, view)
  local function map(lhs, fn, desc)
    vim.keymap.set('n', lhs, safe(fn), { buffer = c.bufs[view], nowait = true, silent = true, desc = 'botco: ' .. desc })
  end
  local function only_managers(what, fn)
    return function()
      if c.view == 'managers' then
        fn()
      else
        say(what .. ' works in the Managers view (gt)')
      end
    end
  end

  map('q', function()
    if c.standalone then
      leave(c)
    else
      close(c)
    end
  end, 'quit')
  map('gt', function()
    local n = vim.v.count
    if n == 0 then
      view_step(c, 1)
    elseif n <= #VIEWS then
      show(c, VIEWS[n])
    end
  end, 'next view, or view [count]')
  map('gT', function()
    view_step(c, -vim.v.count1)
  end, 'previous view')
  for n = 1, #VIEWS do
    map(tostring(n), digit(n), 'view ' .. n)
  end
  for _, lhs in ipairs { '<CR>', 'l', '<Right>' } do
    map(lhs, function()
      act 'go'
    end, 'go to this manager')
  end
  map('y', yank, 'yank the row')
  map(
    'r',
    only_managers('restart', function()
      act 'restart'
    end),
    'restart'
  )
  map(
    'dd',
    only_managers('archive', function()
      act 'archive'
    end),
    'archive'
  )
  map('o', ask_hire, 'hire')
end

-- The float's size: 80% of the screen each way, centred.
local function float_config()
  local lines = vim.o.lines - vim.o.cmdheight
  local height = math.max(3, math.floor(lines * 0.8) - 2) -- the border takes two more
  local width = math.max(20, math.floor(vim.o.columns * 0.8) - 2)
  return {
    relative = 'editor',
    width = width,
    height = height,
    row = math.floor((lines - height - 2) / 2),
    col = math.floor((vim.o.columns - width - 2) / 2),
  }
end

local function style(win, float)
  local options = {
    number = false,
    relativenumber = false,
    signcolumn = 'no',
    foldcolumn = '0',
    statuscolumn = '',
    colorcolumn = '',
    spell = false,
    wrap = false,
    list = true,
    cursorline = true,
    cursorlineopt = 'line',
    winhighlight = 'WinBar:BotcoBar,WinBarNC:BotcoBar' .. (float and ',NormalFloat:Normal' or ''),
  }
  for name, value in pairs(options) do
    api.nvim_set_option_value(name, value, { win = win })
  end
  look_of_rows(win)
end

-- view: which view to open on; opts.standalone: fill the current window instead of floating
-- (default: when nvim is still starting, as with `nvim +Botco`).
function M.open(view, opts)
  view = view or 'inbox'
  local c = cockpit
  if valid(c) then
    api.nvim_set_current_win(c.win)
    return show(c, view)
  elseif c then
    close(c)
  end

  define_highlights()
  local standalone = vim.v.vim_did_enter == 0
  if opts and opts.standalone ~= nil then
    standalone = opts.standalone
  end
  c = {
    view = view,
    standalone = standalone,
    loaded = false, -- until the first read comes back
    err = '',
    generation = 0,
    rows = { inbox = {}, managers = {}, board = {} },
    line = { inbox = 1, managers = 1, board = 1 }, -- the cursor row of each view while it isn't shown
    sig = {},
    bufs = {},
    group = api.nvim_create_augroup('botco-cockpit-' .. vim.uv.hrtime(), {}),
  }
  cockpit = c

  for _, v in ipairs(VIEWS) do
    local buf = api.nvim_create_buf(false, true)
    vim.bo[buf].undolevels = -1
    vim.bo[buf].modifiable = false
    vim.b[buf].snacks_indent = false
    pcall(api.nvim_buf_set_name, buf, 'botco://' .. v)
    c.bufs[v] = buf
    install_keys(c, v)
    api.nvim_create_autocmd('BufWipeout', {
      group = c.group,
      buffer = buf,
      callback = function()
        close(c, true)
      end,
    })
  end

  if standalone then
    c.win = api.nvim_get_current_win()
    api.nvim_win_set_buf(c.win, c.bufs[view])
  else
    c.win = api.nvim_open_win(c.bufs[view], true, vim.tbl_extend('force', float_config(), { style = 'minimal', border = 'rounded', title = ' botco ', title_pos = 'center' }))
  end
  style(c.win, not standalone)

  api.nvim_create_autocmd('WinClosed', {
    group = c.group,
    pattern = tostring(c.win),
    callback = function()
      close(c, true)
    end,
  })
  if not standalone then
    api.nvim_create_autocmd('VimResized', {
      group = c.group,
      callback = function()
        if valid(c) then
          api.nvim_win_set_config(c.win, float_config())
        end
      end,
    })
  end

  for _, v in ipairs(VIEWS) do
    render(c, v)
  end
  update_bar(c)
  load(c)
end

-- ---------------------------------------------------------------------------------------------
-- :Botco [inbox|managers|board], and the verbs as commands on a name or the row under the cursor.
-- ---------------------------------------------------------------------------------------------

local SUBCOMMANDS = { 'inbox', 'managers', 'board', 'open', 'restart', 'archive', 'hire' }

function M.command(args)
  local word = args[1]
  local name = #args > 1 and table.concat(args, ' ', 2) or nil
  if not word or word == 'inbox' or word == 'managers' or word == 'board' then
    return M.open(word)
  elseif word == 'open' then
    return act('go', name)
  elseif word == 'restart' or word == 'archive' then
    return act(word, name)
  elseif word == 'hire' then
    if #args ~= 3 then
      return say('usage: :Botco hire <org> <swimlane>', ERROR)
    end
    return hire(args[2], args[3])
  end
  say(('Botco: not a view or a verb: %s (%s)'):format(word, table.concat(SUBCOMMANDS, ', ')), ERROR)
end

function M.setup()
  api.nvim_create_user_command('Botco', safe(function(o)
    M.command(o.fargs)
  end), {
    nargs = '*',
    desc = "botco's cockpit: inbox, managers and board",
    complete = function(lead, line)
      if line:match '^%s*%S+%s+%S+%s' then
        return {}
      end
      return vim.tbl_filter(function(s)
        return vim.startswith(s, lead)
      end, SUBCOMMANDS)
    end,
  })
  -- A colourscheme clears every highlight group, so they are defined again when one is applied.
  -- The config applies its scheme in a VimEnter autocmd that is not nested, which means no
  -- ColorScheme event fires for it; `nvim +Botco` opens the cockpit before that, so the groups
  -- are defined once more just after VimEnter.
  local group = api.nvim_create_augroup('botco-colours', { clear = true })
  api.nvim_create_autocmd('ColorScheme', { group = group, callback = define_highlights })
  api.nvim_create_autocmd('VimEnter', {
    group = group,
    once = true,
    callback = function()
      vim.schedule(define_highlights)
    end,
  })
end

return M
