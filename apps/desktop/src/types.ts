export type AudioChannel = 'Mic' | 'System';

export interface SegmentPayload {
  text: string;
  start_ms: number;
  end_ms: number;
}

export interface DiarizedSegmentPayload {
  speaker_id: string;
  text: string;
  start_ms: number;
  end_ms: number;
  channel: AudioChannel;
}

export interface DiarizedResultPayload {
  segments: DiarizedSegmentPayload[];
  processing_time_ms: number;
  num_speakers: number;
}

export interface PartialResultPayload {
  channel?: AudioChannel;
  text: string;
}

export interface CapturableApp {
  name: string;
  bundle_id: string;
  is_meeting_app: boolean;
}

export type AudioSource = 'mic' | 'sck' | 'both';

export interface RecordingTranscriptSegment {
  speaker_id: string;
  text: string;
  start_ms: number;
  end_ms: number;
}

export interface RecordingTranscript {
  segments: RecordingTranscriptSegment[];
  duration_ms: number;
  processing_time_ms: number;
  num_speakers: number;
}

export interface MeetingData {
  marks?: number[];
  memoryOff?: boolean;
  links?: string[];
  language?: 'tr'|'en';
  title: string;
  createdAt: string;
  durationMs: number;
  source: AudioSource | 'import';
  sourceName: string;
  segments: RecordingTranscriptSegment[];
  names: Record<string, string>;
  speakerProfiles?: Record<string, string>;
  issue?: string;
  notes?: {
    text: string;
    provider: string;
    model: string;
    createdAt: string;
    outdated?: boolean;
  };
  favorite?: boolean;
  tags?: string[];
}
export interface Meeting {
  snapshot?: import('./services/assistant').Snapshot | null;
  id: string;
  data: MeetingData;
  wavPath: string | null;
  bytes: number;
  missing: boolean;
  interrupted: boolean;
  deletionPending: boolean;
}
