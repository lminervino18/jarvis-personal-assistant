import Accelerate
import Foundation

/// Silero VAD v6 (MIT) at 16 kHz, computed with Accelerate from the weights that
/// `apps/ios/scripts/silero-weights.mjs` writes: the probability of speech in each 512-sample window,
/// with the model's memory carried from one window to the next, as the web runs it.
public final class Silero {
    public static let windowSamples = 512

    private static let contextSamples = 64
    private static let paddedSamples = 640
    private static let bins = 129
    private static let filterLength = 256
    private static let hop = 128
    private static let frames = 4
    private static let hidden = 128

    private struct Conv {
        let weight: [Float]
        let bias: [Float]
        let input: Int
        let output: Int
        let stride: Int
    }

    private let basis: [Float]
    private let convs: [Conv]
    private let inputWeights: [Float]
    private let hiddenWeights: [Float]
    private let gateBias: [Float]
    private let decoderWeights: [Float]
    private let decoderBias: Float
    private var context = [Float](repeating: 0, count: Silero.contextSamples)
    private var hiddenState = [Float](repeating: 0, count: Silero.hidden)
    private var cellState = [Float](repeating: 0, count: Silero.hidden)

    public enum LoadError: Error {
        case missing
        case size(Int)
    }

    /// The model bundled with the app.
    public static func bundled() throws -> Silero {
        guard let url = Bundle.module.url(forResource: "silero-v6", withExtension: "bin") else { throw LoadError.missing }
        return try Silero(weights: Data(contentsOf: url))
    }

    public init(weights data: Data) throws {
        var values = [Float](repeating: 0, count: data.count / MemoryLayout<Float>.size)
        _ = values.withUnsafeMutableBytes { data.copyBytes(to: $0) }
        var reader = Reader(values: values)
        basis = reader.take(258 * Self.filterLength)
        var convs: [Conv] = []
        for (input, output, stride) in [(129, 128, 1), (128, 64, 2), (64, 64, 2), (64, 128, 1)] {
            let weight = reader.take(output * input * 3)
            convs.append(Conv(weight: weight, bias: reader.take(output), input: input, output: output, stride: stride))
        }
        self.convs = convs
        inputWeights = reader.take(4 * Self.hidden * Self.hidden)
        hiddenWeights = reader.take(4 * Self.hidden * Self.hidden)
        let inputBias = reader.take(4 * Self.hidden)
        let hiddenBias = reader.take(4 * Self.hidden)
        gateBias = zip(inputBias, hiddenBias).map { $0 + $1 }
        decoderWeights = reader.take(Self.hidden)
        decoderBias = reader.take(1).first ?? 0
        guard reader.offset == values.count, reader.complete else { throw LoadError.size(values.count) }
    }

    /// Forgets the conversation so far: the next window starts from silence.
    public func reset() {
        context = [Float](repeating: 0, count: Self.contextSamples)
        hiddenState = [Float](repeating: 0, count: Self.hidden)
        cellState = [Float](repeating: 0, count: Self.hidden)
    }

    /// The probability of speech in `window` (512 samples in -1...1).
    public func probability(_ window: [Float]) -> Float {
        precondition(window.count == Self.windowSamples)
        var signal = context + window
        context = Array(window.suffix(Self.contextSamples))
        let last = signal.count - 1
        for index in 0..<(Self.paddedSamples - signal.count) { signal.append(signal[last - 1 - index]) }

        var features = magnitudes(signal)
        var channels = Self.bins
        var length = Self.frames
        for conv in convs {
            (features, length) = convolve(features, channels: channels, length: length, conv)
            channels = conv.output
        }
        step(features)
        var output = decoderBias
        for index in 0..<Self.hidden { output += decoderWeights[index] * max(hiddenState[index], 0) }
        return sigmoid(output)
    }

    private func magnitudes(_ signal: [Float]) -> [Float] {
        var frames = [Float](repeating: 0, count: Self.filterLength * Self.frames)
        for frame in 0..<Self.frames {
            for sample in 0..<Self.filterLength {
                frames[sample * Self.frames + frame] = signal[frame * Self.hop + sample]
            }
        }
        var spectrum = [Float](repeating: 0, count: 2 * Self.bins * Self.frames)
        vDSP_mmul(basis, 1, frames, 1, &spectrum, 1, vDSP_Length(2 * Self.bins), vDSP_Length(Self.frames), vDSP_Length(Self.filterLength))
        var result = [Float](repeating: 0, count: Self.bins * Self.frames)
        for index in 0..<(Self.bins * Self.frames) {
            let real = spectrum[index]
            let imaginary = spectrum[Self.bins * Self.frames + index]
            result[index] = (real * real + imaginary * imaginary).squareRoot()
        }
        return result
    }

    private func convolve(_ input: [Float], channels: Int, length: Int, _ conv: Conv) -> ([Float], Int) {
        let outLength = (length + 2 - 3) / conv.stride + 1
        var columns = [Float](repeating: 0, count: channels * 3 * outLength)
        for channel in 0..<channels {
            for tap in 0..<3 {
                for position in 0..<outLength {
                    let source = position * conv.stride + tap - 1
                    if source >= 0 && source < length {
                        columns[(channel * 3 + tap) * outLength + position] = input[channel * length + source]
                    }
                }
            }
        }
        var output = [Float](repeating: 0, count: conv.output * outLength)
        vDSP_mmul(conv.weight, 1, columns, 1, &output, 1, vDSP_Length(conv.output), vDSP_Length(outLength), vDSP_Length(channels * 3))
        for channel in 0..<conv.output {
            for position in 0..<outLength {
                let index = channel * outLength + position
                output[index] = max(output[index] + conv.bias[channel], 0)
            }
        }
        return (output, outLength)
    }

    private func step(_ input: [Float]) {
        let size = 4 * Self.hidden
        var fromInput = [Float](repeating: 0, count: size)
        var fromHidden = [Float](repeating: 0, count: size)
        vDSP_mmul(inputWeights, 1, input, 1, &fromInput, 1, vDSP_Length(size), 1, vDSP_Length(Self.hidden))
        vDSP_mmul(hiddenWeights, 1, hiddenState, 1, &fromHidden, 1, vDSP_Length(size), 1, vDSP_Length(Self.hidden))
        for index in 0..<Self.hidden {
            let gate = { (block: Int) in fromInput[block * Self.hidden + index] + fromHidden[block * Self.hidden + index] + self.gateBias[block * Self.hidden + index] }
            let inputGate = sigmoid(gate(0))
            let forgetGate = sigmoid(gate(1))
            let candidate = tanh(gate(2))
            let outputGate = sigmoid(gate(3))
            cellState[index] = forgetGate * cellState[index] + inputGate * candidate
            hiddenState[index] = outputGate * tanh(cellState[index])
        }
    }

    private func sigmoid(_ value: Float) -> Float {
        1 / (1 + exp(-value))
    }

    private struct Reader {
        let values: [Float]
        var offset = 0
        var complete = true

        mutating func take(_ count: Int) -> [Float] {
            guard offset + count <= values.count else {
                complete = false
                return [Float](repeating: 0, count: count)
            }
            defer { offset += count }
            return Array(values[offset..<(offset + count)])
        }
    }
}
