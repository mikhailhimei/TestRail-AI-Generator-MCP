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

## 2. Подготовьте ПК с Windows

Откройте PowerShell и проверьте `node -v` и `ssh -V`. Нужны [Node.js LTS](https://nodejs.org/) от 22.12 и компонент Windows «Клиент OpenSSH». Для работы с файлами проекта и правок в коде установите Codex CLI командой `npm.cmd install -g @openai/codex`. Для запуска тестов нужны Playwright и браузеры проекта.

Для Linux-сервера разрешите SSH и перенаправление TCP на 127.0.0.1:11434. Сверить отпечаток SSH-ключа сервера можно с выводом `sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` на сервере для ED25519. Закройте ручной туннель и локальную Ollama на ПК, чтобы освободить порт 11434.

## 3. Запустите Setup на Windows

1. Остановите вручную запущенный MCP. Распакуйте [Setup](https://github.com/mikhailhimei/TestRail-AI-Generator-MCP/releases/latest/download/qa-support-mcp-setup.zip) и запустите testrail-chat/Install Windows.cmd от обычного пользователя.
2. Выберите 5 → 2. Укажите IP или DNS-имя сервера, имя пользователя Linux и порт SSH. Enter оставит 22.
3. Выберите 1 для стандартного ключа OpenSSH или запущенного ssh-agent. Установщик не читает .ssh/config. Выберите 2, если обычно входите по паролю и хотите создать отдельный ключ без пароля. При первом входе сверьте отпечаток и подтвердите его. Если SSH запросит пароль, введите его в консоли. Setup пароль не сохраняет.
4. При выборе 2 публичная часть добавляется в ~/.ssh/authorized_keys с пометкой TestRail-Ollama, без интерактивной оболочки и с permitopen для 127.0.0.1:11434. Приватный ключ хранится в %LOCALAPPDATA%\TestRail-AI-Generator\ollama-ssh. Не передавайте этот файл. Для отдельной учётной записи на Linux рекомендуется AllowTcpForwarding local в sshd с ограничением Match User.
5. Дождитесь списка моделей. Окно Setup можно закрыть. При входе в Windows туннель запускается автоматически через TestRail Ollama SSH.vbs в shell:startup. После разрыва worker повторяет попытку через 10 секунд. Проверка в PowerShell — `(Invoke-RestMethod http://127.0.0.1:11434/api/tags).models.name`.
6. Для смены сервера повторите 5 → 2. Для отключения автотуннеля выберите 5 → 1. Ключи при этом сохраняются. Для отзыва доступа удалите соответствующую строку TestRail-Ollama из ~/.ssh/authorized_keys на сервере.

## 4. Настройте расширение

Скачайте [ZIP расширения](https://github.com/mikhailhimei/TestRail-AI-Generator/raw/refs/heads/codex/ollama-mcp/dist.zip). Распакуйте. В chrome://extensions включите режим разработчика, нажмите «Загрузить распакованное расширение» и выберите папку с manifest.json.

В «Настройки → Агенты» выберите «Ollama MCP», режим одной модели и qwen3:8b. Нажмите «Подключить» и подтвердите доступ в браузере.

Для проверки в «Спецификации» отправьте «Опиши форму входа с полями email и пароль». Во время генерации выполните ollama ps на сервере. Если подключено несколько моделей, можно назначить gemma3:12b для текста, а qwen3:8b для работы с кодом. Для теста автоматизации выберите путь к проекту на ПК и попросите прогнать существующий тег без изменения кода.
