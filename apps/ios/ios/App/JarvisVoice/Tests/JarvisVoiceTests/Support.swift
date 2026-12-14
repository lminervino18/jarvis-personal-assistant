import Foundation
@testable import JarvisVoice

/// A 20 ms frame whose first sample carries the speech probability, standing in for Silero.
func probability(_ value: Float) -> [Int16] {
    [Int16](repeating: Int16((value * 1000).rounded()), count: 320)
}

let probabilityDetectors: DetectorFactory = { playing in
    ProbabilityDetector(options: playing ? .playback : SpeechVadOptions()) { Float($0[0]) / 1000 }
}
