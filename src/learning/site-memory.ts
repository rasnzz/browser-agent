import fs from "node:fs";
import path from "node:path";

/**
 * Знание о конкретном элементе на сайте
 */
export interface ElementKnowledge {
  selector: string;
  role: string; // "search", "add_to_cart", "checkout", "menu", "category", etc.
  description: string;
  confidence: number; // 0-1, насколько уверены в этом знании
  successCount: number; // Сколько раз успешно использовали
  failureCount: number; // Сколько раз не сработало
  lastUsed: string; // ISO timestamp
  patterns: string[]; // Альтернативные селекторы/паттерны
}

/**
 * Знание о структуре страницы
 */
export interface PageKnowledge {
  url: string; // URL паттерн (например, "eda.yandex.ru/restaurant/*")
  pageType: string; // "home", "category", "product", "cart", "checkout"
  elements: ElementKnowledge[];
  navigation: {
    toCart?: string; // Как попасть в корзину
    toCheckout?: string; // Как попасть к оформлению
    toSearch?: string; // Как попасть к поиску
  };
  popups: {
    selector: string;
    type: "advertising" | "product_card" | "cart" | "auth";
    closeButton?: string;
  }[];
  lastVisited: string;
  visitCount: number;
}

/**
 * Знание о сайте в целом
 */
export interface SiteKnowledge {
  domain: string; // "eda.yandex.ru"
  name: string; // "Яндекс.Еда"
  pages: PageKnowledge[];
  commonPatterns: {
    searchField?: string[];
    addToCartButton?: string[];
    priceSelector?: string[];
    productTitle?: string[];
  };
  uiFramework?: string; // "react", "vue", "angular"
  cssFramework?: string; // "material-ui", "ant-design", "chakra-ui"
  version: number; // Версия знаний (для миграций)
  createdAt: string;
  updatedAt: string;
}

/**
 * Менеджер памяти о сайтах
 */
export class SiteMemory {
  private knowledgeDir: string;
  private cache = new Map<string, SiteKnowledge>();

  constructor(knowledgeDir: string = "knowledge/sites") {
    this.knowledgeDir = path.resolve(process.cwd(), knowledgeDir);
    this.ensureKnowledgeDir();
  }

  /**
   * Создает директорию для хранения знаний
   */
  private ensureKnowledgeDir(): void {
    if (!fs.existsSync(this.knowledgeDir)) {
      fs.mkdirSync(this.knowledgeDir, { recursive: true });
    }
  }

  /**
   * Получает путь к файлу знаний для домена
   */
  private getKnowledgeFilePath(domain: string): string {
    const safeDomain = domain.replace(/[^a-z0-9.-]/gi, "_");
    return path.join(this.knowledgeDir, `${safeDomain}.json`);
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
   * Загружает знания о сайте
   */
  public loadSiteKnowledge(url: string): SiteKnowledge | null {
    const domain = this.extractDomain(url);

    // Проверяем кэш
    if (this.cache.has(domain)) {
      return this.cache.get(domain)!;
    }

    const filePath = this.getKnowledgeFilePath(domain);

    if (!fs.existsSync(filePath)) {
      return null;
    }

    try {
      const data = fs.readFileSync(filePath, "utf-8");
      const knowledge = JSON.parse(data) as SiteKnowledge;
      this.cache.set(domain, knowledge);
      return knowledge;
    } catch (error) {
      console.error(`[SiteMemory] Ошибка загрузки знаний для ${domain}:`, error);
      return null;
    }
  }

  /**
   * Сохраняет знания о сайте
   */
  public saveSiteKnowledge(knowledge: SiteKnowledge): void {
    const filePath = this.getKnowledgeFilePath(knowledge.domain);

    knowledge.updatedAt = new Date().toISOString();
    knowledge.version = knowledge.version || 1;

    try {
      fs.writeFileSync(filePath, JSON.stringify(knowledge, null, 2), "utf-8");
      this.cache.set(knowledge.domain, knowledge);
    } catch (error) {
      console.error(`[SiteMemory] Ошибка сохранения знаний для ${knowledge.domain}:`, error);
    }
  }

  /**
   * Создает новые знания о сайте
   */
  public createSiteKnowledge(url: string, name?: string): SiteKnowledge {
    const domain = this.extractDomain(url);

    const knowledge: SiteKnowledge = {
      domain,
      name: name || domain,
      pages: [],
      commonPatterns: {},
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    return knowledge;
  }

  /**
   * Находит знания о странице по URL
   */
  public findPageKnowledge(siteKnowledge: SiteKnowledge, url: string): PageKnowledge | null {
    // Нормализуем URL (убираем query params и hash)
    const normalizedUrl = this.normalizeUrl(url);

    // Ищем точное совпадение
    let page = siteKnowledge.pages.find(p => this.normalizeUrl(p.url) === normalizedUrl);

    if (page) {
      return page;
    }

    // Ищем по паттерну (например, /restaurant/* для /restaurant/123)
    page = siteKnowledge.pages.find(p => this.matchesPattern(normalizedUrl, p.url));

    return page || null;
  }

  /**
   * Добавляет или обновляет знания о странице
   */
  public updatePageKnowledge(
    siteKnowledge: SiteKnowledge,
    url: string,
    pageType: string,
    updates: Partial<PageKnowledge>
  ): void {
    const normalizedUrl = this.normalizeUrl(url);
    let page = this.findPageKnowledge(siteKnowledge, url);

    if (!page) {
      // Создаем новую страницу
      page = {
        url: normalizedUrl,
        pageType,
        elements: [],
        navigation: {},
        popups: [],
        lastVisited: new Date().toISOString(),
        visitCount: 1
      };
      siteKnowledge.pages.push(page);
    } else {
      // Обновляем существующую
      page.lastVisited = new Date().toISOString();
      page.visitCount += 1;
    }

    // Применяем обновления
    Object.assign(page, updates);
  }

  /**
   * Добавляет знание об элементе
   */
  public addElementKnowledge(
    page: PageKnowledge,
    selector: string,
    role: string,
    description: string,
    success: boolean = true
  ): void {
    let element = page.elements.find(e => e.selector === selector || e.role === role);

    if (!element) {
      element = {
        selector,
        role,
        description,
        confidence: success ? 0.7 : 0.3,
        successCount: success ? 1 : 0,
        failureCount: success ? 0 : 1,
        lastUsed: new Date().toISOString(),
        patterns: [selector]
      };
      page.elements.push(element);
    } else {
      // Обновляем существующий элемент
      if (success) {
        element.successCount += 1;
        element.confidence = Math.min(1, element.confidence + 0.1);
      } else {
        element.failureCount += 1;
        element.confidence = Math.max(0, element.confidence - 0.1);
      }
      element.lastUsed = new Date().toISOString();

      // Добавляем новый паттерн если его еще нет
      if (!element.patterns.includes(selector)) {
        element.patterns.push(selector);
      }
    }
  }

  /**
   * Получает лучший селектор для роли
   */
  public getBestSelector(page: PageKnowledge, role: string): string | null {
    const elements = page.elements
      .filter(e => e.role === role)
      .sort((a, b) => b.confidence - a.confidence);

    return elements[0]?.selector || null;
  }

  /**
   * Получает все известные селекторы для роли
   */
  public getAllSelectors(page: PageKnowledge, role: string): string[] {
    const elements = page.elements.filter(e => e.role === role);
    const selectors: string[] = [];

    for (const element of elements) {
      selectors.push(...element.patterns);
    }

    return [...new Set(selectors)]; // Убираем дубликаты
  }

  /**
   * Нормализует URL (убирает query params и hash)
   */
  private normalizeUrl(url: string): string {
    try {
      const parsed = new URL(url);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return url.split("?")[0]?.split("#")[0] || url;
    }
  }

  /**
   * Проверяет соответствие URL паттерну
   */
  private matchesPattern(url: string, pattern: string): boolean {
    // Простая проверка с поддержкой * wildcard
    const regexPattern = pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&") // Экранируем спецсимволы
      .replace(/\*/g, ".*"); // * -> .*

    const regex = new RegExp(`^${regexPattern}$`);
    return regex.test(url);
  }

  /**
   * Получает статистику по знаниям
   */
  public getStatistics(domain: string): {
    totalPages: number;
    totalElements: number;
    avgConfidence: number;
    lastUpdated: string;
  } | null {
    const knowledge = this.loadSiteKnowledge(domain);
    if (!knowledge) {
      return null;
    }

    const totalPages = knowledge.pages.length;
    const totalElements = knowledge.pages.reduce((sum, page) => sum + page.elements.length, 0);
    const avgConfidence =
      totalElements > 0
        ? knowledge.pages.reduce((sum, page) => {
            return sum + page.elements.reduce((s, e) => s + e.confidence, 0);
          }, 0) / totalElements
        : 0;

    return {
      totalPages,
      totalElements,
      avgConfidence: Math.round(avgConfidence * 100) / 100,
      lastUpdated: knowledge.updatedAt
    };
  }

  /**
   * Очищает устаревшие знания (не использовались > 30 дней)
   */
  public cleanupOldKnowledge(domain: string, daysThreshold: number = 30): void {
    const knowledge = this.loadSiteKnowledge(domain);
    if (!knowledge) {
      return;
    }

    const threshold = Date.now() - daysThreshold * 24 * 60 * 60 * 1000;

    for (const page of knowledge.pages) {
      page.elements = page.elements.filter(element => {
        const lastUsed = new Date(element.lastUsed).getTime();
        return lastUsed > threshold;
      });
    }

    // Удаляем страницы без элементов
    knowledge.pages = knowledge.pages.filter(page => page.elements.length > 0);

    this.saveSiteKnowledge(knowledge);
  }
}
