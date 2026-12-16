#pragma once

// Home row mods: a mod only holds when the next key is on the other hand (chordal hold),
// a quick mod+key press counts as a hold (permissive hold), and a mod key pressed within
// 150 ms of the previous letter while typing is a plain letter (flow tap).
#define CHORDAL_HOLD
#define PERMISSIVE_HOLD
#define FLOW_TAP_TERM 150
