import { Page } from "playwright";

/**
 * Информация об обнаруженном попапе
 */
export interface PopupInfo {
  element: Element;
  type: "modal" | "dialog" | "overlay" | "card" | "drawer" | "sheet";
  zIndex: number;
  isBlocking: boolean; // Блокирует ли попап взаимодействие с основным контентом
  boundingBox: { x: number; y: number; width: number; height: number };
  selector: string;
}

/**
 * Продвинутый детектор попапов для SPA-сайтов
 * Использует множественные эвристики для надежного обнаружения
 */
export class PopupDetector {
  /**
   * Обнаруживает все видимые попапы на странице
   */
  public async detectPopups(page: Page): Promise<PopupInfo[]> {
    return await page.evaluate(() => {
      // Fix for tsx/esbuild injecting __name which is not defined in the browser
      const _anyWin = window as any;
      if (typeof _anyWin.__name === "undefined") {
        _anyWin.__name = (f: any) => f;
      }

      // Вспомогательные функции (должны быть определены внутри evaluate)
      function isElementVisible(element: Element): boolean {
        const style = window.getComputedStyle(element);
        
        if (style.display === 'none' || style.visibility === 'hidden') {
          return false;
        }

        const opacity = parseFloat(style.opacity);
        if (opacity < 0.1) {
          return false;
        }

        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return false;
        }

        return true;
      }

      // НОВАЯ ФУНКЦИЯ: Проверяет есть ли доступный контент за попапом
      function checkContentBehindPopup(popupElement: Element, popupRect: DOMRect): boolean {
        // Ищем контент который НЕ является частью попапа
        // Проверяем несколько точек за пределами попапа
        const testPoints = [
          { x: 50, y: 50 }, // Левый верхний угол
          { x: window.innerWidth - 50, y: 50 }, // Правый верхний угол
          { x: 50, y: window.innerHeight - 50 }, // Левый нижний угол
          { x: window.innerWidth - 50, y: window.innerHeight - 50 }, // Правый нижний угол
        ];

        let contentElementsFound = 0;

        for (const point of testPoints) {
          // Пропускаем точки внутри попапа
          if (point.x >= popupRect.left && point.x <= popupRect.right &&
              point.y >= popupRect.top && point.y <= popupRect.bottom) {
            continue;
          }

          const elementAtPoint = document.elementFromPoint(point.x, point.y);
          if (!elementAtPoint) continue;

          // Проверяем что элемент не является частью попапа
          if (!popupElement.contains(elementAtPoint) && elementAtPoint !== popupElement) {
            // Проверяем что это не просто body или html
            if (elementAtPoint.tagName !== 'BODY' && elementAtPoint.tagName !== 'HTML') {
              // Проверяем что элемент имеет контент
              const text = (elementAtPoint.textContent || '').trim();
              if (text.length > 20) {
                contentElementsFound++;
              }
            }
          }
        }

        // Если нашли контент хотя бы в 2 точках - попап не блокирует
        return contentElementsFound >= 2;
      }

      function analyzeElement(element: Element, hasBackdrop: boolean): {
        isPopup: boolean;
        type: 'modal' | 'dialog' | 'overlay' | 'card' | 'drawer' | 'sheet';
        zIndex: number;
        isBlocking: boolean;
        boundingBox: { x: number; y: number; width: number; height: number };
      } {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const zIndex = parseInt(style.zIndex) || 0;
        const position = style.position;

        let isPopup = false;
        let type: 'modal' | 'dialog' | 'overlay' | 'card' | 'drawer' | 'sheet' = 'overlay';
        let isBlocking = false;
        let popupScore = 0; // Счетчик признаков попапа

        // Критерий 1: fixed/absolute с высоким z-index (ОБЯЗАТЕЛЬНЫЙ)
        if ((position === 'fixed' || position === 'absolute') && zIndex > 40) {
          popupScore += 3;
        } else if ((position === 'fixed' || position === 'absolute') && zIndex > 10) {
          popupScore += 1;
        } else {
          // Если элемент не fixed/absolute - это точно не попап
          return {
            isPopup: false,
            type,
            zIndex,
            isBlocking: false,
            boundingBox: {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            }
          };
        }

        // Критерий 2: Элемент занимает значительную часть экрана
        const screenArea = window.innerWidth * window.innerHeight;
        const elementArea = rect.width * rect.height;
        const coverageRatio = elementArea / screenArea;

        if (coverageRatio > 0.5) {
          popupScore += 2;
          // НОВОЕ: Проверяем есть ли доступный контент за попапом
          const hasContentBehind = checkContentBehindPopup(element, rect);
          if (!hasContentBehind) {
            isBlocking = true;
          }
        } else if (coverageRatio > 0.25) {
          popupScore += 1;
        }

        // Критерий 3: Центрированный элемент
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const viewportCenterX = window.innerWidth / 2;
        const viewportCenterY = window.innerHeight / 2;
        
        const xOffset = Math.abs(centerX - viewportCenterX) / window.innerWidth;
        const yOffset = Math.abs(centerY - viewportCenterY) / window.innerHeight;
        
        if (xOffset < 0.2 && yOffset < 0.2 && rect.width > 300 && rect.height > 200) {
          popupScore += 2;
          type = 'modal';
        }

        // Критерий 4: Наличие backdrop
        if (hasBackdrop && zIndex > 100) {
          popupScore += 3;
          isBlocking = true;
        }

        // Критерий 5: Проверка классов и атрибутов (СТРОГАЯ)
        const className = (element.className || '').toString().toLowerCase();
        const dataAttrs = Array.from(element.attributes)
          .filter(attr => attr.name.startsWith('data-'))
          .map(attr => attr.value.toLowerCase())
          .join(' ');

        const combinedText = `${className} ${dataAttrs}`;

        // Строгие паттерны для попапов
        const strictModalPatterns = [
          /\bmodal\b/, /\bModal\b/, /\bMODAL\b/,
          /\bdialog\b/, /\bDialog\b/, /\bDIALOG\b/,
          /\bpopup\b/, /\bPopup\b/, /\bPopUp\b/,
          /\boverlay\b.*\bmodal\b/, /\bmodal\b.*\boverlay\b/
        ];

        let hasStrictPattern = false;
        for (const pattern of strictModalPatterns) {
          if (pattern.test(className) || pattern.test(dataAttrs)) {
            popupScore += 2;
            hasStrictPattern = true;
            
            if (combinedText.includes('modal') || combinedText.includes('dialog')) {
              type = 'modal';
            } else if (combinedText.includes('drawer')) {
              type = 'drawer';
            } else if (combinedText.includes('sheet')) {
              type = 'sheet';
            }
            break;
          }
        }

        // Критерий 6: Элемент с box-shadow и высоким z-index
        if (style.boxShadow && style.boxShadow !== 'none' && zIndex > 50) {
          popupScore += 1;
        }

        // Критерий 7: Элемент с backdrop-filter
        if (style.backdropFilter && style.backdropFilter !== 'none') {
          popupScore += 2;
          isBlocking = true;
        }

        // РЕШЕНИЕ: Элемент считается попапом только если набрал >= 4 баллов
        isPopup = popupScore >= 4;

        return {
          isPopup,
          type,
          zIndex,
          isBlocking,
          boundingBox: {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          }
        };
      }

      function generateSelector(element: Element): string {
        if (element.id) {
          return `#${CSS.escape(element.id)}`;
        }

        const ariaLabel = element.getAttribute('aria-label');
        if (ariaLabel) {
          return `[aria-label="${ariaLabel.replace(/"/g, '\\"')}"]`;
        }

        const testId = element.getAttribute('data-testid') || element.getAttribute('data-qa');
        if (testId) {
          const attr = element.getAttribute('data-testid') ? 'data-testid' : 'data-qa';
          return `[${attr}="${testId.replace(/"/g, '\\"')}"]`;
        }

        const className = element.className;
        if (className && typeof className === 'string') {
          const classes = className.split(/\s+/).filter(Boolean);
          if (classes.length > 0) {
            const firstClass = classes[0];
            if (firstClass) {
              return `.${CSS.escape(firstClass)}`;
            }
          }
        }

        const path: string[] = [];
        let current: Element | null = element;
        
        while (current && path.length < 5) {
          let selector = current.tagName.toLowerCase();
          
          if (current.parentElement) {
            const siblings = Array.from(current.parentElement.children).filter(
              child => child.tagName === current?.tagName
            );
            
            if (siblings.length > 1) {
              const index = siblings.indexOf(current) + 1;
              selector += `:nth-of-type(${index})`;
            }
          }
          
          path.unshift(selector);
          current = current.parentElement;
        }

        return path.join(' > ');
      }

      // Основная логика
      const popups: any[] = [];

      // 1. Поиск по HTML-тегам и ARIA-ролям
      const semanticSelectors = [
        'dialog[open]',
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[aria-modal="true"]'
      ];

      // 2. Поиск по классам (все возможные варианты)
      const classPatterns = [
        'modal', 'Modal', 'MODAL',
        'popup', 'Popup', 'PopUp', 'POPUP',
        'dialog', 'Dialog', 'DIALOG',
        'overlay', 'Overlay', 'OVERLAY',
        'drawer', 'Drawer', 'DRAWER',
        'sheet', 'Sheet', 'bottomsheet', 'BottomSheet',
        'lightbox', 'Lightbox', 'LIGHTBOX',
        'popover', 'Popover', 'POPOVER',
        'flyout', 'Flyout', 'FLYOUT',
        // E-commerce специфичные
        'fullcard', 'FullCard', 'ProductCard', 'ItemCard',
        'quickview', 'QuickView', 'productview', 'ProductView',
        // UI Kit варианты
        'UiKit', 'uikit', 'UIKit', 'AntD', 'antd', 'MUI', 'mui',
        'Chakra', 'chakra', 'Material'
      ];

      // 3. Поиск по data-атрибутам
      const dataAttributes = [
        'data-modal', 'data-popup', 'data-dialog', 'data-overlay',
        'data-drawer', 'data-sheet', 'data-testid', 'data-test',
        'data-cy', 'data-qa'
      ];

      // Собираем все селекторы
      const allSelectors = [
        ...semanticSelectors,
        ...classPatterns.map(p => `[class*="${p}"]`),
        ...dataAttributes.map(attr => `[${attr}]`)
      ];

      const candidates = new Set<Element>();
      
      // Находим все потенциальные попапы
      for (const selector of allSelectors) {
        try {
          const elements = document.querySelectorAll(selector);
          elements.forEach(el => candidates.add(el));
        } catch {
          // Игнорируем невалидные селекторы
        }
      }

      // Проверяем наличие backdrop (затемнение фона)
      const hasBackdrop = document.querySelector(
        '[class*="backdrop"]:not([style*="display: none"]), ' +
        '[class*="Backdrop"]:not([style*="display: none"]), ' +
        '[class*="overlay"]:not([style*="display: none"])'
      );

      // Фильтруем и анализируем кандидатов
      for (const element of candidates) {
        if (!isElementVisible(element)) {
          continue;
        }

        const analysis = analyzeElement(element, Boolean(hasBackdrop));
        
        if (analysis.isPopup) {
          popups.push({
            element: element as any,
            type: analysis.type,
            zIndex: analysis.zIndex,
            isBlocking: analysis.isBlocking,
            boundingBox: analysis.boundingBox,
            selector: generateSelector(element)
          });
        }
      }

      // Сортируем по z-index (самые верхние попапы первыми)
      popups.sort((a, b) => b.zIndex - a.zIndex);

      return popups;
    });
  }

  /**
   * Проверяет видимость элемента
   */
  private static isElementVisible(element: Element): boolean {
    const style = window.getComputedStyle(element);
    
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }

    const opacity = parseFloat(style.opacity);
    if (opacity < 0.1) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }

    return true;
  }

  /**
   * Анализирует элемент на предмет того, является ли он попапом
   */
  private static analyzeElement(element: Element, hasBackdrop: boolean): {
    isPopup: boolean;
    type: PopupInfo['type'];
    zIndex: number;
    isBlocking: boolean;
    boundingBox: { x: number; y: number; width: number; height: number };
  } {
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const zIndex = parseInt(style.zIndex) || 0;
    const position = style.position;

    let isPopup = false;
    let type: PopupInfo['type'] = 'overlay';
    let isBlocking = false;

    // Критерий 1: fixed/absolute с высоким z-index
    if ((position === 'fixed' || position === 'absolute') && zIndex > 40) {
      isPopup = true;
    }

    // Критерий 2: Элемент занимает значительную часть экрана
    const screenArea = window.innerWidth * window.innerHeight;
    const elementArea = rect.width * rect.height;
    const coverageRatio = elementArea / screenArea;

    if (coverageRatio > 0.25 && (position === 'fixed' || position === 'absolute')) {
      isPopup = true;
      isBlocking = coverageRatio > 0.5; // Если покрывает >50% экрана - блокирующий
    }

    // Критерий 3: Центрированный элемент
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const viewportCenterX = window.innerWidth / 2;
    const viewportCenterY = window.innerHeight / 2;
    
    const xOffset = Math.abs(centerX - viewportCenterX) / window.innerWidth;
    const yOffset = Math.abs(centerY - viewportCenterY) / window.innerHeight;
    
    if (xOffset < 0.3 && yOffset < 0.3 && rect.width > 200 && rect.height > 200) {
      isPopup = true;
      type = 'modal';
    }

    // Критерий 4: Наличие backdrop
    if (hasBackdrop && zIndex > 100) {
      isPopup = true;
      isBlocking = true;
    }

    // Критерий 5: Проверка классов и атрибутов
    const className = (element.className || '').toString().toLowerCase();
    const dataAttrs = Array.from(element.attributes)
      .filter(attr => attr.name.startsWith('data-'))
      .map(attr => attr.value.toLowerCase())
      .join(' ');

    const combinedText = `${className} ${dataAttrs}`;

    if (combinedText.includes('modal') || combinedText.includes('dialog')) {
      type = 'modal';
      isPopup = true;
    } else if (combinedText.includes('drawer')) {
      type = 'drawer';
      isPopup = true;
    } else if (combinedText.includes('sheet')) {
      type = 'sheet';
      isPopup = true;
    } else if (combinedText.includes('card') || combinedText.includes('quickview')) {
      type = 'card';
      isPopup = true;
    }

    // Критерий 6: Элемент с box-shadow и высоким z-index
    if (style.boxShadow && style.boxShadow !== 'none' && zIndex > 5) {
      isPopup = true;
    }

    // Критерий 7: Элемент с backdrop-filter
    if (style.backdropFilter && style.backdropFilter !== 'none') {
      isPopup = true;
      isBlocking = true;
    }

    return {
      isPopup,
      type,
      zIndex,
      isBlocking,
      boundingBox: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      }
    };
  }

  /**
   * Генерирует уникальный селектор для элемента
   */
  private static generateSelector(element: Element): string {
    // Приоритет 1: ID
    if (element.id) {
      return `#${CSS.escape(element.id)}`;
    }

    // Приоритет 2: aria-label
    const ariaLabel = element.getAttribute('aria-label');
    if (ariaLabel) {
      return `[aria-label="${ariaLabel.replace(/"/g, '\\"')}"]`;
    }

    // Приоритет 3: data-testid или data-qa
    const testId = element.getAttribute('data-testid') || element.getAttribute('data-qa');
    if (testId) {
      const attr = element.getAttribute('data-testid') ? 'data-testid' : 'data-qa';
      return `[${attr}="${testId.replace(/"/g, '\\"')}"]`;
    }

    // Приоритет 4: Уникальный класс
    const className = element.className;
    if (className && typeof className === 'string') {
      const classes = className.split(/\s+/).filter(Boolean);
      if (classes.length > 0) {
        const firstClass = classes[0];
        if (firstClass) {
          return `.${CSS.escape(firstClass)}`;
        }
      }
    }

    // Fallback: путь через родителей
    const path: string[] = [];
    let current: Element | null = element;
    
    while (current && path.length < 5) {
      let selector = current.tagName.toLowerCase();
      
      if (current.parentElement) {
        const siblings = Array.from(current.parentElement.children).filter(
          child => child.tagName === current?.tagName
        );
        
        if (siblings.length > 1) {
          const index = siblings.indexOf(current) + 1;
          selector += `:nth-of-type(${index})`;
        }
      }
      
      path.unshift(selector);
      current = current.parentElement;
    }

    return path.join(' > ');
  }

  /**
   * Проверяет, является ли попап рекламным/блокирующим (не целевым для задачи)
   */
  public async isAdvertisingPopup(page: Page, popupSelector: string): Promise<boolean> {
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

      // Проверяем СТРОГОЕ совпадение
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

  /**
   * НОВОЕ: Определяет является ли попап обязательным для выполнения задачи
   */
  public async isTaskRelatedPopup(page: Page, popupSelector: string, task: string): Promise<boolean> {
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
}
