import { invoke } from '@tauri-apps/api/core';
import { msg } from '../i18n';
import type { Meeting } from '../types';
import { hasAudio, speakers } from './meetingStorage';

export type Profile = { id: string; name: string; count: number };
export const enabled = () => localStorage.getItem('voice.recognition') === 'on';
export const eligible = (key: string) => /^speaker_[0-7]$/.test(key);
export function available(m: Meeting, live: boolean) {
  return (
    enabled() &&
    m.data.source !== 'mic' &&
    !m.interrupted &&
    !m.deletionPending &&
    (live || hasAudio(m))
  );
}
export const session = (id: string | null) =>
  invoke<void>('voice_session', { id });
type Sample = { id: string; speaker: string; live: boolean };
type Command =
  | { op: 'list' | 'clear' }
  | { op: 'delete'; profile: string }
  | { op: 'rename'; profile: string; name: string }
  | ({ op: 'match' } & Sample)
  | ({ op: 'enroll'; profile: string | null; name: string } & Sample);
export function voice<T = void>(request: Command) {
  return invoke<T>('voice_request', { request });
}
export const listProfiles = () => voice<Profile[]>({ op: 'list' });
export function message(e: unknown) {
  switch (String(e)) {
    case 'voice.short':
      return msg('En az 2,5 saniyelik üç ayrı konuşma bölümü gerekli.');
    case 'voice.mixed':
      return msg('Ses örnekleri tutarsız. Konuşmacı ayrımını kontrol et.');
    case 'voice.audio':
      return msg('Bu konuşmacının sesine erişilemiyor.');
    case 'voice.locked':
      return msg('Profiller açılamadı. Anahtar Zinciri erişimini kontrol et.');
    case 'voice.duplicate':
      return msg(
        'Bu ad kayıtlı. Mevcut profili seç veya farklı bir ad kullan.',
      );
    case 'voice.different':
      return msg('Ses seçilen profille uyuşmuyor. Örnek eklenmedi.');
    case 'voice.name':
      return msg('Geçerli bir ad gir.');
    case 'voice.missing':
      return msg('Profil bulunamadı.');
    default:
      return msg('Ses profili işlemi tamamlanamadı.');
  }
}
// Retry once after five more qualifying turns. A dismissed suggestion stays dismissed.
export function ready(m: Meeting) {
  const counts: Record<string, number> = {};
  for (const seg of m.data.segments) {
    const k = seg.speaker_id;
    if (eligible(k) && !m.data.names[k] && seg.end_ms - seg.start_ms >= 2500)
      counts[k] = (counts[k] || 0) + 1;
  }
  return Object.entries(counts)
    .filter(([, n]) => n >= 5)
    .map(([key, n]) => ({ key, batch: n >= 10 ? 2 : 1 }));
}

export type Identity = Pick<Profile, 'id' | 'name'>;
const label = (name: string) =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');

// A diarization slot is not a person. Prefer confirmed profile IDs, falling
// back to a single manually labelled remote speaker in this meeting only.
export function profileTarget(m: Meeting, source: string, hit: Identity) {
  const slots = speakers(m).filter((k) => eligible(k) && k !== source);
  const ids = m.data.speakerProfiles || {};
  const confirmed = slots.filter((k) => ids[k] === hit.id);
  const candidates = confirmed.length ? confirmed : slots.filter(
    (k) => !ids[k] && label(m.data.names[k] || '') === label(hit.name),
  );
  return candidates.length > 1 ? null : candidates[0] || '';
}

export function speakerEdit(
  m: Meeting, id: string, name: string, merge: string, profile?: string,
) {
  const names = { ...m.data.names };
  const speakerProfiles = { ...m.data.speakerProfiles };
  if (profile || names[id] !== name.trim() || merge) delete speakerProfiles[id];
  if (profile) speakerProfiles[merge || id] = profile;
  if (!merge) {
    names[id] = name.trim();
    return { names, speakerProfiles };
  }
  delete names[id];
  return {
    names, speakerProfiles,
    segments: m.data.segments.map((s) =>
      s.speaker_id === id ? { ...s, speaker_id: merge } : s,
    ),
  };
}
