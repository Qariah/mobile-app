// @ai Qariah — the iOS exit probe (issues #301 and #1187, TECH_DEBT #196).
//
// REPORT-ONLY. It changes no app behaviour.
//
// Sentry reports QARIAHV2-1Z ("WatchdogTermination") when a foreground
// process ends with no crash report. Sentry decides by elimination, so the
// event cannot say why the process ended. In 2026-09..12 most of these events
// were processes that ended 1 to 6 s after launch, again and again, with no
// memory warning and no app hang event. Three causes remain:
//
//   1. A fast memory spike: jetsam kills the app before a warning arrives.
//   2. A main-thread block shorter than Sentry's 3 s hang threshold.
//   3. Something else (a termination that no handler sees).
//
// This probe records the numbers that tell them apart, and keeps them over the
// kill. A background timer samples, in each tick:
//
//   footprint   phys_footprint from TASK_VM_INFO: the counter that jetsam uses
//               (not resident_size, which DeviceInfo.getUsedMemory() reads).
//   headroom    os_proc_available_memory(): the bytes left before the jetsam
//               limit of this process.
//   main stall  how long the main queue has not run a ping that the timer sent.
//
// The last sample goes to a small file at each tick (one pwrite of a fixed
// size; no new file). The next process moves that file to `previous.json`, and
// JS reads it once (services/diagnostics/iosExitRecord.ts). A sample is 250 ms
// apart for the first 30 s of the process, then 1 s apart. The timer stops in
// the background.
//
// Everything here fails closed: an error stops the probe, and never throws.

import Darwin
import Foundation
import UIKit
import os

final class QariahExitProbe {
  static let shared = QariahExitProbe()

  private static let recordSize = 1024
  private static let fastIntervalMs = 250
  private static let slowIntervalMs = 1000
  private static let fastPhaseMs: Int64 = 30_000
  private static let bytesPerMb: UInt64 = 1_048_576

  private let queue = DispatchQueue(label: "com.qariah.exit-probe", qos: .utility)

  // All of the state below is read and written on `queue` only.
  private var started = false
  private var fd: Int32 = -1
  private var timer: DispatchSourceTimer?
  private var timerIsFast = false
  private var previous: [String: Any]?
  private var previousURL: URL?
  private var processStartMs: Int64 = 0
  private var build = "unknown"
  private var state = "launching"
  private var samples = 0
  private var footprintMb = -1
  private var headroomMb = -1
  private var peakFootprintMb = -1
  private var minHeadroomMb = -1
  private var mainStallMs = 0
  private var maxMainStallMs = 0
  private var memoryWarnings = 0
  private var warningHeadroomMb = -1
  private var pingPending = false
  private var pingSentNs: UInt64 = 0
  private var observers: [NSObjectProtocol] = []

  private init() {}

  // MARK: - Public surface (any thread)

  /// Starts the probe once per process. Later calls do nothing.
  func start() {
    queue.async { self.startOnQueue() }
  }

  /// The record of the previous process, or an empty map when there is none.
  func previousRecord() -> [String: Any] {
    return queue.sync {
      startOnQueue()
      return previous ?? [:]
    }
  }

  /// Deletes the record of the previous process (JS has reported it).
  func clearPrevious() {
    queue.async {
      self.previous = nil
      if let url = self.previousURL {
        try? FileManager.default.removeItem(at: url)
      }
    }
  }

  /// A footprint reading now: footprint, headroom and their sum (the limit).
  func footprintNow() -> [String: Any] {
    var out: [String: Any] = [:]
    guard let footprint = QariahExitProbe.physFootprint() else { return out }
    let footprintMb = Int(footprint / QariahExitProbe.bytesPerMb)
    out["footprint_mb"] = footprintMb
    let available = QariahExitProbe.availableMemory()
    if available > 0 {
      let headroomMb = Int(available / QariahExitProbe.bytesPerMb)
      out["headroom_mb"] = headroomMb
      out["limit_mb"] = footprintMb + headroomMb
    }
    return out
  }

  // MARK: - Start

  private func startOnQueue() {
    if started { return }
    started = true
    build = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "unknown"
    processStartMs = QariahExitProbe.processStartMs() ?? QariahExitProbe.nowMs()

    guard
      let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
    else { return }
    let dir = caches.appendingPathComponent("qariah-exit-probe", isDirectory: true)
    let current = dir.appendingPathComponent("current.json")
    let prev = dir.appendingPathComponent("previous.json")
    previousURL = prev
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      // The newer record wins: when the last process also died before JS
      // reported its predecessor, that older record goes.
      if FileManager.default.fileExists(atPath: current.path) {
        try? FileManager.default.removeItem(at: prev)
        try FileManager.default.moveItem(at: current, to: prev)
      }
    } catch {
      return
    }
    previous = QariahExitProbe.readRecord(at: prev)

    fd = open(current.path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
    if fd < 0 { return }

    observeLifecycle()
    sampleAndWrite()
    startTimer(fast: true)
  }

  // MARK: - Lifecycle

  private func observeLifecycle() {
    let center = NotificationCenter.default
    let pairs: [(Notification.Name, String)] = [
      (UIApplication.didBecomeActiveNotification, "active"),
      (UIApplication.willResignActiveNotification, "inactive"),
      (UIApplication.willEnterForegroundNotification, "inactive"),
      (UIApplication.didEnterBackgroundNotification, "background"),
    ]
    for (name, newState) in pairs {
      observers.append(
        center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in
          self?.queue.async { self?.setState(newState) }
        })
    }
    // The process ends right after this notification, so write at once.
    observers.append(
      center.addObserver(
        forName: UIApplication.willTerminateNotification, object: nil, queue: nil
      ) { [weak self] _ in
        self?.queue.sync { self?.setState("terminated") }
      })
    observers.append(
      center.addObserver(
        forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil
      ) { [weak self] _ in
        self?.queue.async {
          guard let self = self else { return }
          self.memoryWarnings += 1
          self.sampleAndWrite()
          self.warningHeadroomMb = self.headroomMb
          self.write()
        }
      })
  }

  private func setState(_ newState: String) {
    state = newState
    sampleAndWrite()
    if newState == "background" || newState == "terminated" {
      stopTimer()
    } else if timer == nil {
      startTimer(fast: elapsedMs() < QariahExitProbe.fastPhaseMs)
    }
  }

  // MARK: - Timer

  private func startTimer(fast: Bool) {
    stopTimer()
    let intervalMs = fast ? QariahExitProbe.fastIntervalMs : QariahExitProbe.slowIntervalMs
    let source = DispatchSource.makeTimerSource(queue: queue)
    source.schedule(
      deadline: .now() + .milliseconds(intervalMs),
      repeating: .milliseconds(intervalMs),
      leeway: .milliseconds(intervalMs / 5))
    source.setEventHandler { [weak self] in self?.tick() }
    timer = source
    timerIsFast = fast
    source.resume()
  }

  private func stopTimer() {
    timer?.cancel()
    timer = nil
  }

  private func tick() {
    sampleAndWrite()
    if timerIsFast && elapsedMs() >= QariahExitProbe.fastPhaseMs {
      startTimer(fast: false)
    }
  }

  // MARK: - Sample

  private func sampleAndWrite() {
    samples += 1
    if let footprint = QariahExitProbe.physFootprint() {
      footprintMb = Int(footprint / QariahExitProbe.bytesPerMb)
      peakFootprintMb = max(peakFootprintMb, footprintMb)
    }
    let available = QariahExitProbe.availableMemory()
    if available > 0 {
      headroomMb = Int(available / QariahExitProbe.bytesPerMb)
      minHeadroomMb = minHeadroomMb < 0 ? headroomMb : min(minHeadroomMb, headroomMb)
    }

    // The main-thread heartbeat: the age of a ping that the main queue has not
    // run yet. Zero when the last ping ran.
    let now = DispatchTime.now().uptimeNanoseconds
    if pingPending {
      mainStallMs = Int((now &- pingSentNs) / 1_000_000)
      maxMainStallMs = max(maxMainStallMs, mainStallMs)
    } else {
      mainStallMs = 0
      pingPending = true
      pingSentNs = now
      DispatchQueue.main.async { [weak self] in
        self?.queue.async { self?.pingPending = false }
      }
    }
    write()
  }

  private func write() {
    if fd < 0 { return }
    let record: [String: Any] = [
      "v": 1,
      "build": build,
      "state": state,
      "uptime_ms": elapsedMs(),
      "footprint_mb": footprintMb,
      "headroom_mb": headroomMb,
      "peak_footprint_mb": peakFootprintMb,
      "min_headroom_mb": minHeadroomMb,
      "main_stall_ms": mainStallMs,
      "max_main_stall_ms": maxMainStallMs,
      "memory_warnings": memoryWarnings,
      "warning_headroom_mb": warningHeadroomMb,
      "samples": samples,
    ]
    guard
      var bytes = try? JSONSerialization.data(withJSONObject: record),
      bytes.count <= QariahExitProbe.recordSize
    else { return }
    // A fixed size, so that one pwrite replaces the whole record. The reader
    // trims the padding.
    bytes.append(contentsOf: [UInt8](repeating: 0x20, count: QariahExitProbe.recordSize - bytes.count))
    let written = bytes.withUnsafeBytes { buffer -> Int in
      pwrite(fd, buffer.baseAddress, buffer.count, 0)
    }
    if written != QariahExitProbe.recordSize {
      close(fd)
      fd = -1
      stopTimer()
    }
  }

  private func elapsedMs() -> Int64 {
    return max(0, QariahExitProbe.nowMs() - processStartMs)
  }

  // MARK: - Readers

  static func readRecord(at url: URL) -> [String: Any]? {
    // JSON allows the trailing space padding, so the data parses as it is.
    guard
      let data = try? Data(contentsOf: url),
      let object = try? JSONSerialization.jsonObject(with: data),
      let dict = object as? [String: Any],
      dict["v"] as? Int == 1
    else { return nil }
    return dict
  }

  /// phys_footprint from TASK_VM_INFO, the counter that jetsam compares to the limit.
  static func physFootprint() -> UInt64? {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(
      MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let result = withUnsafeMutablePointer(to: &info) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    return result == KERN_SUCCESS ? info.phys_footprint : nil
  }

  /// The bytes left before the jetsam limit of this process (0 when unknown).
  static func availableMemory() -> UInt64 {
    return UInt64(os_proc_available_memory())
  }

  static func nowMs() -> Int64 {
    return Int64(Date().timeIntervalSince1970 * 1000)
  }

  /// The wall-clock start of this process, from the kernel.
  static func processStartMs() -> Int64? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    let result = mib.withUnsafeMutableBufferPointer { buffer in
      sysctl(buffer.baseAddress, u_int(buffer.count), &info, &size, nil, 0)
    }
    if result != 0 { return nil }
    let start = info.kp_proc.p_un.__p_starttime
    let ms = Int64(start.tv_sec) * 1000 + Int64(start.tv_usec) / 1000
    return ms > 0 ? ms : nil
  }
}
