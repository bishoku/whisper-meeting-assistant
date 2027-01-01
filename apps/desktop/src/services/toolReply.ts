import { appLanguage } from '../i18n';

// Tool syntax in message.content is never executable, even on local endpoints.
export function toolMarkup(text: string) {
  return /<\|?\/?tool[_-]?calls?\|?>|<\|?function_call\|?>|^\s*call:\w+\s*\{|^\s*(?:```(?:json)?\s*)?\{\s*"(?:tool_calls?|tool|function_call)"\s*:/i.test(
    text,
  );
}
export function toolFailure() {
  return appLanguage() === 'en'
    ? 'The model returned a tool request instead of an answer. Retry or select a different model.'
    : 'Model yanıt yerine araç isteği döndürdü. Tekrar dene veya farklı bir model seç.';
}
