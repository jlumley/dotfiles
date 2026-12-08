import AppKit
import Foundation

struct Track: Equatable, Codable {
    var id: String
    var name: String
    var artist: String
    var album: String
    var duration: Double  // seconds
}

enum PlayerState {
    case closed, stopped, paused, playing
}

struct Playback {
    var state = PlayerState.closed
    var track: Track?
    var position: Double = 0  // seconds
}

/// Reads the Spotify desktop app with raw Apple events: what AppleScript sends for `get
/// player state` and the like, without the cost of loading AppleScript, which dominates a
/// process that herdr starts every second. Never launches Spotify. One event reads the
/// player, one the track id; the track's details are read only when the id changes, and
/// kept in `cache` between runs.
struct SpotifyReader {
    let cache: URL

    func read() -> Playback {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.spotify.client").first,
              let player = get(property("pALL", of: .null()), from: app.processIdentifier) else {
            return Playback(state: .closed)
        }
        let state: PlayerState
        switch player.forKeyword(fourCC("pPlS"))?.enumCodeValue {
        case fourCC("kPSP"): state = .playing
        case fourCC("kPSp"): state = .paused
        default: state = .stopped
        }
        let current = property("pTrk", of: .null())
        guard state != .stopped,
              let id = get(property("ID  ", of: current), from: app.processIdentifier)?.stringValue else {
            return Playback(state: .stopped)
        }
        var track = (try? Data(contentsOf: cache)).flatMap { try? JSONDecoder().decode(Track.self, from: $0) }
        if track?.id != id {
            func text(_ code: String) -> String {
                get(property(code, of: current), from: app.processIdentifier)?.stringValue ?? ""
            }
            let durationMS = get(property("pDur", of: current), from: app.processIdentifier)?.doubleValue ?? 0
            let new = Track(
                id: id, name: text("pnam"), artist: text("pArt"), album: text("pAlb"),
                duration: durationMS / 1000)
            track = new
            if let data = try? JSONEncoder().encode(new) { try? data.write(to: cache, options: .atomic) }
        }
        return Playback(state: state, track: track, position: player.forKeyword(fourCC("pPos"))?.doubleValue ?? 0)
    }
}

/// Sends a `get` Apple event for `specifier` to process `pid` and returns the reply's
/// result, waiting at most 2 s.
private func get(_ specifier: NSAppleEventDescriptor, from pid: pid_t) -> NSAppleEventDescriptor? {
    let event = NSAppleEventDescriptor(
        eventClass: fourCC("core"), eventID: fourCC("getd"),
        targetDescriptor: NSAppleEventDescriptor(processIdentifier: pid),
        returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
    event.setParam(specifier, forKeyword: fourCC("----"))
    var reply = AppleEvent()
    guard let message = event.aeDesc, AESendMessage(message, &reply, AESendMode(kAEWaitReply), 120) == noErr else {
        return nil
    }
    let result = NSAppleEventDescriptor(aeDescNoCopy: &reply)
    guard (result.paramDescriptor(forKeyword: fourCC("errn"))?.int32Value ?? 0) == 0 else { return nil }
    return result.paramDescriptor(forKeyword: fourCC("----"))
}

/// The object specifier for property `code` of `container` (null: the application), as in
/// Spotify's scripting dictionary (Spotify.app/Contents/Resources/Spotify.sdef).
private func property(_ code: String, of container: NSAppleEventDescriptor) -> NSAppleEventDescriptor {
    let specifier = NSAppleEventDescriptor.record()
    specifier.setDescriptor(NSAppleEventDescriptor(typeCode: fourCC("prop")), forKeyword: fourCC("want"))
    specifier.setDescriptor(NSAppleEventDescriptor(enumCode: fourCC("prop")), forKeyword: fourCC("form"))
    specifier.setDescriptor(NSAppleEventDescriptor(typeCode: fourCC(code)), forKeyword: fourCC("seld"))
    specifier.setDescriptor(container, forKeyword: fourCC("from"))
    return specifier.coerce(toDescriptorType: fourCC("obj ")) ?? specifier
}

private func fourCC(_ code: String) -> FourCharCode {
    code.utf8.reduce(0) { $0 << 8 | FourCharCode($1) }
}
