import SwiftUI
import CoreLocation
import MapKit
import WatchKit
import UserNotifications

/// Store only the confirmed destination and ETA, never the player's location.
@MainActor
final class WatchTravel: NSObject, ObservableObject, CLLocationManagerDelegate {
  struct Plan: Codable {
    let scope: String
    let id: String
    let venue: String
    let name: String
    let latitude: Double
    let longitude: Double
    let start: Date
    let leave: Date
    let minutes: Int
    let checked: Date
  }
  private let key = "4m-departures-v1"
  private let center = UNUserNotificationCenter.current()
  private let location = CLLocationManager()
  private var snapshot = ScheduleSnapshot.empty
  private var pending: (ScheduleItem, MKMapItem)?
  private var requests = [String: UUID]()
  @Published private(set) var plans = [String: Plan]()
  @Published private(set) var messages = [String: String]()
  @Published private(set) var setting: String?

  override init() {
    super.init()
    if let data = UserDefaults.standard.data(forKey: key),
       let saved = try? JSONDecoder().decode([String: Plan].self, from: data) { plans = saved }
    location.delegate = self
  }

  func reconcile(_ current: ScheduleSnapshot, active: Bool) {
    if snapshot.watchScope != current.watchScope {
      pending = nil
      setting = nil
      messages.removeAll()
      requests.removeAll()
    }
    snapshot = current
    for plan in Array(plans.values) {
      guard current.signedIn, plan.scope == current.watchScope,
            let item = current.items.first(where: { $0.id == plan.id }),
            DepartureReminder.eligible(item), item.venue == plan.venue, let start = item.start else {
        remove(plan.id)
        continue
      }
      let changed = start != plan.start
      if changed { remove(plan.id) }
      guard active, requests[plan.id] == nil, changed || (plan.leave > Date() && Date().timeIntervalSince(plan.checked) > 300) else { continue }
      guard allowed else { messages[item.id] = "Enable location to update travel time."; continue }
      let placemark = MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: plan.latitude, longitude: plan.longitude))
      let place = MKMapItem(placemark: placemark)
      place.name = plan.name
      calculate(item, place: place, manual: false)
    }
  }

  func select(_ item: ScheduleItem, place: MKMapItem) {
    guard setting == nil else { return }
    setting = item.id
    messages[item.id] = nil
    if location.authorizationStatus == .notDetermined {
      pending = (item, place)
      location.requestWhenInUseAuthorization()
    } else {
      calculate(item, place: place, manual: true)
    }
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    Task { @MainActor in
      guard let (item, place) = pending, location.authorizationStatus != .notDetermined else { return }
      pending = nil
      calculate(item, place: place, manual: true)
    }
  }

  private var allowed: Bool {
    location.authorizationStatus == .authorizedWhenInUse || location.authorizationStatus == .authorizedAlways
  }

  private func calculate(_ item: ScheduleItem, place: MKMapItem, manual: Bool) {
    let id = item.id
    guard allowed, let start = item.start, let scope = snapshot.watchScope else {
      if manual { setting = nil }
      messages[id] = "Allow location while using 4M to calculate your drive."
      return
    }
    let token = UUID()
    requests[id] = token
    Task {
      defer {
        if requests[id] == token {
          requests[id] = nil
          if manual { setting = nil }
        }
      }
      @MainActor func valid() -> Bool {
        requests[id] == token && snapshot.signedIn && scope == snapshot.watchScope &&
          snapshot.items.contains { $0.id == id && $0.venue == item.venue && $0.start == start && DepartureReminder.eligible($0) }
      }
      do {
        if manual {
          let consent = try await center.requestAuthorization(options: [.alert, .sound])
          guard valid() else { return }
          guard consent else { messages[id] = "Enable notifications in Watch settings."; return }
        }
        let request = MKDirections.Request()
        request.source = .forCurrentLocation()
        request.destination = place
        request.transportType = .automobile
        request.arrivalDate = max(Date(), start.addingTimeInterval(-DepartureReminder.buffer))
        let response = try await MKDirections(request: request).calculateETA()
        guard valid() else { return }
        guard let departure = DepartureReminder.make(start: start, seconds: response.expectedTravelTime) else {
          messages[id] = "Maps couldn’t estimate this drive."
          return
        }
        let name = place.name ?? item.venue
        let notification = "4m-leave-" + id
        if departure.fireAt > Date() {
          let content = UNMutableNotificationContent()
          content.title = "Time to leave"
          content.body = "\(name) · \(departure.minutes) min drive · \(item.title)"
          content.userInfo = ["url": item.watchDestination.absoluteString]
          content.sound = .default
          let delay = max(1, departure.fireAt.timeIntervalSinceNow)
          try await center.add(UNNotificationRequest(identifier: notification, content: content,
            trigger: UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)))
          guard valid() else {
            if plans[id] == nil { center.removePendingNotificationRequests(withIdentifiers: [notification]) }
            return
          }
        } else {
          center.removePendingNotificationRequests(withIdentifiers: [notification])
          if !manual, plans[id]?.leave ?? .distantPast > Date() { WKInterfaceDevice.current().play(.notification) }
        }
        let point = place.placemark.coordinate
        plans[id] = Plan(scope: scope, id: id, venue: item.venue, name: name, latitude: point.latitude,
          longitude: point.longitude, start: start, leave: departure.fireAt, minutes: departure.minutes, checked: Date())
        messages[id] = nil
        persist()
      } catch {
        if valid() { messages[id] = "Couldn’t update travel time. Check location and connection." }
      }
    }
  }

  func remove(_ id: String) {
    requests[id] = nil
    if setting == id { setting = nil; pending = nil }
    center.removePendingNotificationRequests(withIdentifiers: ["4m-leave-" + id])
    plans[id] = nil
    messages[id] = nil
    persist()
  }

  private func persist() {
    UserDefaults.standard.set(try? JSONEncoder().encode(plans), forKey: key)
  }
}

struct WatchTravelButton: View {
  @EnvironmentObject private var travel: WatchTravel
  let item: ScheduleItem
  @State private var searching = false
  @State private var choices: [MKMapItem] = []
  @State private var failure = false

  var body: some View {
    if DepartureReminder.eligible(item) {
      VStack(alignment: .leading, spacing: 6) {
        if let plan = travel.plans[item.id], plan.start == item.start, plan.venue == item.venue {
          TimelineView(.periodic(from: .now, by: 60)) { context in
            VStack(alignment: .leading, spacing: 4) {
              Label(plan.leave > context.date ? "Leave at " + plan.leave.formatted(date: .omitted, time: .shortened) : "Leave now",
                    systemImage: "car.fill").font(.caption.bold())
              Text(plan.name)
              Text("\(plan.minutes) min drive · 15 min early")
              Text("Checked " + plan.checked.formatted(date: .omitted, time: .shortened))
            }.font(.caption2)
          }
          Button("Remove alert") { travel.remove(item.id); choices = [] }.font(.caption.bold())
        } else if travel.setting == item.id {
          ProgressView("Checking drive…")
        } else if choices.isEmpty {
          GameButton(title: searching ? "Finding…" : "Time to leave", icon: "car.fill", primary: false) {
            Task { await findVenue() }
          }.disabled(searching)
          if failure { Text("Venue not found. Check the address on iPhone.").font(.caption2) }
        } else {
          Text("Confirm your venue").font(.caption.bold())
          Text("Get a driving reminder from your current location to arrive 15 minutes early.").font(.caption2)
          ForEach(choices.indices, id: \.self) { index in
            let place = choices[index]
            Button { travel.select(item, place: place) } label: {
              VStack(alignment: .leading, spacing: 3) {
                Text(place.name ?? item.venue).font(.caption.bold())
                Text(place.placemark.title ?? "").font(.caption2).foregroundStyle(WatchTheme.muted)
              }.gameCard()
            }.buttonStyle(.plain).disabled(travel.setting != nil)
          }
          Button("Cancel") { choices = [] }.font(.caption.bold())
        }
        if let message = travel.messages[item.id] { Text(message).font(.caption2).foregroundStyle(WatchTheme.danger) }
      }
    }
  }

  @MainActor private func findVenue() async {
    searching = true
    defer { searching = false }
    let request = MKLocalSearch.Request()
    request.naturalLanguageQuery = [item.venue, item.kind == "event" ? item.subtitle : "", "South Africa"]
      .filter { !$0.isEmpty }.joined(separator: ", ")
    let response = try? await MKLocalSearch(request: request).start()
    choices = Array((response?.mapItems ?? []).prefix(4))
    failure = choices.isEmpty
  }
}
