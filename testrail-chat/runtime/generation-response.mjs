export const CASE_CLARIFICATION_INSTRUCTION = 'Если для генерации нужно уточнить ожидаемое поведение или выбрать между требованиями и реализацией, это вопрос пользователю, а не ошибка чтения материалов. Верни {"cases":[],"questions":["Полный вопрос пользователю"],"analysis":"Контекст вопроса"}. Не используй testrailSourceError для неоднозначных или неполных требований. При блокирующем вопросе не создавай кейсы и моки до ответа пользователя.';

// Compatibility with agents and older bridges that put a business question in an error field.
// Access failures and CLI/transport errors must keep their error semantics.
export function legacyClarificationResponse(message) {
  if (typeof message !== 'string') return null;
  const text = message.trim();
  if (!/^(?:(?:нужно|необходимо|требуется)\s+уточнить|уточните|нужно\s+подтверждение|(?:I\s+)?need\s+(?:to\s+clarify|clarification)|please\s+clarify)/iu.test(text) ||
      /(?:не удалось (?:прочитать|загрузить)|нет доступа|недоступ[а-яё]*|не найден[а-яё]*|ошибка (?:чтения|авторизации)|ENOENT|EACCES|CLI завершился|timed?\s*out|connection refused)/iu.test(text)) return null;
  return JSON.stringify({ cases: [], questions: [text] });
}

export function normalizeGenerationResponse(text, task = 'cases') {
  let data;
  try { data = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, '$1')); }
  catch { return task === 'cases' ? legacyClarificationResponse(text) || text : text; }
  if (data && typeof data.testrailSourceError === 'string' && Object.keys(data).length === 1) {
    const clarification = task === 'cases' && legacyClarificationResponse(data.testrailSourceError);
    if (clarification) return clarification;
    throw new Error(data.testrailSourceError);
  }
  return text;
}
