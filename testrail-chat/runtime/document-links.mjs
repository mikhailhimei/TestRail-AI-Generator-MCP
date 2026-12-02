const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CONTEXT = 200_000;

export function documentLinks(prompt) {
  // The attached PDF already contains its source page. Do not download it again.
  const request = prompt.split('ПРИЛОЖЕННЫЙ PDF:')[0];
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
    if (/\/(?:login|signin|sign-in|auth\/login)(?:[/?#]|$)/i.test(response.url)) {
      throw Error('Страница требует входа. Прикрепите её как PDF из браузера');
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
    let content = Buffer.concat(chunks).toString('utf8');
    if (/html/i.test(type)) {
      if (/<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(content)) {
        throw Error('Страница требует входа. Прикрепите её как PDF из браузера');
      }
      // Keep semantic HTML (tables, headings, lists) for the model, without executable page assets.
      content = content.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
      const readable = content.replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160);/g, ' ').trim();
      if (readable.length < 40) throw Error('На странице недостаточно текста. Возможно, она загружается через JavaScript; прикрепите открытую страницу как PDF');
    }
    if (!content.trim()) throw Error('Документ не содержит текста');
    return `ДОКУМЕНТАЦИЯ ПО ССЫЛКЕ: ${url}\nАдрес после переходов: ${response.url || url}\nФормат: ${type}\nНАЧАЛО ДАННЫХ ДОКУМЕНТА\n${content}\nКОНЕЦ ДАННЫХ ДОКУМЕНТА`;
  } finally {
    if (response.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}

export async function appendLinkedDocuments(prompt, allowed = false, signal, request = fetch) {
  if (!allowed) return prompt;
  const links = documentLinks(prompt);
  if (links.length > 5) throw Error('Можно прочитать не больше 5 ссылок за запрос. Оставьте ссылки на нужные документы');
  let result = prompt;
  const timeout = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
  for (const link of links) {
    timeout.throwIfAborted();
    let document;
    try { document = await readDocument(link, timeout, request); }
    catch (error) {
      signal?.throwIfAborted();
      throw Error(`Не удалось прочитать документацию ${link}: ${error.message}`);
    }
    result += `\n\n${document}`;
    if (result.length > MAX_CONTEXT) throw Error('Текст запроса с документацией превышает 200 000 символов. Выберите нужные разделы');
  }
  return result;
}
