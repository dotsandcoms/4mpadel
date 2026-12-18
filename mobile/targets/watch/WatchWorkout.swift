import SwiftUI
import HealthKit

/// Kept at the app root so navigating to scoring never ends the workout.
/// Health samples stay in HealthKit, outside the 4M schedule and game payloads.
@MainActor
final class WatchWorkout: NSObject, ObservableObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
  enum Phase { case idle, starting, running, paused, saving, saved }
  @Published private(set) var phase = Phase.idle
  @Published private(set) var heartRate: Int?
  @Published private(set) var calories: Int?
  @Published private(set) var message = ""
  private let health = HKHealthStore()
  private var session: HKWorkoutSession?
  private var builder: HKLiveWorkoutBuilder?
  private var duration = 0.0
  private let pulse = HKQuantityType(.heartRate)
  private let energy = HKQuantityType(.activeEnergyBurned)
  var active: Bool { phase == .running || phase == .paused || phase == .saving }
  var elapsed: TimeInterval { builder?.elapsedTime ?? duration }

  func start(indoor: Bool) async {
    guard session == nil, phase == .idle || phase == .saved else { return }
    guard HKHealthStore.isHealthDataAvailable() else { message = "Health is unavailable on this Watch."; return }
    phase = .starting
    message = ""
    heartRate = nil
    calories = nil
    duration = 0
    do {
      let workout = HKObjectType.workoutType()
      try await health.requestAuthorization(toShare: [workout, energy], read: [pulse, energy])
      guard phase == .starting else { return }
      guard health.authorizationStatus(for: workout) == .sharingAuthorized else {
        fail("Allow 4M to save workouts in Health settings."); return
      }
      let config = HKWorkoutConfiguration()
      config.activityType = .other
      config.locationType = indoor ? .indoor : .outdoor
      let current = try HKWorkoutSession(healthStore: health, configuration: config)
      let live = current.associatedWorkoutBuilder()
      live.dataSource = HKLiveWorkoutDataSource(healthStore: health, workoutConfiguration: config)
      session = current
      builder = live
      current.delegate = self
      live.delegate = self
      let now = Date()
      current.startActivity(with: now)
      try await live.beginCollection(at: now)
      guard session === current, phase == .starting else { return }
      try? await live.addMetadata([HKMetadataKeyWorkoutBrandName: "4M Padel"])
      if session === current && phase == .starting { phase = .running }
    } catch {
      if phase == .starting { fail("Couldn’t start a workout. Check Health access and other active workouts.") }
    }
  }

  func togglePause() {
    if phase == .running { session?.pause() }
    else if phase == .paused { session?.resume() }
  }

  func end() {
    guard phase == .running || phase == .paused else { return }
    phase = .saving
    session?.end()
  }

  func clearSummary() {
    if phase == .saved { phase = .idle }
    if phase == .idle { heartRate = nil; calories = nil; duration = 0; message = "" }
  }

  private func fail(_ reason: String) {
    let previous = session
    session = nil
    builder?.discardWorkout()
    builder = nil
    previous?.end()
    phase = .idle
    message = reason
    heartRate = nil
    calories = nil
  }

  private func finish(_ date: Date) async {
    guard let live = builder else { return }
    phase = .saving
    do {
      try await live.endCollection(at: date)
      duration = live.elapsedTime
      let workout = try await live.finishWorkout()
      guard builder === live else { return }
      guard workout != nil else { fail("Health could not confirm this workout."); return }
      session = nil
      builder = nil
      phase = .saved
    } catch { fail("Workout stopped. Health could not confirm the save.") }
  }

  nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
                                  from fromState: HKWorkoutSessionState, date: Date) {
    Task { @MainActor in
      guard self.session === workoutSession else { return }
      switch toState {
      case .ended: await self.finish(date)
      case .paused: if self.phase == .running { self.phase = .paused }
      case .running: if self.phase == .paused { self.phase = .running }
      default: break
      }
    }
  }
  nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
    Task { @MainActor in
      if self.session === workoutSession { self.fail("Workout interrupted. Check Health for saved activity.") }
    }
  }
  nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}
  nonisolated func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {
    Task { @MainActor in
      guard self.builder === workoutBuilder else { return }
      if types.contains(self.pulse) {
        let unit = HKUnit.count().unitDivided(by: .minute())
        self.heartRate = workoutBuilder.statistics(for: self.pulse)?.mostRecentQuantity().map { Int($0.doubleValue(for: unit).rounded()) }
      }
      if types.contains(self.energy) {
        self.calories = workoutBuilder.statistics(for: self.energy)?.sumQuantity().map { Int($0.doubleValue(for: .kilocalorie()).rounded()) }
      }
    }
  }
}

struct WatchWorkoutPage: View {
  @ObservedObject var workout: WatchWorkout
  @AppStorage("4m-indoor-workout") private var indoor = true
  @State private var confirmEnd = false
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 7) {
        if workout.phase == .idle || workout.phase == .starting {
          HStack {
            WatchMark()
            Text("PADEL").font(.caption.bold()).tracking(1.2)
          }
          Toggle("Indoors", isOn: $indoor).tint(WatchTheme.accent)
          GameButton(title: workout.phase == .starting ? "Starting…" : "Start workout", icon: "play.fill") {
            Task { await workout.start(indoor: indoor) }
          }.disabled(workout.phase == .starting)
          if !workout.message.isEmpty { Text(workout.message).font(.caption).foregroundStyle(WatchTheme.danger) }
          Text("Save padel as an Other workout in Apple Health. Heart rate and active calories stay in Health.")
            .font(.caption2).foregroundStyle(WatchTheme.muted)
        } else {
          VStack(alignment: .leading, spacing: 4) {
            Text(status).font(.system(size: 10, weight: .heavy)).tracking(0.9)
            TimelineView(.periodic(from: .now, by: 1)) { _ in
              Text(Duration.seconds(workout.elapsed).formatted(.time(pattern: .minuteSecond)))
                .font(.system(size: 30, weight: .bold, design: .rounded)).monospacedDigit()
            }
            Label((workout.heartRate.map(String.init) ?? "–") + " bpm", systemImage: "heart.fill")
            Label((workout.calories.map(String.init) ?? "–") + " active kcal", systemImage: "flame.fill")
          }.font(.caption.bold()).padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(.white).background(WatchTheme.ink, in: RoundedRectangle(cornerRadius: 16))
          if workout.phase == .saved {
            GameButton(title: "Done", icon: "checkmark") { workout.clearSummary() }
          } else if workout.phase == .saving {
            ProgressView()
          } else {
            GameButton(title: workout.phase == .paused ? "Resume" : "Pause",
                       icon: workout.phase == .paused ? "play.fill" : "pause.fill") { workout.togglePause() }
            GameButton(title: "End & save", icon: "stop.fill", primary: false) { confirmEnd = true }
          }
        }
      }.padding(.horizontal, 4).padding(.bottom, 14)
    }.watchPage().navigationTitle("Workout").navigationBarTitleDisplayMode(.inline)
      .confirmationDialog("Finish this padel workout?", isPresented: $confirmEnd) {
        Button("End & save") { workout.end() }
      }
  }
  private var status: String {
    switch workout.phase {
    case .paused: return "PAUSED"
    case .saved: return "SAVED TO HEALTH"
    case .saving: return "SAVING"
    default: return "PADEL"
    }
  }
}
