# Keyboards

My keyboards' keymaps, kept together so they can be compared and kept alike. The two QMK boards build with nix on macOS; nothing here installs anything.

| Keyboard | What it runs | Build | Keymap |
|---|---|---|---|
| Keychron K3 Max (ANSI, white backlight, USB `3434:0A38`) | Keychron's stock layout plus home row mods on the Mac layer | `bash keyboard/build` | `k3_max/` |
| Corne (foostan crkbd rev1, hand-built, ATmega32U4, 3x5 + 3 thumbs used) | Miryoku, QWERTY letters, vi-style nav | `bash keyboard/build-corne` | `corne/keymap.md` |
| Eyelash Corne (wireless, ZMK, 3x6 + 3 thumbs, encoder) | Miryoku-style layers, QWERTY, GACS home row mods (`tap-preferred`, 200 ms) | GitHub Actions in github.com/jlumley/wireless-corne | `eyelash_corne/` |

## Files

- `k3_max/`: my K3 keymap (`keymap.c`, `config.h`, `rules.mk`), copied into Keychron's QMK fork (`2025q3` branch) by `build`.
- `k3_max-stock/`: the K3's factory keymap, kept to go back to.
  - `keymap.c`, `rules.mk`: Keychron's `keymaps/keychron` from their fork (`2025q3`, commit 57e682c).
  - `via-dump.txt`: the keymap read off the keyboard over VIA on 2026-12-16, before I flashed anything (firmware 1.1.1). It matches that `keymap.c` key for key: four layers, no mod-taps.
- `corne/keymap.md`: every Corne layer, generated from the firmware `build-corne` makes.
- `corne/measured/`: how the Corne's keymap and timings were recovered (below).
  - `timing-drills.json`: key events from the timing drills (`timing-test.html`).
  - `base-tap-and-hold.json`, `layers.json`: each key tapped and held, and the nav, mouse and num layers (`mapping-test.html`).
  - `serve.py`: serves both pages on http://127.0.0.1:8765 and saves their results next to itself.
- `build`, `build-corne`: the build scripts. Sources are cloned into `~/.cache/keychron-qmk` and `~/.cache/miryoku-qmk`.
- `eyelash_corne/`: copy of my Eyelash Corne config from github.com/jlumley/wireless-corne (commit c90f5aa, 2025-05-03), which is where its firmware is built. I don't like this config, so it's kept for comparison, not as a reference.
  - `eyelash_corne.keymap`, `eyelash_corne.conf`: the ZMK keymap and settings. `eyelash_corne.json`: its physical layout.
  - `west.yml`, `build.yaml`: the ZMK version, board and display modules, and the builds.
  - `keymap-drawer/`: a drawing of every layer (`eyelash_corne.svg`) and its source.

## Home row mods

All three: A Gui, S Alt, D Ctrl, F Shift on the left, mirrored on J K L and ; (' on both Cornes). The K3 has them on its Mac layer only.

Timing (`k3_max/config.h`, copied from the Corne): a key becomes a mod only after 200 ms (`TAPPING_TERM 200`), tapping another key inside that time doesn't make it a mod early (no permissive hold), and tap-then-hold gives the mod, not a repeating letter (`QUICK_TAP_TERM 0`).

## Flashing

- K3: run `build`, then in Chrome open https://launcher.keychron.com, Firmware Update, upload the `.bin` it prints. Santa blocks QMK Toolbox on the work Mac. To undo, flash Keychron's stock firmware from the same page.
- Corne: run `build-corne`. Enter the bootloader by holding Space and double-tapping Q (the board has no reset switch fitted; shorting the empty switch pads by the TRRS jack twice also works). Then:

  ```sh
  nix shell nixpkgs#dfu-programmer -c sh -c 'dfu-programmer atmega32u4 erase && dfu-programmer atmega32u4 flash <hex> && dfu-programmer atmega32u4 launch'
  ```

## How the Corne's keymap was recovered (2026-12-16)

Its original source was lost, and the bootloader refuses to read the flash (Atmel DFU security lock; reading needs an erase). So it was measured from outside: two browser pages logged every key event while I did drills and tapped, held and layered each key. The base layer and the nav, mouse and num layers matched stock Miryoku with `MIRYOKU_ALPHAS=QWERTY MIRYOKU_NAV=VI`, and the firmware built from it matches all 141 keys pressed. The sym, fun, media and button layers come from Miryoku and weren't pressed.

Timings from the drills: holds turned into Shift at a median of 202 ms; a key tapped inside a short F press typed both letters (no permissive hold); tap-then-hold gave Shift.

The Eyelash Corne is a different keyboard: wireless, ZMK, with its config in `eyelash_corne/`.
