import { Page } from "playwright";
import { PopupInfo } from "./popup-detector.js";

/**
 * Результат попытки закрытия попапа
 */
export interface CloseResult {
  success: boolean;
  method: "dom_selector" | "dom_injection" | "vision" | "escape_key" | "backdrop_click" | "none";
  message: string;
}

/**
 * Комбинированная стратегия закрытия попапов
 * Использует 3-уровневый подход: DOM -> JS Injection -> Vision
 */
export class PopupCloser {
  /**
   * Пытается закрыть попап используя все доступные стратегии
   */
  public async closePopup(page: Page, popup: PopupInfo): Promise<CloseResult> {
    // Стратегия 1: DOM Snapshot - поиск кнопки закрытия по селекторам
    const domResult = await this.tryCloseDomSelector(page, popup);
    if (domResult.success) {
      return domResult;
    }

    // Стратегия 2: JS Injection - поиск кнопки через querySelector с масками
    const injectionResult = await this.tryCloseJsInjection(page, popup);
    if (injectionResult.success) {
      return injectionResult;
    }

    // Стратегия 3: Клик по backdrop (затемненному фону)
    const backdropResult = await this.tryCloseBackdrop(page, popup);
    if (backdropResult.success) {
      return backdropResult;
    }

    // Стратегия 4: Нажатие Escape
    const escapeResult = await this.tryCloseEscape(page);
    if (escapeResult.success) {
      return escapeResult;
    }

    // Стратегия 5: Vision (скриншот + поиск крестика визуально)
    // Примечание: требует интеграции с Vision API (Claude Vision или аналог)
    // Здесь оставляем заглушку для будущей реализации
    const visionResult = await this.tryCloseVision(page, popup);
    if (visionResult.success) {
      return visionResult;
    }

    return {
      success: false,
      method: "none",
      message: "Не удалось закрыть попап ни одним из методов"
    };
  }

  /**
   * Стратегия 1: Поиск кнопки закрытия по стандартным селекторам
   */
  private async tryCloseDomSelector(page: Page, popup: PopupInfo): Promise<CloseResult> {
    try {
      // Ключевые слова для кнопок закрытия
      const closeKeywords = [
        '✕', '×', '✖', '⨯', 'close', 'закрыть', 'dismiss', 'отклонить',
        'no thanks', 'нет спасибо', 'later', 'позже', 'skip', 'пропустить',
        'decline', 'reject', 'отказаться', 'cancel', 'отмена'
      ];

      // Селекторы для кнопок закрытия
      const closeSelectors = [
        // По aria-label
        ...closeKeywords.map(kw => `[aria-label*="${kw}" i]`),
        // По title
        ...closeKeywords.map(kw => `[title*="${kw}" i]`),
        // По классам
        '[class*="close" i]',
        '[class*="Close" i]',
        '[class*="dismiss" i]',
        '[class*="Dismiss" i]',
        // По data-атрибутам
        '[data-testid*="close" i]',
        '[data-qa*="close" i]',
        '[data-test*="close" i]',
        // Стандартные кнопки
        'button[aria-label*="close" i]',
        'button[title*="close" i]',
        'button[class*="close" i]'
      ];

      // Пытаемся найти кнопку внутри попапа
      for (const selector of closeSelectors) {
        try {
          const fullSelector = `${popup.selector} ${selector}`;
          const button = page.locator(fullSelector).first();
          const count = await button.count();

          if (count > 0) {
            // Проверяем видимость
            const isVisible = await button.isVisible().catch(() => false);
            if (!isVisible) continue;

            // Кликаем
            await button.click({ timeout: 2000 });
            
            // Ждем закрытия
            await page.waitForTimeout(500);

            // Проверяем что попап закрылся
            const stillVisible = await page.locator(popup.selector).isVisible().catch(() => false);
            if (!stillVisible) {
              return {
                success: true,
                method: "dom_selector",
                message: `Попап закрыт через селектор: ${selector}`
              };
            }
          }
        } catch {
          // Продолжаем пробовать другие селекторы
        }
      }

      return {
        success: false,
        method: "dom_selector",
        message: "Кнопка закрытия не найдена через DOM селекторы"
      };
    } catch (error) {
      return {
        success: false,
        method: "dom_selector",
        message: `Ошибка DOM селектора: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  /**
   * Стратегия 2: JS Injection - поиск кнопки через querySelector с масками
   */
  private async tryCloseJsInjection(page: Page, popup: PopupInfo): Promise<CloseResult> {
    try {
      const closed = await page.evaluate((popupSelector) => {
        const popupElement = document.querySelector(popupSelector);
        if (!popupElement) return false;

        // Ключевые слова для кнопок закрытия
        const closeKeywords = [
          '✕', '×', '✖', '⨯', 'close', 'закрыть', 'dismiss', 'отклонить',
          'no thanks', 'нет спасибо', 'later', 'позже', 'skip', 'пропустить',
          'decline', 'reject', 'отказаться', 'cancel', 'отмена'
        ];

        // Ищем все кнопки и кликабельные элементы внутри попапа
        const candidates = popupElement.querySelectorAll(
          'button, [role="button"], a, [class*="close"], [class*="Close"], ' +
          '[class*="dismiss"], [class*="Dismiss"], [aria-label], [title]'
        );

        for (const candidate of candidates) {
          const text = (candidate.textContent || '').toLowerCase().trim();
          const ariaLabel = (candidate.getAttribute('aria-label') || '').toLowerCase();
          const title = (candidate.getAttribute('title') || '').toLowerCase();
          const className = (candidate.className || '').toString().toLowerCase();

          // Проверяем совпадение с ключевыми словами
          const combinedText = `${text} ${ariaLabel} ${title} ${className}`;
          
          for (const keyword of closeKeywords) {
            if (combinedText.includes(keyword)) {
              // Проверяем видимость
              const style = window.getComputedStyle(candidate);
              if (style.display === 'none' || style.visibility === 'hidden') {
                continue;
              }

              const rect = candidate.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) {
                continue;
              }

              // Кликаем!
              (candidate as HTMLElement).click();
              return true;
            }
          }
        }

        return false;
      }, popup.selector);

      if (closed) {
        // Ждем закрытия
        await page.waitForTimeout(500);

        // Проверяем что попап закрылся
        const stillVisible = await page.locator(popup.selector).isVisible().catch(() => false);
        if (!stillVisible) {
          return {
            success: true,
            method: "dom_injection",
            message: "Попап закрыт через JS injection"
          };
        }
      }

      return {
        success: false,
        method: "dom_injection",
        message: "Кнопка закрытия не найдена через JS injection"
      };
    } catch (error) {
      return {
        success: false,
        method: "dom_injection",
        message: `Ошибка JS injection: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  /**
   * Стратегия 3: Клик по backdrop (затемненному фону)
   */
  private async tryCloseBackdrop(page: Page, popup: PopupInfo): Promise<CloseResult> {
    try {
      // Ищем backdrop элемент
      const backdropSelectors = [
        '[class*="backdrop" i]',
        '[class*="Backdrop" i]',
        '[class*="overlay" i]:not([class*="modal" i]):not([class*="dialog" i])',
        '[class*="Overlay" i]:not([class*="Modal" i]):not([class*="Dialog" i])',
        '[class*="mask" i]',
        '[class*="Mask" i]'
      ];

      for (const selector of backdropSelectors) {
        try {
          const backdrop = page.locator(selector).first();
          const count = await backdrop.count();

          if (count > 0) {
            const isVisible = await backdrop.isVisible().catch(() => false);
            if (!isVisible) continue;

            // Кликаем по backdrop
            await backdrop.click({ timeout: 2000, force: true });
            
            // Ждем закрытия
            await page.waitForTimeout(500);

            // Проверяем что попап закрылся
            const stillVisible = await page.locator(popup.selector).isVisible().catch(() => false);
            if (!stillVisible) {
              return {
                success: true,
                method: "backdrop_click",
                message: "Попап закрыт кликом по backdrop"
              };
            }
          }
        } catch {
          // Продолжаем пробовать другие селекторы
        }
      }

      return {
        success: false,
        method: "backdrop_click",
        message: "Backdrop не найден или клик не закрыл попап"
      };
    } catch (error) {
      return {
        success: false,
        method: "backdrop_click",
        message: `Ошибка backdrop click: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  /**
   * Стратегия 4: Нажатие клавиши Escape
   */
  private async tryCloseEscape(page: Page): Promise<CloseResult> {
    try {
      // Пробуем несколько раз - некоторые попапы требуют множественных нажатий
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
      }

      return {
        success: true,
        method: "escape_key",
        message: "Попап закрыт нажатием Escape"
      };
    } catch (error) {
      return {
        success: false,
        method: "escape_key",
        message: `Ошибка Escape: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  /**
   * Стратегия 5: Vision - визуальный поиск кнопки закрытия
   * Требует интеграции с Vision API (Claude Vision, GPT-4V и т.д.)
   */
  private async tryCloseVision(page: Page, popup: PopupInfo): Promise<CloseResult> {
    try {
      // Делаем скриншот попапа
      const screenshot = await page.screenshot({
        clip: popup.boundingBox,
        type: 'png'
      });

      // TODO: Интеграция с Vision API
      // 1. Отправить скриншот в Vision API с промптом:
      //    "Find the close button (X, cross, or 'Close' text) in this popup and return its coordinates"
      // 2. Получить координаты кнопки
      // 3. Кликнуть по координатам

      // Пока возвращаем неудачу (заглушка для будущей реализации)
      return {
        success: false,
        method: "vision",
        message: "Vision API не интегрирован (требуется реализация)"
      };
    } catch (error) {
      return {
        success: false,
        method: "vision",
        message: `Ошибка Vision: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  /**
   * Автоматически закрывает все рекламные попапы на странице
   */
  public async closeAdvertisingPopups(page: Page, popups: PopupInfo[]): Promise<number> {
    let closedCount = 0;

    for (const popup of popups) {
      // Проверяем является ли попап рекламным
      const isAd = await this.isAdvertisingPopup(page, popup.selector);
      
      if (isAd) {
        const result = await this.closePopup(page, popup);
        if (result.success) {
          closedCount++;
        }
      }
    }

    return closedCount;
  }

  /**
   * НОВОЕ: Закрывает только рекламные попапы, оставляя целевые открытыми
   */
  public async closeNonTaskPopups(page: Page, popups: PopupInfo[], task: string): Promise<{
    closed: number;
    kept: number;
    taskRelated: string[];
  }> {
    let closedCount = 0;
    let keptCount = 0;
    const taskRelatedSelectors: string[] = [];

    for (const popup of popups) {
      // Проверяем является ли попап рекламным
      const isAd = await this.isAdvertisingPopup(page, popup.selector);
      
      if (isAd) {
        // Рекламный попап - закрываем
        const result = await this.closePopup(page, popup);
        if (result.success) {
          closedCount++;
        }
      } else {
        // Не рекламный - проверяем связан ли с задачей
        const isTaskRelated = await this.isTaskRelatedPopup(page, popup.selector, task);
        
        if (isTaskRelated) {
          // Связан с задачей - оставляем открытым
          keptCount++;
          taskRelatedSelectors.push(popup.selector);
        } else {
          // Не связан с задачей - закрываем
          const result = await this.closePopup(page, popup);
          if (result.success) {
            closedCount++;
          }
        }
      }
    }

    return {
      closed: closedCount,
      kept: keptCount,
      taskRelated: taskRelatedSelectors
    };
  }

  /**
   * Проверяет, является ли попап связанным с задачей
   */
  private async isTaskRelatedPopup(page: Page, popupSelector: string, task: string): Promise<boolean> {
    return await page.evaluate(({ selector, taskLower }) => {
      const element = document.querySelector(selector);
      if (!element) return false;

      const text = (element.textContent || '').toLowerCase();
      const className = (element.className || '').toString().toLowerCase();

      // Ключевые слова целевых попапов (связанных с задачей)
      const taskKeywords = [
        // E-commerce
        'корзина', 'cart', 'basket', 'добавлен', 'added',
        'оформление', 'checkout', 'заказ', 'order',
        'товар', 'product', 'item', 'карточка',
        // Формы и действия
        'форма', 'form', 'заполнить', 'fill',
        'отклик', 'response', 'резюме', 'resume', 'cv',
        'вакансия', 'vacancy', 'job', 'работа',
        'сопроводительное', 'cover letter', 'письмо',
        // Авторизация (может быть обязательной)
        'вход', 'login', 'signin', 'регистрация', 'register',
        // Подтверждение действий
        'подтвердить', 'confirm', 'продолжить', 'continue',
        'сохранить', 'save', 'отправить', 'submit'
      ];

      // Проверяем содержит ли попап ключевые слова из задачи
      const taskWords = taskLower.split(/\s+/).filter((w: string) => w.length > 3);
      for (const word of taskWords) {
        if (text.includes(word)) {
          return true;
        }
      }

      // Проверяем содержит ли попап целевые ключевые слова
      for (const keyword of taskKeywords) {
        if (text.includes(keyword) || className.includes(keyword)) {
          return true;
        }
      }

      // Проверяем наличие форм внутри попапа (обычно целевые)
      const hasForm = element.querySelector('form, input, textarea, select');
      if (hasForm) {
        return true;
      }

      // Проверяем наличие кнопок с целевыми действиями
      const buttons = element.querySelectorAll('button, [role="button"]');
      for (const button of Array.from(buttons)) {
        const btnText = (button.textContent || '').toLowerCase();
        const actionWords = [
          'добавить', 'add', 'купить', 'buy', 'заказать', 'order',
          'откликнуться', 'apply', 'отправить', 'send', 'submit',
          'продолжить', 'continue', 'далее', 'next'
        ];
        
        for (const action of actionWords) {
          if (btnText.includes(action)) {
            return true;
          }
        }
      }

      return false;
    }, { selector: popupSelector, taskLower: task.toLowerCase() });
  }

  /**
   * Проверяет, является ли попап рекламным/блокирующим
   */
  private async isAdvertisingPopup(page: Page, popupSelector: string): Promise<boolean> {
    return await page.evaluate((selector) => {
      const element = document.querySelector(selector);
      if (!element) return false;

      const text = (element.textContent || '').toLowerCase();
      const className = (element.className || '').toString().toLowerCase();

      // СТРОГИЙ список рекламных попапов (только явная реклама)
      const adKeywords = [
        'cookie', 'gdpr', 'privacy policy', 'политика конфиденциальности',
        'newsletter', 'рассылка', 'подписаться на новости',
        'геолокация', 'location', 'местоположение',
        'push notification', 'уведомления в браузере'
      ];

      for (const keyword of adKeywords) {
        if (text.includes(keyword) || className.includes(keyword)) {
          return true;
        }
      }

      // Проверяем data-атрибуты
      const dataAttrs = Array.from(element.attributes)
        .filter(attr => attr.name.startsWith('data-'))
        .map(attr => `${attr.name}=${attr.value}`.toLowerCase())
        .join(' ');

      for (const keyword of adKeywords) {
        if (dataAttrs.includes(keyword)) {
          return true;
        }
      }

      return false;
    }, popupSelector);
  }
}
