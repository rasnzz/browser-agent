/**
 * НОВАЯ СИСТЕМА ИЗВЛЕЧЕНИЯ ЭЛЕМЕНТОВ СТРАНИЦЫ
 * Основана на лучших практиках из Browser-Use, Stagehand и других топовых агентов
 * 
 * Ключевые принципы:
 * 1. Используем Accessibility Tree как основу
 * 2. Добавляем визуальную информацию (координаты, видимость)
 * 3. Простая и понятная структура
 * 4. Надежное определение попапов
 */

import { Page, CDPSession } from "playwright";

export interface PageElement {
  id: string;
  role: string;
  tag: string;
  text: string;
  ariaLabel: string;
  placeholder: string;
  value: string;
  href: string;
  
  // Визуальная информация
  x: number;
  y: number;
  width: number;
  height: number;
  
  // Состояние
  visible: boolean;
  clickable: boolean;
  disabled: boolean;
  
  // Контекст
  inPopup: boolean;
  zIndex: number;
  
  // Для клика
  selector: string;
  xpath: string;
}

export interface PageState {
  url: string;
  title: string;
  elements: PageElement[];
  hasPopup: boolean;
  popupElements: PageElement[];
}

export class ModernPageExtractor {
  
  /**
   * ГЛАВНЫЙ МЕТОД: Извлекает состояние страницы
   */
  async extractPageState(page: Page): Promise<PageState> {
    // console.log('[ModernExtractor] Starting page extraction...');
    
    // Ждем стабилизации страницы
    await this.waitForPageStable(page);
    
    // Извлекаем элементы
    let elements = await this.extractElements(page);
    
    // Определяем попапы
    const { hasPopup, popupElements } = this.detectPopup(elements);
    
    // НОВОЕ: Приоритизируем элементы из контейнера списка (например, письма в почте)
    // Эта функция уже сортирует элементы внутри себя
    elements = this.prioritizeListContainerElements(elements);
    
    // console.log(`[ModernExtractor] Extracted ${elements.length} elements, ${popupElements.length} in popup`);
    
    return {
      url: page.url(),
      title: await page.title(),
      elements,
      hasPopup,
      popupElements
    };
  }
  
  /**
   * Ждем стабилизации страницы (загрузка, анимации)
   */
  private async waitForPageStable(page: Page): Promise<void> {
    try {
      // Базовая загрузка
      await page.waitForLoadState('domcontentloaded', { timeout: 3000 });
      
      // УВЕЛИЧЕНО: Ждем React/Vue рендеринг (было 1000ms)
      await page.waitForTimeout(2000);
      
      // Проверяем наличие попапа и ждем его загрузки
      const hasDialog = await page.locator('[role="dialog"], dialog, [class*="modal" i], [class*="popup" i]').count() > 0;
      if (hasDialog) {
        // console.log('[ModernExtractor] Dialog detected, waiting for content...');
        // TODO: Вынести в конфиг timeouts.popupContentLoadMs
        await page.waitForTimeout(2000);
      }
      
      // НОВОЕ: Дополнительное ожидание для динамического контента
      // Проверяем что на странице есть контент с текстом
      const hasContent = await page.evaluate(() => {
        const body = document.body;
        const text = (body.textContent || '').trim();
        return text.length > 100; // Если меньше 100 символов - страница еще загружается
      });
      
      if (!hasContent) {
        // Ждем еще немного для загрузки контента
        await page.waitForTimeout(1500);
      }
    } catch (error) {
      // console.log('[ModernExtractor] Page stabilization timeout, continuing...');
    }
  }
  
  /**
   * КЛЮЧЕВОЙ МЕТОД: Извлекает все интерактивные элементы
   * Использует простой и надежный подход
   */
  private async extractElements(page: Page): Promise<PageElement[]> {
    return await page.evaluate(() => {
      // Fix for tsx/esbuild injecting __name which is not defined in the browser
      const _anyWin = window as any;
      if (typeof _anyWin.__name === "undefined") {
        _anyWin.__name = (f: any) => f;
      }
      
      const elements: PageElement[] = [];
      let idCounter = 0;
      
      // Функция проверки видимости
      function isVisible(el: Element): boolean {
        const style = window.getComputedStyle(el as HTMLElement);
        
        // Проверка CSS свойств
        if (style.display === 'none' || style.visibility === 'hidden') {
          return false;
        }
        
        const opacity = parseFloat(style.opacity);
        if (opacity < 0.1) {
          return false;
        }
        
        // Проверка размеров
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return false;
        }
        
        // НОВОЕ: Проверка что элемент реально видим на экране
        // Элементы за пределами экрана или с нулевыми координатами - невидимы
        if (rect.width < 1 || rect.height < 1) {
          return false;
        }
        
        // НОВОЕ: Проверка что элемент не перекрыт полностью
        // Берем центральную точку элемента
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        
        // Проверяем что точка в пределах viewport
        if (centerX < 0 || centerY < 0 || centerX > window.innerWidth || centerY > window.innerHeight) {
          return false;
        }
        
        return true;
      }
      
      // Функция получения z-index
      function getZIndex(el: Element): number {
        let current: Element | null = el;
        let maxZ = 0;
        
        while (current && current !== document.body) {
          const style = window.getComputedStyle(current as HTMLElement);
          const z = parseInt(style.zIndex);
          if (!isNaN(z) && z > maxZ) {
            maxZ = z;
          }
          current = current.parentElement;
        }
        
        return maxZ;
      }
      
      // Функция генерации XPath
      function getXPath(el: Element): string {
        if (el.id) return `//*[@id="${el.id}"]`;
        
        const parts: string[] = [];
        let current: Element | null = el;
        
        while (current && current !== document.body) {
          let index = 1;
          let sibling = current.previousElementSibling;
          
          while (sibling) {
            if (sibling.tagName === current.tagName) index++;
            sibling = sibling.previousElementSibling;
          }
          
          parts.unshift(`${current.tagName.toLowerCase()}[${index}]`);
          current = current.parentElement;
        }
        
        return '/' + parts.join('/');
      }
      
      // СЕЛЕКТОРЫ: Все интерактивные элементы
      const selectors = [
      // ПРИОРИТЕТ: Яндекс.Почта - отдельные письма (проверяем ПЕРВЫМИ)
      // Ищем письма внутри контейнера списка
      'a[href^="#/message/"]', // Ссылки на письма
      '[data-testid*="message"]', // Любые элементы с message в testid
      '.mail-MessageSnippet', // Класс письма
      '.ns-view-messages-item-wrap', // Обертка письма
      '[role="listitem"]', // Элементы списка (письма часто имеют эту роль)
      
      // Кнопки
        'button',
        '[role="button"]',
        'input[type="button"]',
        'input[type="submit"]',
        
        // Ссылки
        'a[href]',
        
        // Поля ввода
        'input:not([type="hidden"])',
        'textarea',
        'select',
        '[contenteditable="true"]',
        '[role="textbox"]',
        '[role="searchbox"]',
        '[role="combobox"]',
        
        // Другие интерактивные
        '[role="tab"]',
        '[role="menuitem"]',
        '[role="option"]',
        '[data-testid]',
        
        // Элементы списков (письма, сообщения, карточки)
        '[role="listitem"]',
        '[role="row"]',
        '[role="gridcell"]',
      ];
      
      // Собираем все элементы
      const allElements = new Set<Element>();
      selectors.forEach(selector => {
        document.querySelectorAll(selector).forEach(el => allElements.add(el));
      });
      
      // Обрабатываем каждый элемент
      allElements.forEach(el => {
        if (!isVisible(el)) return;
        
        const rect = el.getBoundingClientRect();
        const htmlEl = el as HTMLElement;
        const inputEl = el as HTMLInputElement;
        
        // Получаем текст - УЛУЧШЕННАЯ ВЕРСИЯ
        let text = '';
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
          text = inputEl.value || inputEl.placeholder || '';
        } else {
          // Сначала пробуем textContent
          text = (htmlEl.textContent || '').trim().replace(/\s+/g, ' ');
          
          // Если текста нет, пробуем aria-label
          if (!text) {
            text = el.getAttribute('aria-label') || '';
          }
          
          // Если текста нет, пробуем title
          if (!text) {
            text = el.getAttribute('title') || '';
          }
          
          // Если текста нет, пробуем alt (для изображений)
          if (!text && el.tagName === 'IMG') {
            text = el.getAttribute('alt') || '';
          }
          
          // Если текста нет, пробуем data-атрибуты
          if (!text) {
            const dataText = el.getAttribute('data-text') || 
                           el.getAttribute('data-label') || 
                           el.getAttribute('data-title') || '';
            text = dataText;
          }
          
          // Если текста все еще нет, берем текст из первого дочернего текстового узла
          if (!text && el.childNodes.length > 0) {
            for (const child of Array.from(el.childNodes)) {
              if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
                text = child.textContent.trim();
                break;
              }
            }
          }
          
          text = text.slice(0, 200);
        }
        
        // Генерируем ID
        const elementId = `e-${++idCounter}`;
        
        // НОВОЕ: Добавляем data-agent-id атрибут для визуальной отладки
        try {
          (el as HTMLElement).setAttribute('data-agent-id', elementId);
        } catch {
          // Ignore if element doesn't support setAttribute
        }
        
        // УЛУЧШЕНО: Генерируем надежный селектор
        // Приоритет: data-agent-id > id > aria-label > class > tag
        let selector = `[data-agent-id="${elementId}"]`; // Самый надежный
        if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
          // Валидный ID без пробелов и спецсимволов
          selector = `#${el.id}`;
        } else if (el.getAttribute('aria-label')) {
          const ariaLabel = el.getAttribute('aria-label') || '';
          if (ariaLabel.length > 0 && ariaLabel.length < 50) {
            selector = `[aria-label="${ariaLabel.replace(/"/g, '\\"')}"]`;
          }
        } else if (typeof el.className === 'string' && el.className) {
          const firstClass = el.className.split(' ')[0];
          if (firstClass && /^[a-zA-Z][\w-]*$/.test(firstClass)) {
            selector = `.${firstClass}`;
          }
        }
        
        // Создаем элемент
        const element: PageElement = {
          id: elementId,
          role: el.getAttribute('role') || el.tagName.toLowerCase(),
          tag: el.tagName.toLowerCase(),
          text,
          ariaLabel: el.getAttribute('aria-label') || '',
          placeholder: inputEl.placeholder || '',
          value: inputEl.value || '',
          href: (el as HTMLAnchorElement).href || '',
          
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          
          visible: true,
          clickable: el.tagName === 'BUTTON' || 
                     el.tagName === 'A' || 
                     el.getAttribute('role') === 'button' || 
                     el.getAttribute('role') === 'listitem' || // Письма в списках
                     el.hasAttribute('onclick'),
          disabled: inputEl.disabled || el.getAttribute('aria-disabled') === 'true',
          
          inPopup: false, // Определим позже
          zIndex: getZIndex(el),
          
          selector: selector,
          xpath: getXPath(el)
        };
        
        // НОВОЕ: Пропускаем элементы без текста и без интерактивности
        // Исключение: input, textarea, select, a всегда добавляем (но НЕ все button!)
        const isAlwaysInclude = ['input', 'textarea', 'select', 'a'].includes(element.tag);
        const hasContent = text.length > 0 || element.ariaLabel.length > 0 || element.placeholder.length > 0;
        
        // УПРОЩЕННАЯ ФИЛЬТРАЦИЯ: Только самое необходимое
        
        // ФИЛЬТР 1: Элементы далеко за пределами viewport
        // Убираем фильтрацию - она слишком агрессивная и удаляет нужные элементы
        // const viewportHeight = window.innerHeight;
        // const isOffScreen = element.y < -100 || element.y > viewportHeight + 100;
        
        // ФИЛЬТР 2: Очень короткие цифры
        const isVeryShortNumberOnly = text.length > 0 && text.length <= 3 && /^\d+$/.test(text);
        
        // ФИЛЬТР 3: Реклама
        const isAd = text.includes('Отключить рекламу');
        
        // ФИЛЬТР 4: Кнопка "Входящие241/252" (счетчик папки)
        const isInboxCounter = /^Входящие\d+\/\d+$/.test(text);
        
        // Включаем элемент если: (есть контент ИЛИ всегда включать) И не реклама
        if ((isAlwaysInclude || hasContent) && !isVeryShortNumberOnly && !isAd && !isInboxCounter) {
          elements.push(element);
        }
      });
      
      // console.log(`[ModernExtractor] Found ${elements.length} interactive elements`);
      
      // ОТЛАДКА: Выводим первые 10 элементов
      // if (elements.length > 0) {
      //   console.log('[ModernExtractor] First 10 elements:');
      //   elements.slice(0, 10).forEach(el => {
      //     console.log(`  ${el.id}: ${el.tag} "${el.text.slice(0, 50)}" role=${el.role} z=${el.zIndex}`);
      //   });
      // }
      
      return elements;
    });
  }
  
  /**
   * Определяет попап и помечает элементы внутри него
   * Строгое определение: только элементы с ОЧЕНЬ высоким z-index или явные попап-селекторы
   */
  private detectPopup(elements: PageElement[]): { hasPopup: boolean; popupElements: PageElement[] } {
    // Метод 1: По высокому z-index (>= 100)
    const highZElements = elements.filter(el => el.zIndex >= 100);
    
    // Метод 2: По селекторам попапов (явные модальные окна)
    const popupKeywords = ['modal', 'Modal', 'popup', 'Popup', 'dialog', 'Dialog', 'overlay', 'Overlay', 'backdrop', 'Backdrop'];
    const elementsBySelector = elements.filter(el => {
      const selector = el.selector.toLowerCase();
      const xpath = el.xpath.toLowerCase();
      return popupKeywords.some(keyword => 
        selector.includes(keyword.toLowerCase()) || xpath.includes(keyword.toLowerCase())
      );
    });
    
    // Объединяем оба метода
    const allCandidates = new Set([...highZElements, ...elementsBySelector]);
    
    if (allCandidates.size === 0) {
      return { hasPopup: false, popupElements: [] };
    }
    
    // Находим максимальный z-index среди кандидатов
    const maxZ = Math.max(...Array.from(allCandidates).map(el => el.zIndex));
    
    // Элементы попапа - те что имеют z-index близкий к максимальному
    // Используем диапазон 200 чтобы захватить все элементы внутри попапа
    const popupElements = elements.filter(el => 
      el.zIndex >= maxZ - 200 || elementsBySelector.includes(el)
    );
    
    // Если слишком много элементов - это не попап
    if (popupElements.length > 80) {
      return { hasPopup: false, popupElements: [] };
    }
    
    // НОВОЕ: Проверяем что это не header/nav (элементы в самом верху страницы)
    const topElements = popupElements.filter(el => el.y < 80).length;
    const topRatio = topElements / popupElements.length;
    
    // Если больше 70% элементов в самом верху - это header, не попап
    if (topRatio > 0.7) {
      return { hasPopup: false, popupElements: [] };
    }
    
    // Проверяем является ли попап блокирующим
    const isBlockingPopup = this.checkIfPopupIsBlocking(popupElements, elements);
    
    if (isBlockingPopup) {
      // Помечаем элементы как находящиеся в попапе
      popupElements.forEach(el => el.inPopup = true);
    }
    
    return {
      hasPopup: popupElements.length > 0 && isBlockingPopup,
      popupElements: isBlockingPopup ? popupElements : []
    };
  }
  
  /**
   * УЛУЧШЕННАЯ проверка блокирующего попапа
   */
  private checkIfPopupIsBlocking(popupElements: PageElement[], allElements: PageElement[]): boolean {
    if (popupElements.length === 0) return false;
    
    // Проверяем не является ли это header-ом
    const elementsInHeader = popupElements.filter(el => el.y < 100).length;
    const headerRatio = elementsInHeader / popupElements.length;
    
    if (headerRatio > 0.7) {
      return false; // Это header, не попап
    }
    
    // Проверяем что попап действительно блокирует контент
    const elementsOutsidePopup = allElements.filter(el => 
      !popupElements.includes(el) && el.zIndex < 100
    );
    
    // СТРОГАЯ ПРОВЕРКА: Если элементов вне попапа больше 15 - попап НЕ блокирует
    if (elementsOutsidePopup.length > 15) {
      return false;
    }
    
    // Проверяем есть ли textarea (форма отклика, комментарий и т.д.)
    const hasTextarea = popupElements.some(el => el.tag === 'textarea');
    
    // Проверяем есть ли кнопка закрытия
    const hasCloseButton = popupElements.some(el => {
      const text = el.text.toLowerCase();
      return text.includes('закрыть') || 
             text.includes('отмена') || 
             text.includes('close') ||
             text === '×' ||
             text === '✕';
    });
    
    // Если есть textarea ИЛИ кнопка закрытия - это скорее всего блокирующий попап
    if ((hasTextarea || hasCloseButton) && elementsOutsidePopup.length < 10) {
      return true;
    }
    
    // Если элементов очень мало (1-5) И почти нет элементов снаружи - это попап
    if (popupElements.length <= 5 && elementsOutsidePopup.length < 5) {
      return true;
    }
    
    return false;
  }
  
  /**
   * Приоритизирует элементы из контейнера списка (например, письма в почте)
   * Элементы с role="listitem" получают бонус к сортировке
   */
  private prioritizeListContainerElements(elements: PageElement[]): PageElement[] {
    // Находим элементы списка (письма)
    let listItems = elements.filter(el => el.role === 'listitem');
    
    // Если найдено много элементов списка (>5), это скорее всего список писем
    if (listItems.length > 5) {
      // ФИЛЬТР: Убираем элементы боковой панели (обычно слева, X < 300)
      // Письма обычно в основной области (X > 300)
      const mainAreaItems = listItems.filter(el => el.x > 300);
      
      // Если после фильтрации осталось достаточно элементов - используем их
      if (mainAreaItems.length > 5) {
        listItems = mainAreaItems;
      }
      
      // Сортируем элементы списка по Y (сверху вниз)
      const sortedListItems = listItems.sort((a, b) => a.y - b.y);
      
      // Остальные элементы
      const otherElements = elements.filter(el => el.role !== 'listitem');
      
      // Возвращаем: сначала элементы списка (письма), потом остальное
      return [...sortedListItems, ...otherElements];
    }
    
    return elements;
  }
  
  /**
   * Сортирует элементы по визуальной позиции (сверху вниз, слева направо)
   */
  private sortElementsByVisualOrder(elements: PageElement[]): PageElement[] {
    return elements.sort((a, b) => {
      // Сначала сортируем по Y (сверху вниз)
      const yDiff = a.y - b.y;
      
      // Если элементы на одной "строке" (разница по Y < 50px) - сортируем по X (слева направо)
      if (Math.abs(yDiff) < 50) {
        return a.x - b.x;
      }
      
      return yDiff;
    });
  }
  
  /**
   * Кликает по элементу используя самый надежный метод
   */
  async clickElement(page: Page, element: PageElement): Promise<void> {
    try {
      // Метод 1: Клик по координатам (самый надежный для попапов)
      if (element.inPopup) {
        // Получаем актуальные координаты элемента перед кликом
        const actualCoords = await page.evaluate((elementId) => {
          const el = document.querySelector(`[data-agent-id="${elementId}"]`);
          if (!el) return null;
          
          // Скроллим элемент в центр видимой области
          (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          
          // Небольшая задержка для завершения скролла
          return new Promise<{
            centerX: number;
            centerY: number;
            isCorrectElement: boolean;
          } | null>(resolve => {
            setTimeout(() => {
              const rect = el.getBoundingClientRect();
              const centerX = rect.left + rect.width / 2;
              const centerY = rect.top + rect.height / 2;
              
              // Проверяем что элемент действительно кликабелен в этой точке
              const elementAtPoint = document.elementFromPoint(centerX, centerY);
              const isCorrectElement = elementAtPoint === el || el.contains(elementAtPoint);
              
              resolve({
                centerX,
                centerY,
                isCorrectElement
              });
            }, 100);
          });
        }, element.id);
        
        if (!actualCoords) {
          // Fallback на XPath если элемент не найден
          await page.locator(`xpath=${element.xpath}`).click({ timeout: 3000 });
          return;
        }
        
        if (!actualCoords.isCorrectElement) {
          // Элемент перекрыт - используем JS клик
          await page.locator(`xpath=${element.xpath}`).evaluate((el: any) => el.click());
          return;
        }
        
        await page.mouse.click(actualCoords.centerX, actualCoords.centerY);
        return;
      }
      
      // Метод 2: Клик по XPath
      try {
        await page.locator(`xpath=${element.xpath}`).click({ timeout: 3000 });
        return;
      } catch {}
      
      // Метод 3: Форсированный клик по селектору
      try {
        await page.locator(element.selector).first().click({ force: true, timeout: 3000 });
        return;
      } catch {}
      
      // Метод 4: "Ядерный" клик через JavaScript
      await page.evaluate((xpath) => {
        const el = document.evaluate(xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue as HTMLElement;
        if (el) el.click();
      }, element.xpath);
      
    } catch (error) {
      throw error;
    }
  }
}
