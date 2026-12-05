-- Keymaps for moving highlighted lines in visual mode
-- J and K move selected lines up/down and preserve the selection (gv=gv)
vim.keymap.set('v', 'J', ":m '>+1<CR>gv=gv")
vim.keymap.set('v', 'K', ":m '<-2<CR>gv=gv")

-- Keymaps to keep the cursor centered (zz) during motion/search
vim.keymap.set('n', '<C-d>', '<C-d>zz') -- Half-page down, centered
vim.keymap.set('n', '<C-u>', '<C-u>zz') -- Half-page up, centered
vim.keymap.set('n', 'n', 'nzz') -- Next search result, centered
vim.keymap.set('n', 'N', 'Nzz') -- Previous search result, centered
vim.keymap.set('n', 'G', 'Gzz') -- Go to last line, centered

-- Plugin keymaps: Telescope Todo comments
vim.keymap.set('n', '<leader>st', ':TodoTelescope<CR>', { desc = '[S]earch [T]odo comments' })

-- Utility: Clear search highlight
vim.keymap.set('n', '<Esc>', '<cmd>nohlsearch<CR>')

-- Diagnostic keymaps (LSP/Linter integration)
vim.keymap.set('n', '<leader>D', vim.diagnostic.goto_prev, { desc = 'Go to previous [D]iagnostic message' })
vim.keymap.set('n', '<leader>d', vim.diagnostic.goto_next, { desc = 'Go to next [D]iagnostic message' })
vim.keymap.set('n', '<leader>q', vim.diagnostic.setloclist, { desc = 'Open diagnostic [Q]uickfix list' })

-- Terminal mode keymap
vim.keymap.set('t', '<Esc><Esc>', '<C-><C-n>', { desc = 'Exit terminal mode' })

-- Window navigation keymaps (Ctrl + hjkl), herdr-aware like vim-tmux-navigator:
-- move between Neovim splits; at the edge, ask herdr to focus the neighbouring pane.
local function navigate(wincmd, direction)
  return function()
    local before = vim.fn.winnr()
    vim.cmd('wincmd ' .. wincmd)
    if vim.fn.winnr() == before and vim.env.HERDR_ENV == '1' then
      vim.fn.jobstart({ 'herdr', 'pane', 'focus', '--current', '--direction', direction }, { detach = true })
    end
  end
end
vim.keymap.set('n', '<C-h>', navigate('h', 'left'), { desc = 'Move focus to the left window or herdr pane' })
vim.keymap.set('n', '<C-l>', navigate('l', 'right'), { desc = 'Move focus to the right window or herdr pane' })
vim.keymap.set('n', '<C-j>', navigate('j', 'down'), { desc = 'Move focus to the lower window or herdr pane' })
vim.keymap.set('n', '<C-k>', navigate('k', 'up'), { desc = 'Move focus to the upper window or herdr pane' })
