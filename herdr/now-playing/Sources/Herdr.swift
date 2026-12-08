import Foundation

/// Runs a herdr CLI command and returns the `result` object of its JSON reply.
func herdrJSON(_ herdr: String, _ args: [String]) -> [String: Any]? {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: herdr.contains("/") ? herdr : "/usr/bin/env")
    process.arguments = herdr.contains("/") ? args : [herdr] + args
    let stdout = Pipe()
    process.standardOutput = stdout
    process.standardError = FileHandle.nullDevice
    guard (try? process.run()) != nil else { return nil }
    let data = stdout.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    return reply?["result"] as? [String: Any]
}
