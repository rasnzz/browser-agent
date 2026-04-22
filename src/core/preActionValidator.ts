import { Page } from "playwright";
import { PageElementDescriptor } from "../core/types.js";

/**
 * Результат валидации элемента
 */
export interface ValidationResult {
  valid: boolean;
  issues: string[];
  warnings: string[];
  suggestions: string[];
  confidence: number; // 0-1, насколько уверены что действие сработает
}

/**
 * Pre-Action Validator - проверяет элементы перед выполнением действий
 * Предотвращает ошибки до их возникновения
 */
export class PreActionValidator {
  /**
   * Валидирует элемент перед кликом
   */
  public async validateClick(
    page: Page,
    element: PageElementDescriptor,
    selector: string
  ): Promise<ValidationResult> {
    const issues: string[] = [];
    const warnings: string[] = [];
    const suggestions: string[] = [];
    let confidence = 1.0;

    // 1. Проверяем что элемент существует
    const exists = await page.locator(selector).count();
    if (exists === 0) {
      issues.push("Элемент не найден на странице");
      return { valid: false, issues, warnings, suggestions, confidence: 0 };
    }

    // 2. Проверяем видимость
    const isVisible = await page.locator(selector).isVisible().catch(() => false);
    if (!isVisible) {
      issues.push("Элемент не видим");
      suggestions.push("Попробуйте прокрутить страницу к элементу");
      confidence -= 0.5;
    }

    // 3. Проверяем что элемент не disabled
    if (element.disabled) {
      issues.push("Элемент отключен (disabled)");
      suggestions.push("Выберите другой элемент");
      return { valid: false, issues, warnings, suggestions, confidence: 0 };
    }

    // 4. Проверяем что элемент кликабелен
    const clickability = await this.checkClickability(page, selector);
    if (!clickability.clickable) {
      issues.push(`Элемент не кликабелен: ${clickability.reason}`);
      confidence -= 0.3;
      
      if (clickability.reason.includes('covered')) {
        suggestions.push("Попробуйте закрыть перекрывающий попап");
      }
    }

    // 5. Проверяем что элемент в viewport
    const inViewport = await this.isInViewport(page, selector);
    if (!inViewport) {
      warnings.push("Элемент вне видимой области");
      suggestions.push("Рекомендуется прокрутить к элементу");
      confidence -= 0.1;
    }

    // 6. Проверяем z-index и перекрытие
    const zIndexInfo = await this.checkZIndex(page, selector);
    if (zIndexInfo.covered) {
      warnings.push(`Элемент может быть перекрыт (z-index: ${zIndexInfo.zIndex}, top element z-index: ${zIndexInfo.topZIndex})`);
      confidence -= 0.2;
    }

    // 7. Проверяем размер элемента
    const size = await this.getElementSize(page, selector);
    if (size.width < 10 || size.height < 10) {
      warnings.push(`Элемент очень маленький (${size.width}x${size.height}px)`);
      confidence -= 0.1;
    }

    const valid = issues.length === 0;
    return { valid, issues, warnings, suggestions, confidence: Math.max(0, confidence) };
  }

  /**
   * Валидирует элемент перед вводом текста
   */
  public async validateType(
    page: Page,
    element: PageElementDescriptor,
    selector: string,
    text: string
  ): Promise<ValidationResult> {
    const issues: string[] = [];
    const warnings: string[] = [];
    const suggestions: string[] = [];
    let confidence = 1.0;

    // 1. Проверяем что элемент существует
    const exists = await page.locator(selector).count();
    if (exists === 0) {
      issues.push("Элемент не найден на странице");
      return { valid: false, issues, warnings, suggestions, confidence: 0 };
    }

    // 2. Проверяем что это поле ввода
    const isInputField = ['input', 'textarea'].includes(element.tag) || 
                         ['textbox', 'combobox', 'searchbox'].includes(element.role);
    if (!isInputField) {
      issues.push(`Элемент не является полем ввода (tag: ${element.tag}, role: ${element.role})`);
      return { valid: false, issues, warnings, suggestions, confidence: 0 };
    }

    // 3. Проверяем что элемент не disabled
    if (element.disabled) {
      issues.push("Поле ввода отключено (disabled)");
      return { valid: false, issues, warnings, suggestions, confidence: 0 };
    }

    // 4. Проверяем видимость
    const isVisible = await page.locator(selector).isVisible().catch(() => false);
    if (!isVisible) {
      issues.push("Поле ввода не видимо");
      confidence -= 0.5;
    }

    // 5. Проверяем что поле доступно для редактирования
    const isEditable = await page.locator(selector).isEditable().catch(() => false);
    if (!isEditable) {
      issues.push("Поле недоступно для редактирования");
      suggestions.push("Попробуйте сначала кликнуть на поле");
      confidence -= 0.3;
    }

    // 6. Проверяем тип input
    if (element.inputType && ['submit', 'button', 'checkbox', 'radio', 'file'].includes(element.inputType)) {
      warnings.push(`Тип поля (${element.inputType}) может не поддерживать ввод текста`);
      confidence -= 0.2;
    }

    // 7. Проверяем длину текста
    if (text.length > 1000) {
      warnings.push(`Очень длинный текст (${text.length} символов)`);
      suggestions.push("Рассмотрите возможность сокращения текста");
    }

    // 8. Проверяем placeholder для подсказок
    if (element.placeholder) {
      const placeholderLower = element.placeholder.toLowerCase();
      if (placeholderLower.includes('email') && !text.includes('@')) {
        warnings.push("Поле ожидает email, но текст не содержит @");
        confidence -= 0.1;
      }
      if (placeholderLower.includes('phone') && !/\d{5,}/.test(text)) {
        warnings.push("Поле ожидает телефон, но текст не похож на номер");
        confidence -= 0.1;
      }
    }

    const valid = issues.length === 0;
    return { valid, issues, warnings, suggestions, confidence: Math.max(0, confidence) };
  }

  /**
   * Валидирует навигацию
   */
  public async validateNavigate(url: string, currentUrl: string): Promise<ValidationResult> {
    const issues: string[] = [];
    const warnings: string[] = [];
    const suggestions: string[] = [];
    let confidence = 1.0;

    // 1. Проверяем формат URL
    try {
      new URL(url);
    } catch {
      issues.push("Невалидный URL");
      return { valid: false, issues, warnings, suggestions, confidence: 0 };
    }

    // 2. Проверяем что URL отличается от текущего
    if (url === currentUrl) {
      warnings.push("URL совпадает с текущим");
      suggestions.push("Возможно, нужно обновить страницу или выбрать другой URL");
      confidence -= 0.2;
    }

    // 3. Проверяем протокол
    const urlObj = new URL(url);
    if (!['http:', 'https:'].includes(urlObj.protocol)) {
      issues.push(`Неподдерживаемый протокол: ${urlObj.protocol}`);
      return { valid: false, issues, warnings, suggestions, confidence: 0 };
    }

    // 4. Предупреждаем о внешних доменах
    try {
      const currentDomain = new URL(currentUrl).hostname;
      const targetDomain = urlObj.hostname;
      
      if (currentDomain !== targetDomain) {
        warnings.push(`Переход на другой домен: ${currentDomain} → ${targetDomain}`);
        confidence -= 0.1;
      }
    } catch {
      // Игнорируем если не можем распарсить текущий URL
    }

    const valid = issues.length === 0;
    return { valid, issues, warnings, suggestions, confidence: Math.max(0, confidence) };
  }

  /**
   * Проверяет кликабельность элемента
   */
  private async checkClickability(page: Page, selector: string): Promise<{
    clickable: boolean;
    reason: string;
  }> {
    try {
      const result = await page.evaluate((sel) => {
        const element = document.querySelector(sel);
        if (!element) return { clickable: false, reason: 'element not found' };

        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
          return { clickable: false, reason: 'zero size' };
        }

        // Проверяем что элемент не перекрыт
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const topElement = document.elementFromPoint(centerX, centerY);

        if (topElement !== element && !element.contains(topElement)) {
          return { clickable: false, reason: 'covered by another element' };
        }

        // Проверяем pointer-events
        const style = window.getComputedStyle(element);
        if (style.pointerEvents === 'none') {
          return { clickable: false, reason: 'pointer-events: none' };
        }

        return { clickable: true, reason: 'ok' };
      }, selector);

      return result;
    } catch (error) {
      return { clickable: false, reason: `evaluation error: ${error}` };
    }
  }

  /**
   * Проверяет находится ли элемент в viewport
   */
  private async isInViewport(page: Page, selector: string): Promise<boolean> {
    try {
      return await page.evaluate((sel) => {
        const element = document.querySelector(sel);
        if (!element) return false;

        const rect = element.getBoundingClientRect();
        return (
          rect.top >= 0 &&
          rect.left >= 0 &&
          rect.bottom <= window.innerHeight &&
          rect.right <= window.innerWidth
        );
      }, selector);
    } catch {
      return false;
    }
  }

  /**
   * Проверяет z-index и перекрытие
   */
  private async checkZIndex(page: Page, selector: string): Promise<{
    zIndex: number;
    topZIndex: number;
    covered: boolean;
  }> {
    try {
      return await page.evaluate((sel) => {
        const element = document.querySelector(sel);
        if (!element) return { zIndex: 0, topZIndex: 0, covered: false };

        const style = window.getComputedStyle(element);
        const zIndex = parseInt(style.zIndex) || 0;

        const rect = element.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const topElement = document.elementFromPoint(centerX, centerY);

        if (topElement && topElement !== element && !element.contains(topElement)) {
          const topStyle = window.getComputedStyle(topElement);
          const topZIndex = parseInt(topStyle.zIndex) || 0;
          return { zIndex, topZIndex, covered: topZIndex > zIndex };
        }

        return { zIndex, topZIndex: 0, covered: false };
      }, selector);
    } catch {
      return { zIndex: 0, topZIndex: 0, covered: false };
    }
  }

  /**
   * Получает размер элемента
   */
  private async getElementSize(page: Page, selector: string): Promise<{
    width: number;
    height: number;
  }> {
    try {
      return await page.evaluate((sel) => {
        const element = document.querySelector(sel);
        if (!element) return { width: 0, height: 0 };

        const rect = element.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      }, selector);
    } catch {
      return { width: 0, height: 0 };
    }
  }
}
