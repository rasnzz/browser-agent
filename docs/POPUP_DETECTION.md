# Продвинутая система обнаружения и закрытия попапов

## Обзор

Реализована комбинированная 3-уровневая система обнаружения и закрытия попапов для работы со сложными SPA-сайтами (Яндекс.Еда, Ozon, Wildberries и т.д.).

## Архитектура

### 1. PopupDetector (`src/browser/popup-detector.ts`)

**Назначение**: Обнаружение всех видимых попапов на странице с использованием множественных эвристик.

**Методы обнаружения**:
- HTML-теги и ARIA-роли (`dialog`, `[role="dialog"]`, `[aria-modal="true"]`)
- Классы (modal, popup, dialog, overlay, drawer, sheet, lightbox, etc.)
- Data-атрибуты (`data-modal`, `data-popup`, `data-testid`, etc.)
- CSS-анализ (z-index, position, размер, центрирование)
- Backdrop detection (затемнение фона)
- Box-shadow и backdrop-filter

**Критерии определения попапа**:
1. `fixed`/`absolute` позиционирование с z-index > 40
2. Элемент занимает > 25% экрана
3. Центрированный элемент (в пределах 30% от центра viewport)
4. Наличие backdrop с высоким z-index
5. Специфичные классы и атрибуты

### 2. PopupCloser (`src/browser/popup-closer.ts`)

**Назначение**: Закрытие попапов с использованием каскадной стратегии.

**Стратегии закрытия** (в порядке приоритета):

#### Стратегия 1: DOM Selector
Поиск кнопки закрытия по стандартным селекторам:
- `[aria-label*="close"]`, `[aria-label*="закрыть"]`
- `[title*="close"]`
- `[class*="close"]`, `[class*="dismiss"]`
- `[data-testid*="close"]`

#### Стратегия 2: JS Injection
Внедрение JavaScript для поиска кнопки по ключевым словам:
- Текст: ✕, ×, ✖, close, закрыть, dismiss, skip, later
- Проверка aria-label, title, className
- Клик через `element.click()`

#### Стратегия 3: Backdrop Click
Клик по затемненному фону (backdrop):
- Поиск элементов с классами backdrop, overlay, mask
- Force click для обхода pointer-events

#### Стратегия 4: Escape Key
Нажатие клавиши Escape

#### Стратегия 5: Vision API (заглушка)
Визуальный поиск кнопки закрытия через скриншот + AI Vision
- Требует интеграции с Claude Vision или GPT-4V
- Возвращает координаты кнопки для клика

### 3. ElementVisibilityChecker (`src/browser/element-visibility.ts`)

**Назначение**: Проверка реальной кликабельности элементов с использованием `elementFromPoint`.

**Проверки**:
1. CSS visibility (display, visibility, opacity)
2. Bounding box (размер, позиция)
3. Viewport (находится ли в видимой области)
4. **elementFromPoint** - ключевая проверка:
   - Проверяет 5 точек элемента (центр + 4 угла)
   - Определяет перекрывающие элементы
   - Возвращает селектор перекрывающего элемента
5. z-index анализ
6. pointer-events
7. disabled атрибут

**Методы**:
- `checkElement()` - полная проверка одного элемента
- `filterClickableElements()` - фильтрация массива селекторов
- `isElementCoveredByPopup()` - проверка перекрытия попапом
- `waitForClickable()` - ожидание кликабельности
- `getCoveringElements()` - список перекрывающих элементов

## Интеграция в BrowserRuntime

### Автоматическое закрытие рекламных попапов

В методе `getSnapshot()` добавлена автоматическая обработка:

```typescript
// Обнаруживаем все попапы
const popups = await this.popupDetector.detectPopups(page);

// Закрываем рекламные попапы
const closedCount = await this.popupCloser.closeAdvertisingPopups(page, popups);
```

**Рекламные попапы** определяются по ключевым словам:
- cookie, gdpr, privacy, consent
- подписка, subscribe, newsletter
- скидка, discount, промокод
- уведомления, notification, push
- геолокация, location

### Улучшенная проверка видимости элементов

В `page.evaluate()` добавлена проверка перекрытия попапами:

```typescript
// Проверяем, не перекрыт ли элемент попапом
let current: Element | null = topElement;
while (current && current !== document.body) {
  const currentClass = (current.className || '').toString().toLowerCase();
  const currentZIndex = parseInt(style.zIndex) || 0;
  
  // Признаки попапа
  if (currentClass.includes('modal') || currentClass.includes('popup') || 
      currentZIndex > 50) {
    return false; // Элемент перекрыт попапом
  }
  
  current = current.parentElement;
}
```

## Конфигурация

В `config/default.json` добавлена секция `popupDetection`:

```json
{
  "browser": {
    "popupDetection": {
      "enabled": true,
      "autoCloseAdvertising": true,
      "detectionDelayMs": 400,
      "closeTimeoutMs": 2000,
      "maxCloseAttempts": 3
    }
  }
}
```

**Параметры**:
- `enabled` - включить/выключить систему обнаружения
- `autoCloseAdvertising` - автоматически закрывать рекламные попапы
- `detectionDelayMs` - задержка перед обнаружением (для загрузки DOM)
- `closeTimeoutMs` - таймаут на попытку закрытия
- `maxCloseAttempts` - максимум попыток закрытия

## Использование

### Автоматический режим

Система работает автоматически при каждом `getSnapshot()`:
1. Обнаруживает все попапы
2. Определяет рекламные попапы
3. Закрывает их каскадной стратегией
4. Логирует результаты

### Ручной режим

```typescript
// Обнаружение попапов
const popups = await popupDetector.detectPopups(page);

// Проверка на рекламный попап
const isAd = await popupDetector.isAdvertisingPopup(page, popup.selector);

// Закрытие конкретного попапа
const result = await popupCloser.closePopup(page, popup);

// Проверка кликабельности элемента
const info = await visibilityChecker.checkElement(page, selector);
if (info.isClickable) {
  // Элемент доступен для клика
}

// Ожидание кликабельности
const isClickable = await visibilityChecker.waitForClickable(page, selector, {
  timeout: 5000,
  checkInterval: 200
});
```

## Логирование

Система выводит подробные логи:

```
[BrowserRuntime] Обнаружено попапов: 2
[PopupCloser] Попап закрыт через DOM селектор: [aria-label="close"]
[BrowserRuntime] Автоматически закрыто рекламных попапов: 1
[ContextEngine] Обнаружен попап! Фильтруем только region=main. Всего элементов: 450, после фильтрации: 12
```

## Преимущества

1. **Надежность**: Множественные эвристики обнаружения
2. **Адаптивность**: Работает с любыми UI-фреймворками (React, Vue, Angular)
3. **Каскадность**: 5 стратегий закрытия с fallback
4. **Точность**: elementFromPoint для проверки реальной кликабельности
5. **Производительность**: Минимальные задержки, параллельная обработка
6. **Расширяемость**: Легко добавить новые стратегии

## Известные ограничения

1. **Vision API**: Требует интеграции с Claude Vision или GPT-4V
2. **Shadow DOM**: Ограниченная поддержка элементов в Shadow DOM
3. **Canvas/WebGL**: Не обнаруживает попапы, отрисованные через Canvas
4. **Динамические классы**: Обфусцированные классы могут не распознаваться

## Будущие улучшения

1. Интеграция Vision API для визуального поиска кнопок
2. Машинное обучение для распознавания паттернов попапов
3. Кэширование селекторов для конкретных сайтов
4. Поддержка Shadow DOM
5. Метрики успешности закрытия попапов
