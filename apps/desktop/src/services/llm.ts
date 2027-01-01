import { Channel, invoke } from '@tauri-apps/api/core';
import { appLanguage, errorMessage } from '../i18n';
type Event = {
  delta?: string;
  phase?: string;
  reset?: boolean;
  log?: string[];
  tool?: string;
  count?: number;
};
export type Stream = (text: string) => void;
const errors: Record<string, [string, string]> = {
  'llm.tools': [
    'Model araç testini geçemedi. Ayarlardan yeniden test et veya başka bir model seç.',
    'Tool test failed. Retest in Settings or choose another model.',
  ],
  'llm.invalid': [
    'Model geçerli bir yanıt üretmedi. Model yeteneklerini test et.',
    'Invalid model response. Test the model capabilities.',
  ],
  'llm.context': [
    'Bağlam sınırı aşıldı. Modelin desteklediği bağlam boyutunu ayarlardan kontrol et.',
    'Context limit reached. Check the model context size in settings.',
  ],
  'llm.snapshot': [
    'Kayıtlı analiz veya not yok.',
    'No saved analysis or notes.',
  ],
  'llm.truncated': [
    'Yanıt yarım kaldı. Çıktı sınırını yükselt.',
    'Response truncated. Increase the output limit.',
  ],
  'llm.rejected': [
    'Model isteği reddetti. Ayarları kontrol et.',
    'Request rejected. Check model settings.',
  ],
  'llm.filtered': [
    'Sağlayıcı yanıtı filtreledi.',
    'Response filtered by the provider.',
  ],
  'llm.temporary': [
    'Sağlayıcı geçici olarak kullanılamıyor.',
    'Provider temporarily unavailable.',
  ],
  'llm.connection': [
    'Sağlayıcıya bağlanılamadı veya yanıt kesildi.',
    'Connection failed or response interrupted.',
  ],
};
export function llmError(e: unknown) {
  return errors[String(e)]?.[appLanguage() === 'en' ? 1 : 0] ?? errorMessage(e);
}
export async function llm<T>(
  input: Record<string, unknown>,
  signal?: AbortSignal,
  stream?: Stream,
  progress?: (event: Event) => void,
) {
  signal?.throwIfAborted();
  const requestId = crypto.randomUUID();
  const events = new Channel<Event>();
  let content = '',
    closed = false;
  events.onmessage = (e) => {
    if (closed || signal?.aborted) return;
    if (e.reset || e.delta) {
      content = e.reset ? '' : content + e.delta;
      stream?.(content);
    }
    if (e.log || e.tool || e.phase) progress?.(e);
  };
  const cancel = () => {
    void invoke('llm_cancel', { requestId }).catch(() => {});
  };
  signal?.addEventListener('abort', cancel);
  try {
    const reply = await invoke<T>('llm_run', { requestId, input, events });
    signal?.throwIfAborted();
    return reply;
  } catch (e) {
    throw Error(llmError(e));
  } finally {
    closed = true;
    signal?.removeEventListener('abort', cancel);
    stream?.('');
  }
}
