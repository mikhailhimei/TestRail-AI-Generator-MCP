## MCP 1.5.48 — автоподключение к Ollama на Linux

В Windows распакуйте testrail-chat-setup.zip и запустите Install Windows.cmd. Выберите 5 → 2, введите адрес сервера, логин и порт SSH. Setup проверит подключение к Ollama, настроит автозапуск при входе в Windows и повторное подключение после обрывов. Для отключения выберите 5 → 1.

Нужны клиент OpenSSH и [расширение с Ollama MCP](https://github.com/mikhailhimei/TestRail-AI-Generator/raw/refs/heads/codex/ollama-mcp/dist.zip). Подробности в OLLAMA.md внутри Setup. Варианты входа — существующий ключ или отдельный ключ с установкой публичной части на Linux. Пароль Setup не сохраняет.
