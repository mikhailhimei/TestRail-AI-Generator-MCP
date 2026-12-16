import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const extensions = new Set(['.docx', '.xlsx', '.xls', '.pptx', '.html', '.htm', '.csv', '.txt', '.md']);
const installHint = 'Установите Python и выполните: python -m pip install "markitdown[docx,xlsx,xls,pptx]". Для другого Python задайте TESTRAIL_MARKITDOWN_PYTHON.';

function pythonCommand() {
  if (process.env.TESTRAIL_MARKITDOWN_PYTHON) return process.env.TESTRAIL_MARKITDOWN_PYTHON;
  const local = fileURLToPath(new URL(process.platform === 'win32' ? '../.venv-markitdown/Scripts/python.exe' : '../.venv-markitdown/bin/python', import.meta.url));
  return existsSync(local) ? local : process.platform === 'win32' ? 'python' : 'python3';
}

// Only uploaded bytes reach the converter: never accept filesystem paths or URLs.
const converter = `import sys, io, json
try:
    from markitdown import MarkItDown
except ImportError:
    sys.stderr.write("MARKITDOWN_MISSING")
    sys.exit(2)
try:
    result = MarkItDown(enable_plugins=False).convert_stream(io.BytesIO(sys.stdin.buffer.read()), file_extension=sys.argv[1])
    text = result.text_content.strip()
    if not text:
        raise ValueError("Документ не содержит доступного текста")
    if len(text) > 200000:
        raise ValueError("В документе больше 200 000 символов")
    print(json.dumps({"text": text}, ensure_ascii=True))
except Exception as error:
    sys.stderr.write(str(error)[:2000])
    sys.exit(1)
`;

export function convertDocument(data, signal, { command = pythonCommand(),
  prefix = [], timeoutMs = 60000 } = {}) {
  signal?.throwIfAborted();
  const extension = typeof data?.name === 'string' ? /\.[a-z]+$/i.exec(data.name)?.[0].toLowerCase() : undefined;
  if (!extension || !extensions.has(extension) || data.name.length > 255) throw Error('Неподдерживаемый формат документа');
  if (typeof data.base64 !== 'string' || !data.base64.length || data.base64.length > Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4 ||
      data.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data.base64)) throw Error('Некорректное содержимое документа или размер больше 10 МБ');
  const bytes = Buffer.from(data.base64, 'base64');
  if (bytes.length > MAX_DOCUMENT_BYTES) throw Error('Документ больше 10 МБ');
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...prefix, '-c', converter, extension], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let stdout = '', stderr = '', size = 0, failure;
    const stop = error => { failure ||= error; child.kill(); };
    const abort = () => stop(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stop(Error('MarkItDown: время преобразования истекло')), timeoutMs);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) stop(Error('Слишком большой результат MarkItDown'));
      else stdout += chunk.toString();
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(0, 8000); });
    child.stdin.on('error', () => {});
    child.once('error', error => { failure ||= Error(`Не удалось запустить MarkItDown (${error.code}). ${installHint}`); });
    child.once('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (failure) return reject(failure);
      if (code !== 0) return reject(Error(stderr.includes('MARKITDOWN_MISSING') ? installHint : `MarkItDown: ${stderr.trim().slice(0, 2000) || 'не удалось прочитать документ'}`));
      try {
        const result = JSON.parse(stdout);
        if (typeof result.text !== 'string' || !result.text.trim() || result.text.length > 200000) throw Error('Некорректный результат MarkItDown');
        resolve({ text: result.text, converter: 'markitdown' });
      } catch (error) { reject(error); }
    });
    child.stdin.end(bytes);
  });
}
