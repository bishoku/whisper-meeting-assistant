import { msg } from '../i18n';
import { invoke } from '@tauri-apps/api/core';
import { Meeting, MeetingData } from '../types';

export const list = () => invoke<Meeting[]>('list_meetings');
export const create = (data: MeetingData, audio: boolean) =>
  invoke<Meeting>('create_meeting', { data, audio });
export const save = ({ id, data }: Meeting, finish = false) =>
  invoke<Meeting>('save_meeting', { id, data, finish });
export const remove = (id: string, audioOnly = false) =>
  invoke<boolean>('delete_meeting', { id, audioOnly });
export const hasAudio = (m: Meeting) =>
  !!m.wavPath && !m.missing && m.bytes > 44;
export const pending = (m: Meeting) =>
  hasAudio(m) && (!m.data.segments.length || m.interrupted || !!m.data.issue);
export const speaker = (m: Meeting, id: string) =>
  m.data.names[id] ||
  (id === 'Sen'
    ? msg('Sen')
    : id === 'speaker_unknown'
      ? msg('Konuşmacı')
      : id.replace(
          /^speaker_(\d+)$/,
          (_, n) => msg('Konuşmacı ') + (Number(n) + 1),
        ));
export const speakers = (m: Meeting) =>
  Array.from(new Set(m.data.segments.map((s) => s.speaker_id)));

export function sourceLabel(data: MeetingData) {
  if (data.source === 'mic') return msg('Mikrofon');
  if (data.source === 'both')
    return data.sourceName.replace(
      / \+ (mikrofon|microphone)$/,
      msg(' + mikrofon'),
    );
  return data.sourceName;
}
