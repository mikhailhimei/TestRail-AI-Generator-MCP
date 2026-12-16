const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CONTEXT = 200_000;

export function documentLinks(prompt) {
  // Review requests carry history, previous AI output and cases as context.
  // Only the latest user request selects pages to load, not links in that context.
  const currentStart = 'АКТУАЛЬНЫЙ ЗАПРОС ПОЛЬЗОВАТЕЛЯ:\n';
  if (prompt.startsWith(currentStart)) {
    prompt = prompt.slice(currentStart.length).split(/\r?\n(?:КОНЕЦ АКТУАЛЬНОГО ЗАПРОСА ПОЛЬЗОВАТЕЛЯ|ИСТОРИЯ ЗАДАЧИ|ПРЕДЫДУЩИЙ ОТВЕТ ИИ|Доработай тест-кейсы ниже|Текущие тест-кейсы:)/)[0];
  }
  // Attachments already contain their sources. Do not fetch links from their contents.
  const request = prompt.split(/ПРИЛОЖЕННЫЙ (?:PDF|ДОКУМЕНТ):/)[0];
  return [...new Set((request.match(/https?:\/\/[^\s<>"'`]+/gi) || [])
    .map(value => value.replace(/[.,;:!?\])}]+$/g, '')))];
}

async function readDocument(url, signal, request) {
  const parsed = new URL(url);
  if (parsed.username || parsed.password) throw Error('Ссылки с логином или паролем в адресе не поддерживаются');
  const response = await request(parsed.href, {
    signal, headers: { Accept: 'text/html, text/plain, text/markdown, application/json' }
  });
  try {
    if (!response.ok) throw Error(`HTTP ${response.status}. Проверьте доступ к документу; закрытую страницу прикрепите как PDF из браузера`);
    if (/\/(?:login(?:\.action)?|signin|sign-in|auth\/login)(?:[/?#]|$)|[?&]permissionViolation=true/i.test(response.url)) {
      throw Error('Страница требует входа или доступ к документу запрещён. Проверьте авторизацию и права в Confluence');
    }
    const type = (response.headers.get('content-type') || '').split(';')[0].trim();
    if (!/^(?:text\/(?:html|plain|markdown|x-markdown)|application\/(?:json|xhtml\+xml))$/i.test(type)) {
      throw Error(`Формат ${type || 'не указан'} не поддерживается. Загрузите PDF через поле вложений или вставьте текст документа`);
    }
    if (Number(response.headers.get('content-length')) > MAX_BYTES) throw Error('Документ превышает 2 МБ');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw Error('Документ превышает 2 МБ');
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    let content = new TextDecoder().decode(bytes);
    if (/html/i.test(type)) {
      if (/<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(content)) {
        throw Error('Страница требует входа. Войдите в Confluence вручную и повторите запрос; окна автоматически не открываются');
      }
      // Keep semantic HTML (tables, headings, lists) for the model, without executable page assets.
      content = content.replace(/<!--[\s\S]*?-->/g, '').replace(/<(head|script|style|noscript|svg|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<(?:input|meta|link)\b[^>]*>/gi, '')
        .replace(/<([a-z][\w:-]*)\b[^>]*>/gi, '<$1>');
      const readable = content.replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160);/g, ' ').trim();
      if (readable.length < 40) throw Error('На странице недостаточно текста. Возможно, она загружается через JavaScript; прикрепите открытую страницу как PDF');
    }
    if (!content.trim()) throw Error('Документ не содержит текста');
    return `ДОКУМЕНТАЦИЯ ПО ССЫЛКЕ: ${url}\nАдрес после переходов: ${response.url || url}\nФормат: ${type}\nНАЧАЛО ДАННЫХ ДОКУМЕНТА\n${content}\nКОНЕЦ ДАННЫХ ДОКУМЕНТА`;
  } finally {
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}

export async function loadLinkedDocuments(prompt, allowed = false, signal, request = fetch) {
  if (!allowed) return [];
  const links = documentLinks(prompt);
  if (links.length > 5) throw Error('Можно прочитать не больше 5 ссылок за запрос. Оставьте ссылки на нужные документы');
  let result = prompt;
  const documents = [];
  const timeout = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
  for (const link of links) {
    timeout.throwIfAborted();
    let document;
    try { document = await readDocument(link, timeout, request); }
    catch (error) {
      signal?.throwIfAborted();
      throw Error(`Не удалось загрузить страницу ${link}: ${error.message}. Если ссылка указана только как адрес проверяемой страницы, а требования уже есть в тексте, в «Дополнительных параметрах» → «Источники для генерации» выберите «Только текст и вложения» или «Текст и вложения + поиск в папках».`);
    }
    result += `\n\n${document}`;
    if (result.length > MAX_CONTEXT) throw Error('Текст запроса с документацией превышает 200 000 символов. Выберите нужные разделы');
    documents.push({ url: link, content: document });
  }
  return documents;
}

export function validBrowserDocuments(documents, prompt, allowed) {
  if (documents === undefined) return true; // Compatibility with earlier extensions.
  if (!Array.isArray(documents) || documents.length > 5 || (!allowed && documents.length)) return false;
  const links = allowed ? documentLinks(prompt) : [];
  if (documents.length !== links.length || new Set(documents.map(item => item?.url)).size !== documents.length) return false;
  return documents.every(item => item && typeof item.url === 'string' && links.includes(item.url) &&
    typeof item.content === 'string' && item.content.trim() && item.content.length <= MAX_CONTEXT &&
    Object.keys(item).every(key => ['url', 'content'].includes(key)));
}

export async function appendLinkedDocuments(prompt, allowed = false, signal, request = fetch, browserDocuments) {
  if (!validBrowserDocuments(browserDocuments, prompt, allowed)) throw Error('Некорректные документы из браузера');
  if (!allowed) return prompt;
  const documents = browserDocuments ?? await loadLinkedDocuments(prompt, allowed, signal, request);
  const result = [prompt, ...documents.map(document => document.content)].join('\n\n');
  if (result.length > MAX_CONTEXT) throw Error('Текст запроса с документацией превышает 200 000 символов. Выберите нужные разделы');
  return result;
}
