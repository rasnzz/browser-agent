import { SiteMemory, SiteKnowledge, PageKnowledge } from "./site-memory.js";
import { AgentHistoryItem, PageSnapshot } from "../core/types.js";

/**
 * Обучение на основе действий агента
 */
export class SiteLearner {
  private memory: SiteMemory;

  constructor(memory: SiteMemory) {
    this.memory = memory;
  }

  /**
   * Обучается на основе успешного действия
   */
  public learnFromSuccess(
    url: string,
    action: { name: string; args: Record<string, unknown> },
    snapshot: PageSnapshot,
    result: string
  ): void {
    const domain = this.extractDomain(url);
    let siteKnowledge = this.memory.loadSiteKnowledge(url);

    if (!siteKnowledge) {
      siteKnowledge = this.memory.createSiteKnowledge(url, this.guessSiteName(domain));
    }

    const pageType = this.detectPageType(url, snapshot);
    this.memory.updatePageKnowledge(siteKnowledge, url, pageType, {});

    const page = this.memory.findPageKnowledge(siteKnowledge, url);
    if (!page) return;

    // Обучаемся на основе типа действия
    switch (action.name) {
      case "click":
        this.learnFromClick(page, action, snapshot, true);
        break;
      case "type":
        this.learnFromType(page, action, snapshot, true);
        break;
      case "navigate":
        this.learnFromNavigate(siteKnowledge, page, action, true);
        break;
    }

    // Обучаемся на структуре страницы
    this.learnPageStructure(siteKnowledge, page, snapshot);

    this.memory.saveSiteKnowledge(siteKnowledge);
  }

  /**
   * Обучается на основе неудачного действия
   */
  public learnFromFailure(
    url: string,
    action: { name: string; args: Record<string, unknown> },
    snapshot: PageSnapshot,
    error: string
  ): void {
    const siteKnowledge = this.memory.loadSiteKnowledge(url);
    if (!siteKnowledge) return;

    const page = this.memory.findPageKnowledge(siteKnowledge, url);
    if (!page) return;

    // Помечаем элемент как неудачный
    switch (action.name) {
      case "click":
        this.learnFromClick(page, action, snapshot, false);
        break;
      case "type":
        this.learnFromType(page, action, snapshot, false);
        break;
    }

    this.memory.saveSiteKnowledge(siteKnowledge);
  }

  /**
   * Обучается из клика
   */
  private learnFromClick(
    page: PageKnowledge,
    action: { name: string; args: Record<string, unknown> },
    snapshot: PageSnapshot,
    success: boolean
  ): void {
    const elementId = String(action.args.elementId || "");
    const element = snapshot.elements.find(e => e.id === elementId);

    if (!element) return;

    // Определяем роль элемента по тексту и контексту
    const role = this.detectElementRole(element);
    const description = this.buildElementDescription(element);

    // Создаем селектор
    const selector = this.buildStableSelector(element);

    this.memory.addElementKnowledge(page, selector, role, description, success);

    // Если это кнопка добавления в корзину - запоминаем паттерн
    if (role === "add_to_cart" && success) {
      this.learnCommonPattern(page, "addToCartButton", selector);
    }
  }

  /**
   * Обучается из ввода текста
   */
  private learnFromType(
    page: PageKnowledge,
    action: { name: string; args: Record<string, unknown> },
    snapshot: PageSnapshot,
    success: boolean
  ): void {
    const elementId = String(action.args.elementId || "");
    const element = snapshot.elements.find(e => e.id === elementId);

    if (!element) return;

    const role = this.detectElementRole(element);
    const description = this.buildElementDescription(element);
    const selector = this.buildStableSelector(element);

    this.memory.addElementKnowledge(page, selector, role, description, success);

    // Если это поле поиска - запоминаем
    if (role === "search" && success) {
      this.learnCommonPattern(page, "searchField", selector);
    }
  }

  /**
   * Обучается из навигации
   */
  private learnFromNavigate(
    siteKnowledge: SiteKnowledge,
    page: PageKnowledge,
    action: { name: string; args: Record<string, unknown> },
    success: boolean
  ): void {
    const targetUrl = String(action.args.url || "");

    // Определяем куда перешли по содержимому страницы (без хардкода URL)
    // Навигационные пути будут определяться динамически при анализе страницы
  }

  /**
   * Обучается структуре страницы
   */
  private learnPageStructure(
    siteKnowledge: SiteKnowledge,
    page: PageKnowledge,
    snapshot: PageSnapshot
  ): void {
    // Определяем UI фреймворк по классам
    if (!siteKnowledge.uiFramework) {
      siteKnowledge.uiFramework = this.detectUIFramework(snapshot);
    }

    // Определяем CSS фреймворк
    if (!siteKnowledge.cssFramework) {
      siteKnowledge.cssFramework = this.detectCSSFramework(snapshot);
    }

    // Ищем общие паттерны
    this.detectCommonPatterns(siteKnowledge, snapshot);
  }

  /**
   * Определяет роль элемента
   */
  private detectElementRole(element: {
    tag: string;
    role: string;
    text: string;
    ariaLabel: string;
    placeholder: string;
    inputType?: string;
  }): string {
    const text = `${element.text} ${element.ariaLabel} ${element.placeholder}`.toLowerCase();

    // Поиск
    if (
      element.inputType === "search" ||
      text.includes("поиск") ||
      text.includes("search") ||
      element.role === "searchbox"
    ) {
      return "search";
    }

    // Добавление в корзину
    if (
      text.includes("в корзину") ||
      text.includes("add to cart") ||
      text.includes("добавить") ||
      text.includes("add") ||
      text.includes("купить") ||
      text.includes("buy")
    ) {
      return "add_to_cart";
    }

    // Оформление заказа
    if (
      text.includes("оформить") ||
      text.includes("checkout") ||
      text.includes("заказ") ||
      text.includes("order")
    ) {
      return "checkout";
    }

    // Корзина
    if (text.includes("корзина") || text.includes("cart") || text.includes("basket")) {
      return "cart";
    }

    // Меню/категории
    if (text.includes("меню") || text.includes("menu") || text.includes("категор") || text.includes("category")) {
      return "menu";
    }

    // Цена
    if (text.match(/\d+.*₽/) || text.match(/\d+.*руб/)) {
      return "price";
    }

    // Название товара
    if (element.tag === "h1" || element.tag === "h2") {
      return "product_title";
    }

    // Кнопка по умолчанию
    if (element.tag === "button" || element.role === "button") {
      return "button";
    }

    // Ссылка
    if (element.tag === "a") {
      return "link";
    }

    return "unknown";
  }

  /**
   * Создает описание элемента
   */
  private buildElementDescription(element: {
    tag: string;
    text: string;
    ariaLabel: string;
    placeholder: string;
  }): string {
    const parts: string[] = [];

    if (element.text) parts.push(`text: "${element.text.substring(0, 50)}"`);
    if (element.ariaLabel) parts.push(`aria: "${element.ariaLabel}"`);
    if (element.placeholder) parts.push(`placeholder: "${element.placeholder}"`);

    return parts.join(", ") || `${element.tag} element`;
  }

  /**
   * Создает стабильный селектор для элемента
   */
  private buildStableSelector(element: {
    domId?: string;
    ariaLabel: string;
    placeholder: string;
    name?: string;
    tag: string;
    text: string;
  }): string {
    // Приоритет 1: ID
    if (element.domId) {
      return `#${element.domId}`;
    }

    // Приоритет 2: aria-label
    if (element.ariaLabel) {
      return `[aria-label="${element.ariaLabel}"]`;
    }

    // Приоритет 3: placeholder
    if (element.placeholder) {
      return `[placeholder="${element.placeholder}"]`;
    }

    // Приоритет 4: name
    if (element.name) {
      return `[name="${element.name}"]`;
    }

    // Приоритет 5: текст (для кнопок и ссылок)
    if (element.text && element.text.length < 50) {
      return `${element.tag}:has-text("${element.text}")`;
    }

    return element.tag;
  }

  /**
   * Запоминает общий паттерн
   */
  private learnCommonPattern(page: PageKnowledge, patternType: string, selector: string): void {
    // Эта информация будет использоваться на уровне сайта
    // Пока просто помечаем элемент
  }

  /**
   * Определяет UI фреймворк
   */
  private detectUIFramework(snapshot: PageSnapshot): string | undefined {
    const allText = snapshot.elements.map(e => e.text + " " + (e.domId || "")).join(" ");

    if (allText.includes("__next") || allText.includes("_next")) return "next.js";
    if (allText.includes("__nuxt") || allText.includes("_nuxt")) return "nuxt.js";
    if (snapshot.elements.some(e => (e.domId || "").startsWith("react-"))) return "react";
    if (snapshot.elements.some(e => (e.domId || "").includes("vue-"))) return "vue";

    return undefined;
  }

  /**
   * Определяет CSS фреймворк
   */
  private detectCSSFramework(snapshot: PageSnapshot): string | undefined {
    const hasClass = (pattern: string) =>
      snapshot.elements.some(e => {
        const className = String(e.domId || "");
        return className.toLowerCase().includes(pattern);
      });

    if (hasClass("mui") || hasClass("material")) return "material-ui";
    if (hasClass("ant-")) return "ant-design";
    if (hasClass("chakra")) return "chakra-ui";
    if (hasClass("bootstrap")) return "bootstrap";
    if (hasClass("tailwind")) return "tailwindcss";

    return undefined;
  }

  /**
   * Определяет общие паттерны на сайте
   */
  private detectCommonPatterns(siteKnowledge: SiteKnowledge, snapshot: PageSnapshot): void {
    // Ищем поля поиска
    const searchFields = snapshot.elements.filter(
      e =>
        e.inputType === "search" ||
        e.placeholder?.toLowerCase().includes("поиск") ||
        e.placeholder?.toLowerCase().includes("search")
    );

    if (searchFields.length > 0 && !siteKnowledge.commonPatterns.searchField) {
      siteKnowledge.commonPatterns.searchField = searchFields.map(e => this.buildStableSelector(e));
    }

    // Ищем кнопки добавления в корзину
    const addToCartButtons = snapshot.elements.filter(e => {
      const text = (e.text + " " + e.ariaLabel).toLowerCase();
      return text.includes("в корзину") || text.includes("add to cart") || text.includes("добавить");
    });

    if (addToCartButtons.length > 0 && !siteKnowledge.commonPatterns.addToCartButton) {
      siteKnowledge.commonPatterns.addToCartButton = addToCartButtons.map(e => this.buildStableSelector(e));
    }
  }

  /**
   * Определяет тип страницы ТОЛЬКО по содержимому (без хардкода URL)
   */
  private detectPageType(url: string, snapshot: PageSnapshot): string {
    const textExcerpt = snapshot.textExcerpt.toLowerCase();
    
    if (textExcerpt.includes('корзина') || textExcerpt.includes('cart')) return "cart";
    if (textExcerpt.includes('оформление') || textExcerpt.includes('checkout')) return "checkout";
    if (textExcerpt.includes('категория') || textExcerpt.includes('catalog')) return "category";
    if (textExcerpt.includes('поиск') || textExcerpt.includes('search')) return "search";
    if (textExcerpt.includes('ресторан') || textExcerpt.includes('restaurant') || textExcerpt.includes('shop')) return "vendor";

    // Определяем по элементам
    const hasAddToCart = snapshot.elements.some(e => {
      const text = (e.text + " " + e.ariaLabel).toLowerCase();
      return text.includes("в корзину") || text.includes("add to cart");
    });

    if (hasAddToCart) return "product";

    return "home";
  }

  /**
   * Извлекает домен из URL
   */
  private extractDomain(url: string): string {
    try {
      const parsed = new URL(url);
      return parsed.hostname;
    } catch {
      return url;
    }
  }

  /**
   * Угадывает название сайта по домену
   */
  private guessSiteName(domain: string): string {
    const parts = domain.split(".");
    if (parts.length >= 2) {
      return parts[parts.length - 2] || domain;
    }
    return domain;
  }

  /**
   * Получает подсказки для агента на основе знаний
   */
  public getHints(url: string, task: string): string[] {
    const siteKnowledge = this.memory.loadSiteKnowledge(url);
    if (!siteKnowledge) {
      return [];
    }

    const page = this.memory.findPageKnowledge(siteKnowledge, url);
    if (!page) {
      return [];
    }

    const hints: string[] = [];

    // Подсказки на основе задачи
    const taskLower = task.toLowerCase();

    if (taskLower.includes("поиск") || taskLower.includes("найди")) {
      const searchSelector = this.memory.getBestSelector(page, "search");
      if (searchSelector) {
        hints.push(`Поле поиска обычно находится по селектору: ${searchSelector}`);
      }
    }

    if (taskLower.includes("корзин") || taskLower.includes("добав")) {
      const cartSelector = this.memory.getBestSelector(page, "add_to_cart");
      if (cartSelector) {
        hints.push(`Кнопка "Добавить в корзину" обычно: ${cartSelector}`);
      }
    }

    // Подсказки о структуре
    if (siteKnowledge.uiFramework) {
      hints.push(`Сайт использует ${siteKnowledge.uiFramework}`);
    }

    if (page.navigation.toCart) {
      hints.push(`Корзина доступна по адресу: ${page.navigation.toCart}`);
    }

    return hints;
  }
}
