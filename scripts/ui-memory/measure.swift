// Measures the drawings WebKit keeps after repro.html has removed its scroll areas. `tall` is the control: the others
// should end near it, and any more is left behind.
// Run from the repository root on macOS: swift scripts/ui-memory/measure.swift [case ...]
// It needs `footprint`, which can't read another process from inside a sandbox.
// Each case gets its own webview, so its own process, in its own invisible window that never takes focus.
import Cocoa
import WebKit

let page = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("repro.html")
let requested = Array(CommandLine.arguments.dropFirst())
let cases = requested.isEmpty ? ["tall", "grow", "shrink", "workaround"] : requested

setvbuf(stdout, nil, _IONBF, 0)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

@MainActor func invisibleWindow() -> NSWindow {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1470, height: 922), styleMask: [.titled], backing: .buffered, defer: false)
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    window.collectionBehavior = [.stationary, .ignoresCycle, .canJoinAllSpaces]
    window.orderBack(nil)
    return window
}

func shell(_ command: String) -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/sh")
    process.arguments = ["-c", command]
    let pipe = Pipe()
    process.standardOutput = pipe
    try! process.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
}

@MainActor func graphicsMB(_ webview: WKWebView) -> Int {
    let pid = (webview.value(forKey: "_webProcessIdentifier") as! NSNumber).intValue
    let command = "footprint \(pid) | awk '/\\(graphics\\)/ { m = $2 == \"KB\" ? $1 / 1024 : $2 == \"MB\" ? $1 : 0; sum += m } END { if (NR > 5) printf \"%d\", sum }'"
    guard let megabytes = Int(shell(command)) else {
        print("footprint could not read process \(pid). Run this outside a sandbox.")
        exit(1)
    }
    return megabytes
}

@MainActor func measure(_ name: String) async throws {
    let window = invisibleWindow()
    window.isReleasedWhenClosed = false
    let webview = WKWebView(frame: window.contentView!.bounds)
    // WebKit stops drawing a window it thinks nobody can see. This private switch keeps it drawing.
    let selector = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
    typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
    unsafeBitCast(webview.method(for: selector), to: Setter.self)(webview, selector, false)
    window.contentView!.addSubview(webview)
    webview.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
    try await Task.sleep(for: .seconds(2))
    _ = try await webview.callAsyncJavaScript("await run(name)", arguments: ["name": name], in: nil, contentWorld: .page)
    // WebKit frees most of what it will free within a few seconds.
    try await Task.sleep(for: .seconds(4))
    print("\(name): \(graphicsMB(webview)) MB of graphics memory with nothing on the page")
    window.close()
}

Task { @MainActor in
    do {
        try await withThrowingTaskGroup(of: Void.self) { group in
            for name in cases {
                group.addTask { try await measure(name) }
            }
            try await group.waitForAll()
        }
        exit(0)
    } catch {
        print("failed: \(error)")
        exit(1)
    }
}
app.run()
