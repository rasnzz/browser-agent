import { Page } from "playwright";
import { PopupDetector, PopupInfo } from "./popup-detector.js";
import { PopupCloser } from "./popup-closer.js";

/**
 * Решение о попапе
 */
export interface PopupDecision {
  popup: PopupInfo;
  action: "close" | "interact" | "ignore";
  reason: string;
  confidence: number; // 0-1
}

/**
 * Интеллектуальный менеджер попапов с контекстом задачи
 * Принимает решения о том, что делать с каждым попапом
 */
export class SmartPopupManager {
  private popupDetector: PopupDetector;
  private popupCloser: PopupCloser;
  private popupHistory: Map<string, { seen: number; closed: number; interacted: number }>;

  constructor() {
    this.popupDetector = new PopupDetector();
    this.popupCloser = new PopupCloser();
    this.popupHistory = new Map();
  }

  /**
   * Анализирует все попапы на странице и принимает решения
   */
  public async analyzePopups(page: Page, task: string, currentUrl: string): Promise<PopupDecision[]> {
    const popups = await this.popupDetector.detectPopups(page);
    const decisions: PopupDecision[] = [];

    for (const popup of popups) {
      const decision = await this.makeDecision(page, popup, task, currentUrl);
      decisions.push(decision);
      
      // Обновляем историю
      this.updateHistory(popup.selector, 'seen');
    }

    return decisions;
  }

  /**
   * Принимает решение о конкретном попапе
   */
  private async makeDecision(
    page: Page,
    popup: PopupInfo,
    task: string,
    currentUrl: string
  ): Promise<PopupDecision> {
    // 1. Проверяем связан ли попап с задачей (СНАЧАЛА!)
    const taskRelevance = await this.calculateTaskRelevance(page, popup, task);
    if (taskRelevance > 0.7) {
      return {
        popup,
        action: "interact",
        reason: `Попап связан с задачей (relevance: ${taskRelevance.toFixed(2)})`,
        confidence: taskRelevance
      };
    }

    // 2. Проверяем является ли попап явной рекламой - ЗАКРЫВАЕМ
    const isAd = await this.isAdvertisingPopup(page, popup.selector);
    if (isAd) {
      return {
        popup,
        action: "close",
        reason: "Рекламный попап (cookie, геолокация, push-уведомления)",
        confidence: 0.95
      };
    }

    // 3. Проверяем является ли попап апселлом/подпиской - ЗАКРЫВАЕМ
    const isUpsell = await this.isUpsellPopup(page, popup.selector);
    if (isUpsell) {
      return {
        popup,
        action: "close",
        reason: "Попап с предложением платной подписки/апселл",
        confidence: 0.85
      };
    }

    // 4. НОВОЕ: Блокирующий попап - ЗАКРЫВАЕМ по умолчанию
    if (popup.isBlocking) {
      return {
        popup,
        action: "close",
        reason: "Блокирующий попап, не связанный с задачей - закрываем",
        confidence: 0.8
      };
    }

    // 5. Не блокирующий попап - игнорируем, пусть агент сам решает
    return {
      popup,
      action: "ignore",
      reason: "Попап не блокирует страницу, агент сам решит что с ним делать",
      confidence: 0.6
    };
  }

  /**
   * Выполняет решения о попапах
   */
  public async executeDecisions(page: Page, decisions: PopupDecision[]): Promise<{
    closed: number;
    interacted: number;
    ignored: number;
  }> {
    let closed = 0;
    let interacted = 0;
    let ignored = 0;

    // Сортируем по приоритету: сначала закрываем, потом взаимодействуем
    const sortedDecisions = decisions.sort((a, b) => {
      const priority = { close: 0, interact: 1, ignore: 2 };
      return priority[a.action] - priority[b.action];
    });

    for (const decision of sortedDecisions) {
      switch (decision.action) {
        case "close":
          // console.log(`[SmartPopupManager] Закрываю попап: ${decision.reason} (confidence: ${decision.confidence.toFixed(2)})`);
          const result = await this.popupCloser.closePopup(page, decision.popup);
          if (result.success) {
            closed++;
            this.updateHistory(decision.popup.selector, 'closed');
            await page.waitForTimeout(300);
          }
          break;

        case "interact":
          // Попап нужен для задачи - оставляем открытым
          // console.log(`[SmartPopupManager] Оставляю попап открытым: ${decision.reason} (confidence: ${decision.confidence.toFixed(2)})`);
          interacted++;
          this.updateHistory(decision.popup.selector, 'interacted');
          break;

        case "ignore":
          ignored++;
          break;
      }
    }

    return { closed, interacted, ignored };
  }

  /**
   * Рассчитывает релевантность попапа к задаче
   */
  private async calculateTaskRelevance(page: Page, popup: PopupInfo, task: string): Promise<number> {
    return await page.evaluate(({ selector, taskLower }) => {
      const element = document.querySelector(selector);
      if (!element) return 0;

      const text = (element.textContent || '').toLowerCase();
      let score = 0;

      // 1. ИЗВЛЕКАЕМ ГЛАГОЛЫ ДЕЙСТВИЙ ИЗ ЗАДАЧИ
      const actionVerbs = [
        'откликнуться', 'откликнись', 'отклик', 'apply',
        'купить', 'купи', 'заказать', 'закажи', 'buy', 'order', 'purchase',
        'зарегистрироваться', 'зарегистрируйся', 'register', 'sign up', 'signup',
        'войти', 'войди', 'login', 'log in', 'sign in', 'signin',
        'отправить', 'отправь', 'send', 'submit',
        'добавить', 'добавь', 'add',
        'скачать', 'скачай', 'download',
        'подписаться', 'подпишись', 'subscribe',
        'оплатить', 'оплати', 'pay', 'checkout',
        'забронировать', 'забронируй', 'book', 'reserve'
      ];

      // Находим глаголы действий в задаче
      const taskActions = actionVerbs.filter(verb => taskLower.includes(verb));

      // 2. ПРОВЕРЯЕМ НАЛИЧИЕ ФОРМ И ИНТЕРАКТИВНЫХ ЭЛЕМЕНТОВ
      const hasForm = element.querySelector('form');
      const hasInput = element.querySelector('input:not([type="hidden"])');
      const hasTextarea = element.querySelector('textarea');
      const hasSelect = element.querySelector('select');
      const hasFileInput = element.querySelector('input[type="file"]');
      
      const hasInteractiveElements = hasForm || hasInput || hasTextarea || hasSelect || hasFileInput;

      // 3. АНАЛИЗИРУЕМ КНОПКИ В ПОПАПЕ
      const buttons = Array.from(element.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"]'));
      const buttonTexts = buttons.map((btn: any) => (btn.textContent || btn.value || '').toLowerCase().trim());

      // Список слов действий в кнопках
      const buttonActionWords = [
        'откликнуться', 'apply', 'отправить', 'send', 'submit',
        'добавить', 'add', 'купить', 'buy', 'заказать', 'order',
        'продолжить', 'continue', 'далее', 'next', 'подтвердить', 'confirm',
        'зарегистрироваться', 'register', 'войти', 'login', 'sign in',
        'скачать', 'download', 'подписаться', 'subscribe',
        'оплатить', 'pay', 'checkout', 'забронировать', 'book'
      ];

      let hasActionButton = false;
      let actionButtonMatchesTask = false;

      for (const btnText of buttonTexts) {
        for (const actionWord of buttonActionWords) {
          if (btnText.includes(actionWord)) {
            hasActionButton = true;
            
            // Проверяем совпадает ли действие кнопки с действием в задаче
            for (const taskAction of taskActions) {
              if (btnText.includes(taskAction) || actionWord.includes(taskAction)) {
                actionButtonMatchesTask = true;
                break;
              }
            }
            break;
          }
        }
        if (actionButtonMatchesTask) break;
      }

      // 4. ПРОВЕРЯЕМ СОВПАДЕНИЕ КЛЮЧЕВЫХ СЛОВ ИЗ ЗАДАЧИ
      const stopWords = ['найди', 'найти', 'открой', 'открыть', 'перейди', 'перейти', 'нужно', 'нужен', 'надо', 'помоги', 'помочь', 'сделай', 'сделать'];
      const taskWords = taskLower
        .split(/\s+/)
        .filter((w: string) => w.length > 3)
        .filter((w: string) => !stopWords.includes(w))
        .filter((w: string) => !actionVerbs.includes(w)); // Исключаем глаголы, их обрабатываем отдельно

      let matchedWords = 0;
      for (const word of taskWords) {
        if (text.includes(word)) {
          matchedWords++;
        }
      }

      // 5. РАСЧЁТ SCORE
      
      // Если есть форма + кнопка действия, которая совпадает с задачей = высокий приоритет
      if (hasInteractiveElements && actionButtonMatchesTask) {
        score = 0.95;
        return score;
      }

      // Если есть форма + кнопка действия (но не точное совпадение)
      if (hasInteractiveElements && hasActionButton) {
        score += 0.6;
      }

      // Если есть только форма без кнопки действия
      if (hasInteractiveElements && !hasActionButton) {
        score += 0.3;
      }

      // Если есть кнопка действия без формы
      if (!hasInteractiveElements && hasActionButton) {
        score += 0.4;
      }

      // Добавляем за совпадение ключевых слов
      if (matchedWords > 0 && taskWords.length > 0) {
        score += (matchedWords / taskWords.length) * 0.4;
      }

      return Math.min(score, 1.0);
    }, { selector: popup.selector, taskLower: task.toLowerCase() });
  }

  /**
   * Проверяет является ли попап рекламным
   */
  private async isAdvertisingPopup(page: Page, popupSelector: string): Promise<boolean> {
    return await page.evaluate((selector) => {
      const element = document.querySelector(selector);
      if (!element) return false;

      const text = (element.textContent || '').toLowerCase();
      const className = (element.className || '').toString().toLowerCase();

      // Если попап содержит форму с полями ввода - это НЕ реклама
      const hasInputFields = element.querySelector('input:not([type="hidden"]):not([type="checkbox"]), textarea, select');
      if (hasInputFields) {
        return false;
      }

      // СТРОГИЙ список рекламных попапов
      const adKeywords = [
        'cookie', 'gdpr', 'privacy policy', 'политика конфиденциальности',
        'newsletter', 'рассылка', 'подписаться на новости',
        'геолокация', 'location permission', 'местоположение',
        'push notification', 'уведомления в браузере', 'разрешить уведомления'
      ];

      // Проверяем наличие рекламных ключевых слов
      let adKeywordCount = 0;
      for (const keyword of adKeywords) {
        if (text.includes(keyword) || className.includes(keyword)) {
          adKeywordCount++;
        }
      }

      // Считаем рекламой только если есть явные признаки И нет форм
      return adKeywordCount > 0;
    }, popupSelector);
  }

  /**
   * Проверяет является ли попап апселлом/подпиской
   */
  private async isUpsellPopup(page: Page, popupSelector: string): Promise<boolean> {
    return await page.evaluate((selector) => {
      const element = document.querySelector(selector);
      if (!element) return false;

      const text = (element.textContent || '').toLowerCase();

      // Если попап содержит форму с важными полями - это НЕ апселл
      const hasImportantForm = element.querySelector('input[type="file"], textarea, input[type="email"], input[type="tel"], input[type="text"]');
      if (hasImportantForm) {
        // Проверяем что это не просто форма подписки на email
        const isEmailOnlyForm = element.querySelector('input[type="email"]') && 
                                !element.querySelector('input[type="file"], textarea, input[type="tel"], input[type="text"]');
        if (!isEmailOnlyForm) {
          return false; // Это важная форма, не апселл
        }
      }

      // Признаки апселла/подписки
      const upsellPatterns = [
        'hh pro', 'premium', 'премиум',
        'больше генераций', 'больше возможностей',
        'расширенные функции', 'extended features',
        'подключить подписку', 'activate subscription',
        'попробовать бесплатно', 'try for free',
        'trial period', 'пробный период',
        'upgrade', 'апгрейд', 'обновить тариф'
      ];

      // Проверяем наличие паттернов апселла
      let hasUpsellPattern = false;
      for (const pattern of upsellPatterns) {
        if (text.includes(pattern)) {
          hasUpsellPattern = true;
          break;
        }
      }

      if (!hasUpsellPattern) {
        return false;
      }

      // Дополнительная проверка: есть ли кнопки "Подключить", "Активировать" и т.д.
      const buttons = element.querySelectorAll('button, [role="button"]');
      const upsellButtonWords = ['подключить', 'activate', 'купить', 'buy', 'оформить', 'subscribe', 'upgrade', 'апгрейд'];

      for (const button of Array.from(buttons)) {
        const btnText = (button.textContent || '').toLowerCase();
        for (const word of upsellButtonWords) {
          if (btnText.includes(word)) {
            return true;
          }
        }
      }

      // Есть паттерн апселла, но нет кнопок подписки - возможно ложное срабатывание
      return false;
    }, popupSelector);
  }

  /**
   * Обновляет историю попапов
   */
  private updateHistory(selector: string, action: 'seen' | 'closed' | 'interacted'): void {
    const history = this.popupHistory.get(selector) || { seen: 0, closed: 0, interacted: 0 };
    history[action]++;
    this.popupHistory.set(selector, history);
  }

  /**
   * Получает статистику по попапам
   */
  public getStatistics(): {
    totalPopups: number;
    closedPopups: number;
    interactedPopups: number;
  } {
    let totalPopups = 0;
    let closedPopups = 0;
    let interactedPopups = 0;

    for (const [_, history] of this.popupHistory) {
      if (history.seen > 0) totalPopups++;
      if (history.closed > 0) closedPopups++;
      if (history.interacted > 0) interactedPopups++;
    }

    return { totalPopups, closedPopups, interactedPopups };
  }
}
