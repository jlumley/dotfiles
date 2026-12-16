#pragma once

// Home row mods, timed to match my hand-built Corne (measured 2026-12-16, its source is lost):
// a mod holds after 200 ms, or sooner when another key is pressed and released while it is
// held (permissive hold, either hand), and tap-then-hold gives the mod, not a repeating letter.
#define TAPPING_TERM 200
#define PERMISSIVE_HOLD
#define QUICK_TAP_TERM 0
