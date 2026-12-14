import Foundation

/// The binary WebSocket frame of `packages/contracts/src/audio.ts`: [kind][turn id as 16 bytes][PCM s16le].
public enum AudioFrame {
    public static let microphone: UInt8 = 0x01
    public static let reply: UInt8 = 0x02

    public static func encode(kind: UInt8, turnId: UUID, pcm: Data) -> Data {
        var frame = Data([kind])
        withUnsafeBytes(of: turnId.uuid) { frame.append(contentsOf: $0) }
        frame.append(pcm)
        return frame
    }

    public static func decode(_ frame: Data) -> (kind: UInt8, turnId: UUID, pcm: Data)? {
        guard frame.count >= 17 else { return nil }
        let bytes = [UInt8](frame.prefix(17))
        var uuid = UUID().uuid
        withUnsafeMutableBytes(of: &uuid) { $0.copyBytes(from: bytes[1..<17]) }
        return (bytes[0], UUID(uuid: uuid), Data(frame.dropFirst(17)))
    }

    public static func bytes(of frame: [Int16]) -> Data {
        frame.withUnsafeBufferPointer { Data(buffer: $0) }
    }
}

extension UUID {
    /// The id as the server writes it: lowercase, as `bytesToUuid` decodes audio frames.
    public var wire: String { uuidString.lowercased() }
}
