# TestRail MCP с Qwen Code 0.30.8 для Windows x64

1. Установите Node.js 22.12 или новее. Распакуйте архив целиком.
2. Остановите предыдущий сервер TestRail MCP. Запустите qa-support-mcp-with-qwen.cmd и оставьте окно открытым.
3. В расширении Chrome выберите Qwen MCP и подтвердите подключение.
4. Для работы в чате откройте PowerShell в папке сборки и запустите `.\qa-support-mcp-with-qwen.cmd --chat`. Настройте провайдера через `/auth` и проверьте `/mcp list`. После входа запускайте задачи из панели или чата. В настройках Qwen MCP можно указать модель.

Для проверки версий используйте `.\qa-support-mcp-with-qwen.cmd --version`. Ключи и подписки в комплект не входят.

[Qwen Code](https://github.com/QwenLM/qwen-code) распространяется по лицензии Apache 2.0, см. qwen/LICENSE.
