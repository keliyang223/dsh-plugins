import AppKit

struct Notice: Decodable {
  let title: String
  let body: String?
  let durationMs: Double?
}

let toastWidth: CGFloat = 360
let hPad: CGFloat = 16
let vPad: CGFloat = 14
let iconSize: CGFloat = 18
let gap: CGFloat = 9
let margin: CGFloat = 24
let spacing: CGFloat = 10
let defaultDurationMs: Double = 8000
let maxToasts = 3

final class ToastPanel: NSPanel {
  var onActivate: (() -> Void)?

  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
  override func mouseDown(with event: NSEvent) {
    onActivate?()
  }
}

final class ToastContentView: NSView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class Toast: Hashable {
  static func == (lhs: Toast, rhs: Toast) -> Bool { lhs === rhs }
  func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
  let panel: ToastPanel
  let height: CGFloat
  var closing = false
  var timer: DispatchWorkItem?

  init(notice: Notice) {
    let titleText = notice.title.isEmpty ? "任务已结束" : notice.title
    let bodyText = (notice.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let durationMs = max(1200, notice.durationMs ?? defaultDurationMs)

    let titleFont = NSFont.systemFont(ofSize: 14, weight: .semibold)
    let bodyFont = NSFont.systemFont(ofSize: 13, weight: .regular)
    let textWidth = toastWidth - hPad * 2 - iconSize - gap

    let bodyAttrs: [NSAttributedString.Key: Any] = [.font: bodyFont]
    let measured = (bodyText as NSString).boundingRect(
      with: NSSize(width: textWidth, height: 60),
      options: [.usesLineFragmentOrigin, .usesFontLeading],
      attributes: bodyAttrs
    )
    let bodyHeight = bodyText.isEmpty ? 0 : max(18, min(ceil(measured.height), 38))
    let titleHeight: CGFloat = 18
    let height = vPad + titleHeight + (bodyHeight > 0 ? 5 + bodyHeight : 0) + vPad
    self.height = height

    let panel = ToastPanel(
      contentRect: NSRect(x: 0, y: 0, width: toastWidth, height: height),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    self.panel = panel
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.isMovable = false
    panel.ignoresMouseEvents = false
    panel.animationBehavior = .none
    panel.isReleasedWhenClosed = false
    panel.hidesOnDeactivate = false

    let root = ToastContentView(frame: NSRect(x: 0, y: 0, width: toastWidth, height: height))
    root.wantsLayer = true
    root.layer?.backgroundColor = NSColor(calibratedRed: 0.095, green: 0.102, blue: 0.12, alpha: 0.97).cgColor
    root.layer?.cornerRadius = 13
    root.layer?.borderWidth = 1
    root.layer?.borderColor = NSColor(calibratedWhite: 1, alpha: 0.16).cgColor
    root.layer?.masksToBounds = true

    let icon = NSImageView(frame: NSRect(x: hPad, y: height - vPad - iconSize, width: iconSize, height: iconSize))
    if let symbol = NSImage(systemSymbolName: "bell.fill", accessibilityDescription: nil) {
      let config = NSImage.SymbolConfiguration(pointSize: 16, weight: .semibold)
      icon.image = symbol.withSymbolConfiguration(config)
      icon.contentTintColor = NSColor(calibratedRed: 0.38, green: 0.64, blue: 1.0, alpha: 1)
    }
    root.addSubview(icon)

    let titleField = NSTextField(labelWithString: titleText)
    titleField.font = titleFont
    titleField.textColor = .white
    titleField.frame = NSRect(
      x: hPad + iconSize + gap,
      y: height - vPad - titleHeight,
      width: textWidth,
      height: titleHeight
    )
    titleField.lineBreakMode = .byTruncatingTail
    titleField.maximumNumberOfLines = 1
    root.addSubview(titleField)

    if bodyHeight > 0 {
      let bodyField = NSTextField(wrappingLabelWithString: bodyText)
      bodyField.font = bodyFont
      bodyField.textColor = NSColor(calibratedWhite: 0.86, alpha: 1)
      bodyField.frame = NSRect(x: hPad + iconSize + gap, y: vPad, width: textWidth, height: bodyHeight)
      bodyField.maximumNumberOfLines = 2
      bodyField.lineBreakMode = .byTruncatingTail
      root.addSubview(bodyField)
    }

    panel.contentView = root

    panel.onActivate = { [weak self] in
      guard let self else { return }
      if let url = URL(string: "dsh://open") {
        NSWorkspace.shared.open(url)
      }
      dismissToast(self, animated: true)
    }

    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      dismissToast(self, animated: true)
    }
    self.timer = work
    DispatchQueue.main.asyncAfter(deadline: .now() + durationMs / 1000, execute: work)
  }
}

var toasts: [Toast] = []
var inputClosed = false

func activeScreen() -> NSScreen {
  let mouse = NSEvent.mouseLocation
  if let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) {
    return screen
  }
  return NSScreen.main ?? NSScreen.screens[0]
}

func layoutToasts(animated: Bool, newToast: Toast? = nil) {
  guard !toasts.isEmpty else { return }
  let vf = activeScreen().visibleFrame
  var bottom = vf.minY + margin
  let x = vf.maxX - toastWidth - margin
  var targets: [Toast: NSRect] = [:]
  for toast in toasts.reversed() where !toast.closing {
    targets[toast] = NSRect(x: x, y: bottom, width: toastWidth, height: toast.height)
    bottom += toast.height + spacing
  }
  if let newToast, let target = targets[newToast] {
    newToast.panel.setFrame(NSRect(x: target.minX, y: target.minY - 10, width: target.width, height: target.height), display: true)
    newToast.panel.alphaValue = 0
    newToast.panel.orderFrontRegardless()
  }
  NSAnimationContext.runAnimationGroup { ctx in
    ctx.duration = animated ? 0.22 : 0
    ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
    for (toast, target) in targets {
      toast.panel.animator().setFrame(target, display: true)
    }
    if let newToast, targets[newToast] != nil {
      newToast.panel.animator().alphaValue = 1
    }
  }
}

func dismissToast(_ toast: Toast, animated: Bool) {
  guard !toast.closing else { return }
  toast.closing = true
  toast.timer?.cancel()
  let finish = {
    toast.panel.orderOut(nil)
    toast.panel.close()
    toasts.removeAll { $0 === toast }
    layoutToasts(animated: true)
    maybeExit()
  }
  if animated {
    NSAnimationContext.runAnimationGroup({ ctx in
      ctx.duration = 0.22
      toast.panel.animator().alphaValue = 0
    }, completionHandler: finish)
  } else {
    finish()
  }
}

func presentToast(_ notice: Notice) {
  let toast = Toast(notice: notice)
  toasts.append(toast)
  while toasts.count > maxToasts {
    let oldest = toasts.removeFirst()
    oldest.closing = true
    oldest.timer?.cancel()
    oldest.panel.orderOut(nil)
    oldest.panel.close()
  }
  layoutToasts(animated: true, newToast: toast)
}

func maybeExit() {
  if inputClosed && toasts.isEmpty {
    NSApplication.shared.terminate(nil)
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let readQueue = DispatchQueue(label: "dsh-task-notify.stdin")
readQueue.async {
  while let line = readLine(strippingNewline: true) {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    guard let data = trimmed.data(using: .utf8),
          let notice = try? JSONDecoder().decode(Notice.self, from: data) else { continue }
    DispatchQueue.main.async {
      presentToast(notice)
    }
  }
  DispatchQueue.main.async {
    inputClosed = true
    maybeExit()
  }
}

let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler {
  for toast in toasts {
    toast.timer?.cancel()
    toast.panel.orderOut(nil)
    toast.panel.close()
  }
  toasts.removeAll()
  NSApplication.shared.terminate(nil)
}
signal(SIGTERM, SIG_IGN)
term.resume()

app.run()
