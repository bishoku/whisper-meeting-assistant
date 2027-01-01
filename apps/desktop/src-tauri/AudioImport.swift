import AppKit
import AudioToolbox
import UniformTypeIdentifiers

@_cdecl("meeting_choose_audio")
public func chooseAudio() -> UnsafeMutablePointer<CChar>? {
    precondition(Thread.isMainThread)
    let panel = NSOpenPanel()
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    panel.allowedContentTypes = [.wav, .mp3, .mpeg4Audio]
    guard panel.runModal() == .OK, let url = panel.url else { return nil }
    return strdup(url.path)
}

@_cdecl("meeting_free_audio_path")
public func freePath(_ path: UnsafeMutablePointer<CChar>) { free(path) }

public typealias ReceivePCM = @convention(c) (UnsafeMutableRawPointer, UnsafePointer<Int16>, Int32) -> Bool

// A nil sink probes metadata without decoding the entire file.
@_cdecl("meeting_read_audio")
public func readAudio(_ path: UnsafePointer<CChar>, _ context: UnsafeMutableRawPointer?,
                      _ sink: ReceivePCM?) -> Double {
    let url = URL(fileURLWithPath: String(cString: path))
    var file: ExtAudioFileRef?
    guard ExtAudioFileOpenURL(url as CFURL, &file) == noErr, let file else { return -1 }
    defer { ExtAudioFileDispose(file) }
    var src = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout.size(ofValue: src))
    guard ExtAudioFileGetProperty(file, kExtAudioFileProperty_FileDataFormat, &size, &src) == noErr,
          src.mSampleRate > 0, (1...2).contains(src.mChannelsPerFrame) else { return -1 }
    var length: Int64 = 0
    size = UInt32(MemoryLayout.size(ofValue: length))
    guard ExtAudioFileGetProperty(file, kExtAudioFileProperty_FileLengthFrames, &size, &length) == noErr,
          length > 0 else { return -1 }
    let seconds = Double(length) / src.mSampleRate
    guard let sink, let context else { return seconds }
    var dst = AudioStreamBasicDescription(mSampleRate: 16000, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2, mChannelsPerFrame: 1,
        mBitsPerChannel: 16, mReserved: 0)
    size = UInt32(MemoryLayout.size(ofValue: dst))
    guard ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, size, &dst) == noErr else { return -1 }
    let buffer = UnsafeMutablePointer<Int16>.allocate(capacity: 16000)
    defer { buffer.deallocate() }
    while true {
        var count: UInt32 = 16000
        var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
            mNumberChannels: 1, mDataByteSize: 32000, mData: buffer))
        guard ExtAudioFileRead(file, &count, &list) == noErr else { return -1 }
        if count == 0 { return seconds }
        if !sink(context, buffer, Int32(count)) { return -1 }
    }
}
