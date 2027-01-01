import type { MeetingData } from '../types';

const filler = new Set(
  've bir bu şu çok daha için evet hayır tamam şey yani şimdi gibi bugün sonra olarak bizim da de var nasıl merhaba arkadaşlar herkese aslında zaten şöyle yok teşekkür teşekkürler ediyoruz ile ben biz sen o and then hello hi thanks thank the a an this that is are was here what when who how we you so yeah yes just right now today okay let to of in it on for going everyone good morning'.split(
    ' ',
  ),
);

// Rank short phrases locally. Never send a transcript or overwrite a title.
export function suggestTitle(data: MeetingData) {
  const language = data.language || 'tr';
  const sample = data.segments.slice(0, 120).map((s) => s.text);
  const words = (s: string) => s.match(/[\p{L}\d][\p{L}\d'’+.-]*/gu) || [];
  const lower = (s: string) => s.toLocaleLowerCase(language);
  const weight = new Map<string, number>();
  for (const line of sample)
    for (const word of new Set(words(line).map(lower))) {
      if (word.length >= 3 && !filler.has(word))
        weight.set(word, (weight.get(word) || 0) + 1);
    }
  let best = '',
    high = 0;
  for (const line of sample) {
    const tokens = words(line);
    for (let i = 0; i < tokens.length; i++) {
      if (!weight.has(lower(tokens[i]))) continue;
      const parts = tokens.slice(i, i + 6);
      while (parts.length && !weight.has(lower(parts[parts.length - 1])))
        parts.pop();
      const distinct = [...new Set(parts.map(lower))];
      const score =
        distinct.reduce((sum, w) => sum + Math.min(5, weight.get(w) || 0), 0) /
        Math.sqrt(parts.length);
      if (score > high) {
        high = score;
        best = parts.join(' ').replace(/[.-]+$/, '');
      }
    }
  }
  return (best.charAt(0).toLocaleUpperCase(language) + best.slice(1)).slice(
    0,
    100,
  );
}

export function speakingTimes(data: MeetingData) {
  // Count the union of overlapping intervals per speaker.
  const totals = new Map<string, number>(),
    ends = new Map<string, number>();
  let total = 0;
  for (const s of [...data.segments].sort((a, b) => a.start_ms - b.start_ms)) {
    const id = s.speaker_id,
      end = ends.get(id) || 0;
    const delta = Math.max(0, s.end_ms - Math.max(s.start_ms, end));
    ends.set(id, Math.max(end, s.end_ms));
    totals.set(id, (totals.get(id) || 0) + delta);
    total += delta;
  }
  return { totals, total };
}

export function nearestLine(data: MeetingData, ms: number) {
  let best = -1,
    distance = Infinity;
  data.segments.forEach((s, i) => {
    const d = Math.max(0, s.start_ms - ms, ms - s.end_ms);
    if (d < distance) {
      distance = d;
      best = i;
    }
  });
  return best;
}
