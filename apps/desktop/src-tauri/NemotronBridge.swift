import Foundation
import CoreML

// Rust exclusively owns each handle and serializes calls via the pipeline mutex.
@_cdecl("meeting_nemotron_new")
public func createDiarizer(_ path: UnsafePointer<CChar>) -> UnsafeMutableRawPointer? {
    autoreleasepool {
        do {
            let dir = URL(fileURLWithPath: String(cString: path), isDirectory: true)
            let bytes = try Data(contentsOf: dir.appendingPathComponent("learnable_sil_emb.bin"))
            let config = Nemotron3Config.fast32
            guard bytes.count == config.preEncoderDims * 4 else { return nil }
            let silence = bytes.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
            let options = MLModelConfiguration()
            options.computeUnits = .all
            let model = try MLModel(contentsOf: dir.appendingPathComponent("fast32.mlmodelc"), configuration: options)
            let models = try Nemotron3Models(config: config, model: model, silenceEmbedding: silence)
            let diarizer = Nemotron3Diarizer(config: config, models: models)
            return Unmanaged.passRetained(diarizer).toOpaque()
        } catch {
            return nil
        }
    }
}

@_cdecl("meeting_nemotron_free")
public func releaseDiarizer(_ handle: UnsafeMutableRawPointer) {
    Unmanaged<Nemotron3Diarizer>.fromOpaque(handle).release()
}

@_cdecl("meeting_nemotron_reset")
public func resetDiarizer(_ handle: UnsafeMutableRawPointer) {
    Unmanaged<Nemotron3Diarizer>.fromOpaque(handle).takeUnretainedValue().reset()
}

// One dominant speaker per 10 ms, -1 for non-speech. Preserve the original
// time axis across silence. The caller flushes the right context exactly once.
@_cdecl("meeting_nemotron_push")
public func pushAudio(_ handle: UnsafeMutableRawPointer, _ samples: UnsafePointer<Float>,
                      _ count: Int, _ final: Int32, _ labels: UnsafeMutablePointer<Int8>,
                      _ capacity: Int) -> Int {
    autoreleasepool {
        let d = Unmanaged<Nemotron3Diarizer>.fromOpaque(handle).takeUnretainedValue()
        do {
            if count > 0 { d.appendAudio(Array(UnsafeBufferPointer(start: samples, count: count))) }
            let results = try (final == 0 ? d.processBufferedAudio() : d.finishStream())
            var written = 0
            for chunk in results {
                guard chunk.numSpeakers == 8, written + chunk.frameCount <= capacity,
                      chunk.probabilities.count == chunk.frameCount * 8 else { return -1 }
                for base in stride(from: 0, to: chunk.frameCount * 8, by: 8) {
                    var best: Float = 0.5
                    var speaker: Int8 = -1
                    for slot in 0..<8 {
                        let score = chunk.probabilities[base + slot]
                        guard score.isFinite else { return -1 }
                        if score > best { best = score; speaker = Int8(slot) }
                    }
                    labels[written] = speaker
                    written += 1
                }
            }
            return written
        } catch {
            return -1
        }
    }
}
