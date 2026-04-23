# Smart Browser Agent

AI-агент для автономного управления браузером. Решает многошаговые задачи без предварительного программирования.

**Автор:** [Rasnzz](https://github.com/rasnzz)

## Возможности

- 🤖 Полная автономность - агент сам принимает решения
- 🌐 Работа с любыми сайтами без хардкода
- 🔄 Автоматическое восстановление после ошибок
- 🛡️ Запрос подтверждения перед рискованными действиями
- 💾 Сохранение сессий между запусками
- 🌐 Веб-интерфейс на http://localhost:3000
- 📸 Автоматические скриншоты при ошибках
- 🎯 Stall Detector - обнаружение зависаний
- 🌲 Accessibility Tree - фильтрация интерактивных элементов

## Установка

```bash
npm install
npx playwright install chromium
cp .env.example .env
# Добавьте API ключ в .env
npm run dev
```

## Использование

**Терминал:**
```
/run Найди информацию о погоде в Санкт-Петербурге
```

**Веб-интерфейс:** http://localhost:3000

**Команды:**
- `/run <задача>` - запустить задачу
- `/pause` / `/resume` / `/stop` - управление
- `/approve` / `/deny` - подтверждение действий
- `/status` / `/help` / `/exit`

## Архитектура

**Orchestrator** - цикл: Наблюдение → Решение → Действие → Проверка

**Context Engine** - ранжирование элементов по релевантности, сжатие контекста

**Sub-Agent Router** - специализированные роли (Navigator, Extractor, Action, Verifier)

**Recovery Manager** - 7 стратегий восстановления после ошибок

**Stall Detector** - обнаружение циклов и зависаний

**Modern Page Extractor** - умная фильтрация элементов, определение попапов

## Конфигурация

`config/default.json`:
```json
{
  "agent": { "maxSteps": 60, "maxRunMs": 600000 },
  "browser": { "headless": false, "useAccessibilityTree": true },
  "model": { "provider": "anthropic_compatible" }
}
```

`.env`:
```env
MODEL_API_KEY=your_api_key
MODEL_PROVIDER=anthropic_compatible
MODEL_NAME=glm-4.5-flash
MODEL_API_BASE_URL=https://api.z.ai/api/anthropic
```

## Логи

- `logs/agent-debug.txt` - отладочная информация
- `logs/agent-events.jsonl` - структурированные события
- `logs/screenshots/` - скриншоты при ошибках

Анализ: `npm run analyze -- --recent 20`

## Тестирование

```bash
npm run check  # проверка типов
npm test       # запуск тестов
npm run verify # проверка подключения к AI
```

## Технологии

TypeScript, Playwright, Zod, Vitest

## Лицензия

MIT
