import { Page } from "playwright";

/**
 * Информация о видимости и кликабельности элемента
 */
export interface ElementVisibilityInfo {
  isVisible: boolean;
  isClickable: boolean;
  isCoveredByOther: boolean;
  coveringElement: string | null; // Селектор элемента, который перекрывает
  zIndex: number;
  boundingBox: { x: number; y: number; width: number; height: number };
  reasons: string[];
}

/**
 * Проверяет реальную кликабельность элементов
 * Использует elementFromPoint для определения перекрытий
 */
export class ElementVisibilityChecker {
  /**
   * Проверяет видимость и кликабельность элемента
   */
  public async checkElement(page: Page, selector: string): Promise<ElementVisibilityInfo> {
    return await page.evaluate((sel) => {
      const element = document.querySelector(sel);
      
      if (!element) {
        return {
          isVisible: false,
          isClickable: false,
          isCoveredByOther: false,
          coveringElement: null,
          zIndex: 0,
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          reasons: ['element-not-found']
        };
      }

      const reasons: string[] = [];
      let isVisible = true;
      let isClickable = true;
      let isCoveredByOther = false;
      let coveringElement: string | null = null;

      // Проверка 1: CSS visibility
      const style = window.getComputedStyle(element);
      
      if (style.display === 'none') {
        isVisible = false;
        reasons.push('display-none');
      }
      
      if (style.visibility === 'hidden') {
        isVisible = false;
        reasons.push('visibility-hidden');
      }

      const opacity = parseFloat(style.opacity);
      if (opacity < 0.1) {
        isVisible = false;
        reasons.push('opacity-low');
      }

      // Проверка 2: Bounding box
      const rect = element.getBoundingClientRect();
      
      if (rect.width <= 0 || rect.height <= 0) {
        isVisible = false;
        reasons.push('zero-size');
      }

      const boundingBox = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      };

      // Проверка 3: В пределах viewport
      const inViewport = (
        rect.bottom >= 0 &&
        rect.right >= 0 &&
        rect.top <= window.innerHeight &&
        rect.left <= window.innerWidth
      );

      if (!inViewport) {
        isClickable = false;
        reasons.push('outside-viewport');
      }

      // Проверка 4: elementFromPoint - реальная кликабельность
      if (isVisible && inViewport) {
        // Проверяем несколько точек элемента (центр и углы)
        const points = [
          { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, // центр
          { x: rect.left + 5, y: rect.top + 5 }, // верхний левый
          { x: rect.right - 5, y: rect.top + 5 }, // верхний правый
          { x: rect.left + 5, y: rect.bottom - 5 }, // нижний левый
          { x: rect.right - 5, y: rect.bottom - 5 } // нижний правый
        ];

        let clickablePoints = 0;
        let topElement: Element | null = null;

        for (const point of points) {
          if (point.x >= 0 && point.y >= 0 && 
              point.x <= window.innerWidth && point.y <= window.innerHeight) {
            
            const elementAtPoint = document.elementFromPoint(point.x, point.y);
            
            if (elementAtPoint) {
              // Элемент кликабелен если:
              // 1. elementFromPoint вернул сам элемент
              // 2. или вернул дочерний элемент
              // 3. или вернул родительский элемент (для inline элементов)
              if (elementAtPoint === element || 
                  element.contains(elementAtPoint) || 
                  elementAtPoint.contains(element)) {
                clickablePoints++;
              } else {
                topElement = elementAtPoint;
              }
            }
          }
        }

        // Если хотя бы одна точка кликабельна - элемент доступен
        if (clickablePoints === 0) {
          isClickable = false;
          isCoveredByOther = true;
          reasons.push('covered-by-other');

          // Определяем какой элемент перекрывает
          if (topElement) {
            coveringElement = ElementVisibilityChecker.generateSelector(topElement);
            reasons.push(`covered-by:${coveringElement}`);
          }
        } else if (clickablePoints < points.length) {
          reasons.push(`partially-covered:${clickablePoints}/${points.length}`);
        }
      }

      // Проверка 5: z-index
      const zIndex = parseInt(style.zIndex) || 0;

      // Проверка 6: pointer-events
      if (style.pointerEvents === 'none') {
        isClickable = false;
        reasons.push('pointer-events-none');
      }

      // Проверка 7: disabled атрибут
      if ((element as HTMLButtonElement).disabled) {
        isClickable = false;
        reasons.push('disabled');
      }

      if (isVisible && isClickable) {
        reasons.push('fully-clickable');
      }

      return {
        isVisible,
        isClickable,
        isCoveredByOther,
        coveringElement,
        zIndex,
        boundingBox,
        reasons
      };
    }, selector);
  }

  /**
   * Находит все реально кликабельные элементы на странице
   */
  public async findClickableElements(page: Page, selectors: string[]): Promise<Map<string, ElementVisibilityInfo>> {
    const results = new Map<string, ElementVisibilityInfo>();

    for (const selector of selectors) {
      try {
        const info = await this.checkElement(page, selector);
        results.set(selector, info);
      } catch (error) {
        // Игнорируем ошибки для отдельных селекторов
      }
    }

    return results;
  }

  /**
   * Фильтрует элементы, оставляя только реально кликабельные
   */
  public async filterClickableElements(page: Page, selectors: string[]): Promise<string[]> {
    const clickable: string[] = [];

    for (const selector of selectors) {
      try {
        const info = await this.checkElement(page, selector);
        if (info.isVisible && info.isClickable) {
          clickable.push(selector);
        }
      } catch {
        // Игнорируем ошибки
      }
    }

    return clickable;
  }

  /**
   * Проверяет, перекрыт ли элемент попапом
   */
  public async isElementCoveredByPopup(page: Page, elementSelector: string): Promise<boolean> {
    return await page.evaluate((selector) => {
      const element = document.querySelector(selector);
      if (!element) return false;

      const rect = element.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      const topElement = document.elementFromPoint(centerX, centerY);
      if (!topElement || topElement === element || element.contains(topElement)) {
        return false;
      }

      // Проверяем, является ли перекрывающий элемент попапом
      let current: Element | null = topElement;
      while (current && current !== document.body) {
        const className = (current.className || '').toString().toLowerCase();
        const style = window.getComputedStyle(current);
        const zIndex = parseInt(style.zIndex) || 0;

        // Признаки попапа
        if (className.includes('modal') || className.includes('popup') || 
            className.includes('dialog') || className.includes('overlay') ||
            className.includes('drawer') || className.includes('sheet')) {
          return true;
        }

        // Высокий z-index + fixed/absolute позиционирование
        if (zIndex > 50 && (style.position === 'fixed' || style.position === 'absolute')) {
          return true;
        }

        current = current.parentElement;
      }

      return false;
    }, elementSelector);
  }

  /**
   * Генерирует селектор для элемента
   */
  private static generateSelector(element: Element): string {
    if (element.id) {
      return `#${CSS.escape(element.id)}`;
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

    return element.tagName.toLowerCase();
  }

  /**
   * Ждет пока элемент станет кликабельным
   */
  public async waitForClickable(
    page: Page, 
    selector: string, 
    options: { timeout?: number; checkInterval?: number } = {}
  ): Promise<boolean> {
    const timeout = options.timeout || 5000;
    const checkInterval = options.checkInterval || 200;
    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
      const info = await this.checkElement(page, selector);
      
      if (info.isVisible && info.isClickable) {
        return true;
      }

      await page.waitForTimeout(checkInterval);
    }

    return false;
  }

  /**
   * Получает список элементов, которые перекрывают целевой элемент
   */
  public async getCoveringElements(page: Page, targetSelector: string): Promise<string[]> {
    return await page.evaluate((selector) => {
      const element = document.querySelector(selector);
      if (!element) return [];

      const rect = element.getBoundingClientRect();
      const coveringElements = new Set<string>();

      // Проверяем несколько точек
      const points = [
        { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        { x: rect.left + 5, y: rect.top + 5 },
        { x: rect.right - 5, y: rect.top + 5 },
        { x: rect.left + 5, y: rect.bottom - 5 },
        { x: rect.right - 5, y: rect.bottom - 5 }
      ];

      for (const point of points) {
        if (point.x >= 0 && point.y >= 0 && 
            point.x <= window.innerWidth && point.y <= window.innerHeight) {
          
          const topElement = document.elementFromPoint(point.x, point.y);
          
          if (topElement && topElement !== element && 
              !element.contains(topElement) && !topElement.contains(element)) {
            
            // Генерируем селектор
            let sel = '';
            if (topElement.id) {
              sel = `#${topElement.id}`;
            } else {
              const className = topElement.className;
              if (className && typeof className === 'string') {
                const classes = className.split(/\s+/).filter(Boolean);
                if (classes.length > 0) {
                  sel = `.${classes[0]}`;
                }
              }
            }
            
            if (!sel) {
              sel = topElement.tagName.toLowerCase();
            }
            
            coveringElements.add(sel);
          }
        }
      }

      return Array.from(coveringElements);
    }, targetSelector);
  }
}
