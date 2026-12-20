# Ollama на Linux и расширение на Windows

Эта схема рассчитана на Linux с systemd и доступом по SSH. Модели работают на сервере. Chrome, MCP, репозиторий тестов и Playwright находятся на ПК. Открывать порты 11434 и 3210 в интернет не нужно.

## 1. На Linux-сервере

Проверьте драйвер NVIDIA командой `nvidia-smi`. Для установки используйте [официальную инструкцию](https://docs.ollama.com/linux). Если Ollama уже установлена, пропустите первую команду.

```bash
curl -fsSL https://ollama.com/install.sh | sh
sudo systemctl enable --now ollama
systemctl is-active ollama
curl -fsS http://127.0.0.1:11434/api/tags
```

Ожидается active и JSON со списком моделей. Для первой проверки загрузите одну модель.

```bash
ollama pull qwen3:8b
ollama run qwen3:8b "Ответь одним словом Привет"
ollama ps
```

В PROCESSOR видно, какая доля модели размещена на GPU. При необходимости загрузите вторую модель командой `ollama pull gemma3:12b`.

## 2. На Windows-ПК в PowerShell

Замените user и server на имя пользователя Linux и адрес сервера. Локальный порт 11434 должен быть свободен. Закройте локальную Ollama, если она запущена.

```powershell
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 127.0.0.1:11434:127.0.0.1:11434 user@server
```

При первом входе проверьте отпечаток SSH-ключа сервера. Оставьте это окно открытым. Отсутствие вывода после входа нормально. После перезагрузки ПК или разрыва связи повторите команду.

В другом PowerShell проверьте список моделей и Node.js.

```powershell
(Invoke-RestMethod http://127.0.0.1:11434/api/tags).models.name
node -v
```

Должны быть видны qwen3:8b и версия Node.js от 22.12. При необходимости установите [Node.js LTS](https://nodejs.org/). Если список моделей отличается от вывода ollama list на сервере, проверьте, что порт не занят другой Ollama.

## 3. На Windows-ПК установите MCP

Остановите запущенный вручную MCP. Скачайте [Setup](https://github.com/mikhailhimei/TestRail-AI-Generator-MCP/releases/latest/download/testrail-chat-setup.zip), распакуйте и запустите testrail-chat/Install Windows.cmd. Выберите 5. Установщик проверит Ollama и покажет имена моделей. При ошибке подключения проверьте SSH. Переустанавливать MCP после восстановления туннеля не требуется.

Для чтения файлов проекта и изменения кода дополнительно установите Codex CLI на ПК до запуска Setup и проверьте версию.

```powershell
npm.cmd install -g @openai/codex
codex.cmd --version
```

Используется локальный режим --oss. Для него нужна модель с поддержкой tools. Для прогона тестов в доверенном проекте нужны установленные зависимости Playwright и браузеры.

## 4. Настройте расширение

Скачайте [ZIP расширения](https://github.com/mikhailhimei/TestRail-AI-Generator/raw/refs/heads/codex/ollama-mcp/dist.zip). Распакуйте. В chrome://extensions включите режим разработчика, нажмите «Загрузить распакованное расширение» и выберите папку с manifest.json.

В «Настройки → Агенты» выберите «Ollama MCP», режим одной модели и qwen3:8b. Нажмите «Подключить» и подтвердите доступ в браузере.

Для проверки в «Спецификации» отправьте «Опиши форму входа с полями email и пароль». Во время генерации выполните ollama ps на сервере. Если подключено несколько моделей, можно назначить gemma3:12b для текста, а qwen3:8b для работы с кодом. Для теста автоматизации выберите путь к проекту на ПК и попросите прогнать существующий тег без изменения кода.
