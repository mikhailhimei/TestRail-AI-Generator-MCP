# TestRail MCP с GitHub Copilot CLI для Windows x64

1. Установите Node.js 22.12 или новее. Распакуйте весь ZIP в отдельную папку.
2. Остановите предыдущий сервер TestRail MCP. Запустите qa-support-mcp-with-copilot.cmd и оставьте окно открытым.
3. В расширении Chrome выберите Copilot MCP, подключитесь и войдите через GitHub. Для входа вручную запустите `.\copilot.exe login` в PowerShell из этой папки.

Для работы нужен интернет и аккаунт с доступом к Copilot. Для проверки версии используйте `.\qa-support-mcp-with-copilot.cmd --copilot-version`.

[GitHub Copilot CLI 1.0.129](https://github.com/github/copilot-cli/releases/tag/v1.0.129) поставляется без изменений. Файл LICENSE.md относится только к GitHub Copilot CLI. TestRail MCP распространяется отдельно от лицензии GitHub Copilot CLI.
