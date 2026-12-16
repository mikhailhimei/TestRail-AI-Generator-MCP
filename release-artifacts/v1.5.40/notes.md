# v1.5.40 — Microsoft MarkItDown

- Локальный сервер преобразует DOCX, XLSX/XLS, PPTX, HTML, CSV, TXT и MD в Markdown для AI. Заголовки, списки и таблицы сохраняются в пределах возможностей конвертера.
- В обновлённом расширении документы доступны через «Прикрепить → Загрузить». PDF продолжают читаться в браузере.
- До 3 документов по 10 МБ; общий текст с требованиями ограничен 200 000 символов. Преобразование ограничено минутой, отмена загрузки останавливает Python.
- Конвертер получает байты выбранного файла, сторонние плагины отключены. Доступ к маршруту преобразования требует существующий ключ подключения.

Для новых форматов установите Python 3.10+ на машине сервера и выполните:

```text
python -m pip install "markitdown[docx,xlsx,xls,pptx]==0.1.10"
```

На macOS/Linux используйте `python3`. Если пакет установлен в другом окружении, задайте `TESTRAIL_MARKITDOWN_PYTHON` с полным путём к Python перед запуском сервера. OCR и описание изображений не подключены.

Скачайте `testrail-chat-setup.zip` и запустите установщик своей ОС либо используйте обновлённый `TestRail-MCP-with-Codex.cmd` для Windows x64. Обновите расширение из `testrail-chrome-extension.zip`. Перед заменой остановите прежний сервер, после установки переподключите MCP.

Готовый `TestRail-MCP-with-Codex.zip` содержит CMD, инструкцию и ZIP расширения. Встроенный Codex CLI и его лицензии сохранены. Отдельный архив Codex runtime не изменён и доступен в релизе v1.5.39.

Verification: 99 MCP tests passed on Windows; packaged installer real MarkItDown HTTP conversion and runtime version, standalone CMD syntax, extension build, ZIP CRC and SHA-256 checks passed.
