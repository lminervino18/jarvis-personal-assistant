import AlarmKit

/// The metadata of JARVIS's alarms and timers. The widgets extension shows a timer's countdown with
/// the same `AlarmAttributes<JarvisAlarm>`, so both targets build this file.
@available(iOS 26.0, *)
struct JarvisAlarm: AlarmMetadata {}
