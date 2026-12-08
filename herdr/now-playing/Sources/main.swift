import Foundation

// herdr-now-playing: shows what the Spotify desktop app is playing at the top of herdr's
// sidebar. herdr runs it every second from a tab bar command entry (herdr/config.toml); it
// reports the block as tokens on the first workspace, which [ui.sidebar.spaces] renders as
// 6 rows above the to-dos: np_h (NOW PLAYING or PAUSED), np_t (title), np_a and np_l
// (artist and album), np_p and np_r (elapsed and the played part of the progress bar, then
// the rest of the bar and the duration) and np_gap (a blank, shown on two rows to set the
// block apart from the to-dos). Prints nothing, so the tab bar entry stays empty. Tokens
// live 5 s, so the block disappears soon after Spotify stops or quits.

private let source = "user:now-playing"
private let tokenTTL = "5000"

setlocale(LC_ALL, "")
let env = ProcessInfo.processInfo.environment
let state = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/state/herdr-now-playing")
try? FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
let playback = SpotifyReader(cache: state.appendingPathComponent("track.json")).read()
guard let track = playback.track, playback.state == .playing || playback.state == .paused else { exit(0) }

let herdr = env["HERDR_BIN_PATH"] ?? "herdr"
guard let workspaces = herdrJSON(herdr, ["workspace", "list"])?["workspaces"] as? [[String: Any]],
      let first = workspaces.min(by: { ($0["number"] as? Int ?? .max) < ($1["number"] as? Int ?? .max) }),
      let workspace = first["workspace_id"] as? String else { exit(0) }

let width = sidebarTextWidth()
let (played, remaining) = progress(min(playback.position, track.duration), track.duration, width: width)
var tokens = [
    // Herdr indents an entry's first row 2 columns less than the rest; two braille blanks
    // line the title up with the TODO title and the rows below.
    "np_h": "\u{2800}\u{2800}" + (playback.state == .playing ? "NOW PLAYING" : "PAUSED"),
    "np_t": clip(track.name, width),
    "np_p": played,
    "np_r": remaining,
    "np_gap": "\u{2800}",  // a braille blank; herdr trims spaces from token values
]
// Herdr puts " · " between the artist and album tokens; a cramped album is left out.
let albumRoom = width - textWidth(track.artist) - 3
if albumRoom >= 8 {
    tokens["np_a"] = track.artist
    tokens["np_l"] = clip(track.album, albumRoom)
} else {
    tokens["np_a"] = clip(track.artist, width)
}
var args = ["workspace", "report-metadata", workspace, "--source", source, "--ttl-ms", tokenTTL]
args += tokens.sorted { $0.key < $1.key }.flatMap { ["--token", "\($0.key)=\($0.value)"] }
if tokens["np_l"] == nil { args += ["--clear-token", "np_l"] }
_ = herdrJSON(herdr, args)

/// The progress row as two tokens, coloured apart in herdr/config.toml: "1:23 ━━━━━━" and
/// "━━━━━━━━━━━━ 5:12". Herdr joins them with " · ", which marks the playhead; the row is
/// `width` columns wide.
private func progress(_ position: Double, _ duration: Double, width: Int) -> (played: String, remaining: String) {
    let elapsed = formatTime(position)
    let total = formatTime(duration)
    let bar = max(width - textWidth(elapsed) - textWidth(total) - 2 - 3, 0)
    let done = duration > 0 ? min(Int((position / duration * Double(bar)).rounded()), bar) : 0
    return (elapsed + " " + String(repeating: "━", count: done), String(repeating: "━", count: bar - done) + " " + total)
}

private func formatTime(_ seconds: Double) -> String {
    let s = Int(seconds)
    return s >= 3600
        ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
        : String(format: "%d:%02d", s / 60, s % 60)
}

/// Text columns in a sidebar row below the first: ui.sidebar_width minus herdr's indent,
/// scrollbar and divider columns (6), as herdr-todos computes it.
private func sidebarTextWidth() -> Int {
    let path = env["HERDR_CONFIG_PATH"] ?? NSString(string: "~/.config/herdr/config.toml").expandingTildeInPath
    let config = (try? String(contentsOfFile: path, encoding: .utf8)) ?? ""
    let match = config.range(of: "(?m)^sidebar_width\\s*=\\s*\\d+", options: .regularExpression)
        .flatMap { Int(config[$0].split(separator: "=")[1].trimmingCharacters(in: .whitespaces)) }
    return (match ?? 26) - 6
}

/// Terminal columns a character takes; unassigned and private-use code points count as one.
private func cellWidth(_ char: Character) -> Int {
    var width = 0
    for (i, scalar) in char.unicodeScalars.enumerated() {
        let w = Int(wcwidth(wchar_t(scalar.value)))
        width += w > 0 ? w : i == 0 ? 1 : 0
    }
    return min(width, 2)
}

private func textWidth(_ text: String) -> Int {
    text.reduce(0) { $0 + cellWidth($1) }
}

/// `text` cut to `width` columns, ending in … when it was cut.
private func clip(_ text: String, _ width: Int) -> String {
    guard textWidth(text) > width else { return text }
    var out = ""
    var used = 0
    for char in text {
        let w = cellWidth(char)
        guard used + w <= width - 1 else { break }
        out.append(char)
        used += w
    }
    while out.last == " " { out.removeLast() }
    return out + "…"
}
