# Corne keymap (Miryoku QWERTY, vi nav)

Generated 2026-12-16 from the firmware `keyboard/build-corne` builds. It matched every key pressed on the real Corne (141 keys across base, nav, mouse and num layers).

- `X/Gui`: tap X, hold Gui. `X/NAV`: tap X, hold for the NAV layer. Blank: nothing.
- `TD:…` keys are double-tap only. `TD:boot` enters the bootloader (on NAV: hold Space, double-tap Q). `TD:BASE`, `TD:EXTRA`, `TD:TAP` switch the base layer; `TD:NUM`, `TD:NAV` and the like lock that layer on.
- Clipboard keys are Miryoku's default (Shift+Del cut, Ctrl+Ins copy, Shift+Ins paste, Again, Undo), which most Mac apps ignore.
- Timing: 200 ms tapping term, tap-then-hold gives the mod, no early hold. Auto shift on numbers and symbols (hold 200 ms for the shifted one).

### BASE

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `Q` | `W` | `E` | `R` | `T` | ‖ | `Y` | `U` | `I` | `O` | `P` |
| `A/Gui` | `S/Alt` | `D/Ctl` | `F/Sft` | `G` | ‖ | `H` | `J/Sft` | `K/Ctl` | `L/Alt` | `QUOTE/Gui` |
| `Z/BUTTON` | `X/RAlt` | `C` | `V` | `B` | ‖ | `N` | `M` | `COMMA` | `DOT/RAlt` | `SLASH/BUTTON` |
|  |  | `ESCAPE/MEDIA` | `SPACE/NAV` | `TAB/MOUSE` | ‖ | `ENTER/SYM` | `BACKSPACE/NUM` | `DELETE/FUN` |  |  |

### NAV

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `TD:boot` | `TD:TAP` | `TD:EXTRA` | `TD:BASE` |  | ‖ | `AGAIN` | `Sft(INSERT)` | `Ctl(INSERT)` | `Sft(DELETE)` | `UNDO` |
| `LEFT_GUI` | `LEFT_ALT` | `LEFT_CTRL` | `LEFT_SHIFT` |  | ‖ | `LEFT` | `DOWN` | `UP` | `RIGHT` | `CAPS_WORD_TOGGLE` |
|  | `RIGHT_ALT` | `TD:NUM` | `TD:NAV` |  | ‖ | `HOME` | `PAGE_DOWN` | `PAGE_UP` | `END` | `INSERT` |
|  |  |  |  |  | ‖ | `ENTER` | `BACKSPACE` | `DELETE` |  |  |

### MOUSE

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `TD:boot` | `TD:TAP` | `TD:EXTRA` | `TD:BASE` |  | ‖ | `AGAIN` | `Sft(INSERT)` | `Ctl(INSERT)` | `Sft(DELETE)` | `UNDO` |
| `LEFT_GUI` | `LEFT_ALT` | `LEFT_CTRL` | `LEFT_SHIFT` |  | ‖ | `MS_LEFT` | `MS_DOWN` | `MS_UP` | `MS_RIGHT` |  |
|  | `RIGHT_ALT` | `TD:SYM` | `TD:MOUSE` |  | ‖ | `MS_WH_LEFT` | `MS_WH_DOWN` | `MS_WH_UP` | `MS_WH_RIGHT` |  |
|  |  |  |  |  | ‖ | `MS_BTN2` | `MS_BTN1` | `MS_BTN3` |  |  |

### MEDIA

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `TD:boot` | `TD:TAP` | `TD:EXTRA` | `TD:BASE` |  | ‖ | `RGB_MODE_FORWARD` | `RGB_HUI` | `RGB_SAI` | `RGB_VAI` | `RGB_TOG` |
| `LEFT_GUI` | `LEFT_ALT` | `LEFT_CTRL` | `LEFT_SHIFT` |  | ‖ | `MEDIA_PREV_TRACK` | `AUDIO_VOL_DOWN` | `AUDIO_VOL_UP` | `MEDIA_NEXT_TRACK` |  |
|  | `RIGHT_ALT` | `TD:FUN` | `TD:MEDIA` |  | ‖ |  |  |  |  | `OUTPUT_AUTO` |
|  |  |  |  |  | ‖ | `MEDIA_STOP` | `MEDIA_PLAY_PAUSE` | `AUDIO_MUTE` |  |  |

### NUM

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `LEFT_BRACKET` | `7` | `8` | `9` | `RIGHT_BRACKET` | ‖ |  | `TD:BASE` | `TD:EXTRA` | `TD:TAP` | `TD:boot` |
| `SEMICOLON` | `4` | `5` | `6` | `EQUAL` | ‖ |  | `LEFT_SHIFT` | `LEFT_CTRL` | `LEFT_ALT` | `LEFT_GUI` |
| `GRAVE` | `1` | `2` | `3` | `BACKSLASH` | ‖ |  | `TD:NUM` | `TD:NAV` | `RIGHT_ALT` |  |
|  |  | `DOT` | `0` | `MINUS` | ‖ |  |  |  |  |  |

### SYM

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `Sft(LEFT_BRACKET)` | `Sft(7)` | `Sft(8)` | `Sft(9)` | `Sft(RIGHT_BRACKET)` | ‖ |  | `TD:BASE` | `TD:EXTRA` | `TD:TAP` | `TD:boot` |
| `Sft(SEMICOLON)` | `Sft(4)` | `Sft(5)` | `Sft(6)` | `Sft(EQUAL)` | ‖ |  | `LEFT_SHIFT` | `LEFT_CTRL` | `LEFT_ALT` | `LEFT_GUI` |
| `Sft(GRAVE)` | `Sft(1)` | `Sft(2)` | `Sft(3)` | `Sft(BACKSLASH)` | ‖ |  | `TD:SYM` | `TD:MOUSE` | `RIGHT_ALT` |  |
|  |  | `Sft(9)` | `Sft(0)` | `Sft(MINUS)` | ‖ |  |  |  |  |  |

### FUN

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `F12` | `F7` | `F8` | `F9` | `PRINT_SCREEN` | ‖ |  | `TD:BASE` | `TD:EXTRA` | `TD:TAP` | `TD:boot` |
| `F11` | `F4` | `F5` | `F6` | `SCROLL_LOCK` | ‖ |  | `LEFT_SHIFT` | `LEFT_CTRL` | `LEFT_ALT` | `LEFT_GUI` |
| `F10` | `F1` | `F2` | `F3` | `PAUSE` | ‖ |  | `TD:FUN` | `TD:MEDIA` | `RIGHT_ALT` |  |
|  |  | `APPLICATION` | `SPACE` | `TAB` | ‖ |  |  |  |  |  |

### BUTTON

| | | | | | ‖ | | | | | |
|---|---|---|---|---|---|---|---|---|---|---|
| `UNDO` | `Sft(DELETE)` | `Ctl(INSERT)` | `Sft(INSERT)` | `AGAIN` | ‖ | `AGAIN` | `Sft(INSERT)` | `Ctl(INSERT)` | `Sft(DELETE)` | `UNDO` |
| `LEFT_GUI` | `LEFT_ALT` | `LEFT_CTRL` | `LEFT_SHIFT` |  | ‖ |  | `LEFT_SHIFT` | `LEFT_CTRL` | `LEFT_ALT` | `LEFT_GUI` |
| `UNDO` | `Sft(DELETE)` | `Ctl(INSERT)` | `Sft(INSERT)` | `AGAIN` | ‖ | `AGAIN` | `Sft(INSERT)` | `Ctl(INSERT)` | `Sft(DELETE)` | `UNDO` |
|  |  | `MS_BTN3` | `MS_BTN1` | `MS_BTN2` | ‖ | `MS_BTN2` | `MS_BTN1` | `MS_BTN3` |  |  |
