import path from "node:path";
import fs from "node:fs";
import { chromium, BrowserContext, Locator, Page } from "playwright";
import { BrowserConfig } from "../config/types.js";
import { PageSnapshot, ToolExecutionResult } from "../core/types.js";
import { resolveSafeNavigationUrl } from "./navigationPolicy.js";
import { PopupDetector } from "./popup-detector.js";
import { PopupCloser } from "./popup-closer.js";
import { ElementVisibilityChecker } from "./element-visibility.js";
import { SmartPopupManager } from "./smart-popup-manager.js";
import { VisualDebugger } from "./visualDebugger.js";
import { AccessibilityTreeExtractor } from "./accessibilityTreeExtractor.js";
import { ModernPageExtractor } from "./modernPageExtractor.js";

interface InternalElement {
  id: string;
  selector: string;
  tag: string;
  role: string;
  text: string;
  placeholder: string;
  ariaLabel: string;
  href: string;
  rawHref: string;
  inputType: string;
  name: string;
  domId: string;
  region: "main" | "header" | "footer" | "nav" | "aside" | "unknown";
  inViewport?: boolean;
}

interface SnapshotPayload {
  url: string;
  title: string;
  textExcerpt: string;
  elements: Array<{
    id: string;
    tag: string;
    role: string;
    text: string;
    placeholder: string;
    ariaLabel: string;
    href: string;
    rawHref: string;
    value: string;
    disabled: boolean;
    inputType: string;
    name: string;
    domId: string;
    region: "main" | "header" | "footer" | "nav" | "aside" | "unknown";
    inViewport: boolean;
    zIndex: number;
    position: string;
    isOverlay: boolean;
    boundingBox: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    isClickable: boolean;
    isCoveredByOther: boolean;
    selector: string;
  }>;
}

export class BrowserRuntime {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private elementMap = new Map<string, InternalElement>();
  private popupDetector = new PopupDetector();
  private popupCloser = new PopupCloser();
  private visibilityChecker = new ElementVisibilityChecker();
  private smartPopupManager = new SmartPopupManager();
  private visualDebugger = new VisualDebugger();
  private a11yExtractor = new AccessibilityTreeExtractor();
  private modernExtractor = new ModernPageExtractor();
  private currentTask: string = "";
  private useA11yTree: boolean = false; // Флаг для использования A11y Tree
  private useModernExtractor: boolean = true; // НОВОЕ: Используем современный экстрактор по умолчанию
  private useLegacyFallback: boolean = false; // НОВОЕ: Отключаем Legacy fallback для тестирования

  public constructor(private readonly config: BrowserConfig) {
    // Включаем/выключаем визуальную отладку из конфига
    if ((config as any).visualDebug === false) {
      this.visualDebugger.disable();
    }
    
    // НОВОЕ: Включаем Accessibility Tree если указано в конфиге
    if ((config as any).useAccessibilityTree === true) {
      this.useA11yTree = true;
      // console.log('[BrowserRuntime] Accessibility Tree mode enabled');
    }
  }

  /**
   * Устанавливает текущую задачу для контекстного управления попапами
   */
  public setCurrentTask(task: string): void {
    this.currentTask = task;
  }
  private async fullPageScan(page: Page): Promise<void> {
    try {
      // Получаем высоту страницы
      const pageHeight = await page.evaluate(() => document.body.scrollHeight);
      const viewportHeight = await page.evaluate(() => window.innerHeight);
      
      // Если страница помещается в один экран - не скроллим
      if (pageHeight <= viewportHeight * 1.2) {
        return;
      }
      
      // Скроллим вниз небольшими шагами для загрузки lazy-loaded контента
      const scrollStep = Math.floor(viewportHeight * 0.8);
      let currentPosition = 0;
      
      while (currentPosition < pageHeight) {
        await page.evaluate((y) => window.scrollTo(0, y), currentPosition);
        await page.waitForTimeout(200); // Даем время на загрузку контента
        currentPosition += scrollStep;
        
        // Проверяем не изменилась ли высота (динамический контент)
        const newHeight = await page.evaluate(() => document.body.scrollHeight);
        if (newHeight > pageHeight) {
          // Страница выросла, продолжаем
          break;
        }
      }
      
      // Возвращаемся наверх
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(300);
    } catch (_error) {
      // Ignore scanning errors
    }
  }

  /**
   * Определяет является ли попап рекламным/блокирующим (не целевым)
   */
  private isAdvertisingPopup(element: Element): boolean {
    const text = (element.textContent || '').toLowerCase();
    const className = (element.className || '').toLowerCase();
    
    // Ключевые слова рекламных попапов
    const adKeywords = [
      'cookie', 'gdpr', 'privacy', 'consent', 'согласие',
      'подписка', 'subscribe', 'newsletter', 'рассылка',
      'скидка', 'discount', 'промокод', 'promo',
      'уведомления', 'notification', 'push',
      'геолокация', 'location', 'местоположение',
      'реклама', 'advertisement', 'banner'
    ];
    
    // Проверяем текст и классы
    for (const keyword of adKeywords) {
      if (text.includes(keyword) || className.includes(keyword)) {
        return true;
      }
    }
    
    // Проверяем data-атрибуты
    const dataAttrs = ['data-testid', 'data-qa', 'data-test', 'data-cy'];
    for (const attr of dataAttrs) {
      const value = (element.getAttribute(attr) || '').toLowerCase();
      for (const keyword of adKeywords) {
        if (value.includes(keyword)) {
          return true;
        }
      }
    }
    
    return false;
  }

  /**
   * Ищет кнопку закрытия в рекламном попапе
   */
  private async findCloseButtonInPopup(page: Page, popupElement: Element): Promise<string | null> {
    try {
      // Ключевые слова для кнопок закрытия
      const closeKeywords = [
        '✕', '×', '✖', 'close', 'закрыть', 'dismiss', 'отклонить',
        'no thanks', 'нет спасибо', 'later', 'позже', 'skip', 'пропустить'
      ];
      
      // Ищем кнопки внутри попапа
      const buttons = await page.evaluate((keywords) => {
        const allButtons = document.querySelectorAll('button, [role="button"], a[class*="close"], [class*="dismiss"]');
        const results: Array<{selector: string, text: string, ariaLabel: string}> = [];
        
        for (const btn of allButtons) {
          const text = (btn.textContent || '').toLowerCase().trim();
          const ariaLabel = (btn.getAttribute('aria-label') || '').toLowerCase();
          const className = (btn.className || '').toLowerCase();
          
          // Проверяем совпадение с ключевыми словами
          for (const keyword of keywords) {
            if (text.includes(keyword) || ariaLabel.includes(keyword) || className.includes(keyword)) {
              // Создаем селектор
              let selector = '';
              if (btn.id) {
                selector = `#${btn.id}`;
              } else if (btn.getAttribute('aria-label')) {
                selector = `[aria-label="${btn.getAttribute('aria-label')}"]`;
              } else {
                selector = btn.tagName.toLowerCase();
              }
              
              results.push({
                selector,
                text,
                ariaLabel
              });
              break;
            }
          }
        }
        
        return results;
      }, closeKeywords);
      
      if (!buttons || buttons.length === 0) {
        return null;
      }
      
      return buttons[0]?.selector || null;
    } catch {
      return null;
    }
  }

  /**
   * Генерирует универсальный селектор для поиска попапов
   * ИСПРАВЛЕНО: Более строгий селектор, только реальные попапы
   */
  private getPopupSelector(onlyVisible: boolean = false): string {
    const visibility = onlyVisible ? ':visible' : '';
    
    // Только строгие селекторы для реальных попапов
    const selectors = [
      `dialog${visibility}`,
      `[role="dialog"]${visibility}`,
      `[role="alertdialog"]${visibility}`,
      // Только элементы с высоким z-index (реальные попапы)
      `[class*="modal"][style*="z-index"]${visibility}`,
      `[class*="Modal"][style*="z-index"]${visibility}`,
      `[class*="popup"][style*="z-index"]${visibility}`,
      `[class*="Popup"][style*="z-index"]${visibility}`,
      `[class*="dialog"][style*="z-index"]${visibility}`,
      `[class*="Dialog"][style*="z-index"]${visibility}`,
    ];
    
    return selectors.join(', ');
  }

  /**
   * Генерирует селектор для поиска кнопок внутри попапов
   */
  private getPopupButtonSelector(): string {
    const classPatterns = [
      'modal', 'Modal', 'popup', 'Popup', 'dialog', 'Dialog',
      'FullCard', 'ProductCard', 'UiKit', 'uikit', 'UIKit'
    ];
    
    const selectors = [
      'dialog button:visible',
      '[role="dialog"] button:visible',
      ...classPatterns.map(pattern => `[class*="${pattern}"] button:visible`)
    ];
    
    return selectors.join(', ');
  }

  public async start(): Promise<void> {
    // НОВОЕ: Проверяем запущен ли уже браузер
    if (this.context && !this.context.pages().every(p => p.isClosed())) {
      // console.log('[BrowserRuntime] Browser already running, reusing context');
      // Проверяем что page еще активна
      if (!this.page || this.page.isClosed()) {
        this.page = this.context.pages()[0] || await this.context.newPage();
      }
      return;
    }
    
    // Используем persistent context для сохранения cookies, паролей и т.д.
    const userDataDir = path.resolve(process.cwd(), this.config.userDataDir);
    
    // console.log('[BrowserRuntime] Starting new browser context');
    this.context = await chromium.launchPersistentContext(userDataDir, {
      headless: this.config.headless,
      viewport: { width: 1920, height: 1080 },
      args: ["--disable-blink-features=AutomationControlled", "--start-maximized"],
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    });
    
    this.page = this.context.pages()[0] || await this.context.newPage();
    
    // Очищаем elementMap при старте новой сессии
    this.elementMap.clear();
  }

  public async stop(): Promise<void> {
    // Очищаем elementMap при остановке
    this.elementMap.clear();
    
    if (this.page) {
      await this.page.close();
      this.page = null;
    }
    if (this.context) {
      await this.context.close();
      this.context = null;
    }
  }

  public async ensurePage(): Promise<Page> {
    this.syncPageReference();

    if (!this.page) {
      await this.start();
      this.syncPageReference();
    }

    if (!this.page) {
      throw new Error("Browser page is not initialized");
    }

    return this.page;
  }

  public async getSnapshot(): Promise<PageSnapshot> {
    const page = await this.ensurePage();

    // НОВОЕ: Запускаем оба экстрактора параллельно и выбираем лучший результат
    if (this.useModernExtractor) {
      try {
        // Если Legacy fallback отключен - используем только Modern
        if (!this.useLegacyFallback) {
          // console.log('[BrowserRuntime] Using Modern extractor only (Legacy fallback disabled)');
          return await this.getSnapshotModern(page);
        }

        const [modernResult, legacyResult] = await Promise.allSettled([
          this.getSnapshotModern(page),
          this.getSnapshotLegacy(page)
        ]);

        // Получаем результаты
        const modernSnapshot = modernResult.status === 'fulfilled' ? modernResult.value : null;
        const legacySnapshot = legacyResult.status === 'fulfilled' ? legacyResult.value : null;

        // Выбираем лучший результат
        const modernCount = modernSnapshot?.elements.length || 0;
        const legacyCount = legacySnapshot?.elements.length || 0;

        // console.log(`[BrowserRuntime] Modern: ${modernCount} elements, Legacy: ${legacyCount} elements`);

        // Если Modern вернул больше элементов - используем его
        if (modernSnapshot && modernCount >= legacyCount) {
          // console.log(`[BrowserRuntime] Using Modern extractor (${modernCount} elements vs ${legacyCount})`);
          return modernSnapshot;
        }

        // Иначе используем Legacy
        if (legacySnapshot) {
          console.log(`[BrowserRuntime] Using Legacy extractor (${legacyCount} elements vs ${modernCount})`);
          return legacySnapshot;
        }

        // Если оба упали - пробуем A11y Tree
        console.warn('[BrowserRuntime] Both extractors failed, trying A11y Tree');
        if (this.useA11yTree) {
          return await this.getSnapshotFromA11yTree(page);
        }

        throw new Error('All extractors failed');
      } catch (error) {
        console.error('[BrowserRuntime] Error in dual extractor mode:', error);
        return await this.getSnapshotLegacy(page);
      }
    }

    // НОВОЕ: Если включен режим Accessibility Tree, используем его
    if (this.useA11yTree) {
      return await this.getSnapshotFromA11yTree(page);
    }

    // Иначе используем стандартный метод
    return await this.getSnapshotLegacy(page);
  }

  /**
   * НОВЫЙ МЕТОД: Получение snapshot через ModernPageExtractor
   * Простой, надежный и понятный подход
   */
  private async getSnapshotModern(page: Page): Promise<PageSnapshot> {
    // console.log('[BrowserRuntime] Using ModernPageExtractor...');
    
    try {
      const pageState = await this.modernExtractor.extractPageState(page);
      
      // Проверяем что получили достаточно элементов
      if (pageState.elements.length === 0) {
        console.warn('[BrowserRuntime] ModernExtractor returned 0 elements, falling back to legacy');
        return await this.getSnapshotLegacy(page);
      }
      
      // Конвертируем в формат PageSnapshot
      const elements = pageState.elements.map(el => ({
        id: el.id,
        tag: el.tag,
        role: el.role,
        text: el.text,
        placeholder: el.placeholder,
        ariaLabel: el.ariaLabel,
        href: el.href,
        rawHref: el.href,
        value: el.value,
        disabled: el.disabled,
        inputType: el.tag === 'input' ? 'text' : '',
        name: '',
        domId: '',
        region: el.inPopup ? 'main' as const : 'unknown' as const,
        inViewport: true,
        zIndex: el.zIndex,
        position: 'static',
        isOverlay: el.inPopup,
        boundingBox: {
          x: el.x,
          y: el.y,
          width: el.width,
          height: el.height
        },
        isClickable: el.clickable,
        isCoveredByOther: false,
        selector: el.selector
      }));
      
      // Сохраняем элементы в карту для последующего использования
      this.elementMap.clear();
      pageState.elements.forEach(el => {
        this.elementMap.set(el.id, {
          id: el.id,
          selector: el.xpath, // ИЗМЕНЕНО: используем XPath как основной селектор (самый надежный)
          tag: el.tag,
          role: el.role,
          text: el.text,
          placeholder: el.placeholder,
          ariaLabel: el.ariaLabel,
          href: el.href,
          rawHref: el.href,
          inputType: '',
          name: '',
          domId: '',
          region: el.inPopup ? 'main' : 'unknown',
          inViewport: true
        });
      });
      
      // console.log(`[ModernExtractor] Converted ${elements.length} elements, ${pageState.popupElements.length} in popup`);
      
      // TODO: Визуальное выделение элементов (требует добавления score)
      // await this.visualDebugger.highlightRankedElements(page, elements);
      
      return {
        url: pageState.url,
        title: pageState.title,
        textExcerpt: `Page: ${pageState.title}`,
        elements
      };
    } catch (error) {
      console.error('[BrowserRuntime] ModernExtractor failed:', error);
      // Fallback to legacy
      return await this.getSnapshotLegacy(page);
    }
  }

  /**
   * НОВЫЙ МЕТОД: Получение snapshot через Accessibility Tree
   * Более быстрый и точный - только интерактивные элементы
   */
  private async getSnapshotFromA11yTree(page: Page): Promise<PageSnapshot> {
    // Soft wait: enough for stable DOM without waiting full heavy asset load.
    try {
      await page.waitForLoadState(this.config.snapshotWaitUntil, { timeout: this.config.snapshotWaitTimeoutMs });
    } catch (_error) {
      // Ignore timeout and capture snapshot from current DOM state.
    }

    // Дополнительное ожидание для динамического контента
    try {
      await page.waitForTimeout(400);
    } catch (_error) {
      // Ignore
    }

    // Управление попапами
    try {
      const currentUrl = page.url();
      const decisions = await this.smartPopupManager.analyzePopups(page, this.currentTask, currentUrl);
      
      if (decisions.length > 0) {
        const result = await this.smartPopupManager.executeDecisions(page, decisions);
        
        if (result.closed > 0 || result.interacted > 0) {
          console.log(`[SmartPopupManager] Закрыто: ${result.closed}, Взаимодействие: ${result.interacted}, Игнорировано: ${result.ignored}`);
          
          if (result.closed > 0) {
            await page.waitForTimeout(500);
          }
        }
      }
    } catch (error) {
      console.error('[SmartPopupManager] Error:', error);
    }

    // Дополнительное ожидание для модальных окон и popup
    try {
      // Проверяем видимые попапы/модалы (универсальный селектор)
      const visiblePopups = await page.locator(this.getPopupSelector(true)).count();
      if (visiblePopups > 0) {
        // Короткое ожидание для загрузки содержимого попапа
        await page.waitForTimeout(2000);
        
        // Дополнительная проверка: ждем пока в попапе появятся интерактивные элементы
        try {
          await page.waitForSelector(this.getPopupButtonSelector(), { timeout: 3000 });
        } catch {
          // Если кнопок нет, просто продолжаем
        }
      }
    } catch (_error) {
      // Ignore
    }

    // Извлекаем интерактивные элементы через Accessibility API
    // Передаем флаг waitForPopup если обнаружены попапы
    const hasPopup = await page.locator(this.getPopupSelector(true)).count() > 0;
    const a11yElements = await this.a11yExtractor.extractInteractiveElements(page, hasPopup);
    
    // Ранжируем элементы
    const rankedElements = this.a11yExtractor.rankElements(a11yElements);
    
    // Получаем viewport для фильтрации
    const viewport = page.viewportSize() ?? { width: 1280, height: 1100 };
    const scrollPosition = await page.evaluate(() => ({
      x: window.scrollX,
      y: window.scrollY
    }));
    
    // Фильтруем по расширенному viewport
    const filteredElements = this.a11yExtractor.filterByViewport(
      rankedElements,
      viewport,
      scrollPosition,
      200 // expansion margin
    );

    // Получаем URL и title
    const url = page.url();
    const title = await page.title();
    
    // Получаем текстовый excerpt
    const textExcerpt = await page.evaluate(() => {
      const body = document.body;
      if (!body) return "";
      const text = body.innerText || body.textContent || "";
      return text.slice(0, 2000);
    });

    // Конвертируем A11y элементы в формат PageSnapshot
    const elements = filteredElements.map((el, index) => {
      const id = `a11y-${index}`;
      
      // Сохраняем в elementMap для последующего использования
      this.elementMap.set(id, {
        id,
        selector: `[data-a11y-id="${el.backendNodeId}"]`, // Временный селектор
        tag: el.tag || el.role,
        role: el.role,
        text: el.name || "",
        placeholder: "",
        ariaLabel: el.description || "",
        href: "",
        rawHref: "",
        inputType: "",
        name: "",
        domId: "",
        region: "main",
        inViewport: el.inViewport
      });

      return {
        id,
        tag: el.tag || el.role,
        role: el.role,
        text: el.name || "",
        placeholder: "",
        ariaLabel: el.description || "",
        href: "",
        rawHref: "",
        value: el.value || "",
        disabled: false,
        inputType: el.role === "textbox" ? "text" : "",
        name: "",
        domId: "",
        region: "main" as const,
        inViewport: el.inViewport,
        zIndex: 0,
        position: "static",
        isOverlay: false,
        boundingBox: el.boundingBox || { x: 0, y: 0, width: 0, height: 0 },
        isClickable: ["button", "link"].includes(el.role),
        isCoveredByOther: false,
        selector: `[data-a11y-id="${el.backendNodeId}"]`
      };
    });

    console.log(`[A11y] Extracted ${elements.length} interactive elements (filtered from ${a11yElements.length} total)`);

    return {
      url,
      title,
      textExcerpt,
      elements
    };
  }

  /**
   * СТАРЫЙ МЕТОД: Получение snapshot через полный DOM
   * Оставлен для обратной совместимости
   */
  private async getSnapshotLegacy(page: Page): Promise<PageSnapshot> {
    // Soft wait: enough for stable DOM without waiting full heavy asset load.
    try {
      await page.waitForLoadState(this.config.snapshotWaitUntil, { timeout: this.config.snapshotWaitTimeoutMs });
    } catch (_error) {
      // Ignore timeout and capture snapshot from current DOM state.
    }

    // Дополнительное ожидание для динамического контента (React, Vue и т.д.)
    try {
      await page.waitForTimeout(400);
    } catch (_error) {
      // Ignore
    }

    // ОТКЛЮЧЕНО: Полное сканирование страницы замедляет работу и ломает попапы
    // Если нужно - агент сам может использовать действие scroll
    // try {
    //   await this.fullPageScan(page);
    // } catch (_error) {
    //   // Ignore scanning errors
    // }

    // НОВОЕ: Интеллектуальное управление попапами с контекстом задачи
    try {
      const currentUrl = page.url();
      const decisions = await this.smartPopupManager.analyzePopups(page, this.currentTask, currentUrl);
      
      if (decisions.length > 0) {
        const result = await this.smartPopupManager.executeDecisions(page, decisions);
        
        if (result.closed > 0 || result.interacted > 0) {
          // Логируем результаты
          console.log(`[SmartPopupManager] Закрыто: ${result.closed}, Взаимодействие: ${result.interacted}, Игнорировано: ${result.ignored}`);
          
          // Даем время на закрытие попапов
          if (result.closed > 0) {
            await page.waitForTimeout(500);
          }
        }
      }
    } catch (error) {
      // Не прерываем выполнение, продолжаем работу
      console.error('[SmartPopupManager] Error:', error);
    }

    // Дополнительное ожидание для модальных окон и popup
    try {
      // Проверяем видимые попапы/модалы (универсальный селектор)
      const visiblePopups = await page.locator(this.getPopupSelector(true)).count();
      console.log(`[BrowserRuntime] Detected ${visiblePopups} visible popups`);
      
      if (visiblePopups > 0) {
        // Короткое ожидание для загрузки содержимого попапа
        console.log(`[BrowserRuntime] Waiting 2000ms for popup content...`);
        await page.waitForTimeout(2000);
        
        // Дополнительная проверка: ждем пока в попапе появятся интерактивные элементы
        try {
          await page.waitForSelector(this.getPopupButtonSelector(), { timeout: 3000 });
          console.log(`[BrowserRuntime] Popup buttons found`);
        } catch {
          console.log(`[BrowserRuntime] No popup buttons found after timeout`);
        }
      }
    } catch (_error) {
      console.error('[BrowserRuntime] Error checking popups:', _error);
    }

    // КРИТИЧНО: Дополнительное ожидание для React/Vue рендеринга
    // Даже если попап найден, его содержимое может рендериться асинхронно
    console.log(`[BrowserRuntime] Waiting additional 3000ms for React/Vue rendering...`);
    await page.waitForTimeout(3000);

    console.log(`[BrowserRuntime] Starting page.evaluate to extract elements...`);
    let payload: SnapshotPayload;
    try {
      payload = await page.evaluate(
      ({
        maxElements,
        textExcerptLength,
        includeInputs,
        includeButtons,
        includeLinks,
        includeHeadings,
        onlyViewportElements,
        viewportMarginPx
      }) => {
        // Fix for tsx/esbuild injecting __name which is not defined in the browser
        const _anyWin = window as any;
        if (typeof _anyWin.__name === "undefined") {
          _anyWin.__name = (f: any) => f;
        }

        function toSelector(element: Element): string {
          function escapeAttr(value: string): string {
            return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
          }

          const html = element as HTMLElement;
          
          // ПРИОРИТЕТ 1: data-qa, data-testid и другие data-атрибуты (самые надежные)
          const dataQa = element.getAttribute("data-qa") ?? "";
          if (dataQa.trim().length > 0) {
            return `${element.tagName.toLowerCase()}[data-qa="${escapeAttr(dataQa)}"]`;
          }
          
          const dataTestId = element.getAttribute("data-testid") ?? "";
          if (dataTestId.trim().length > 0) {
            return `${element.tagName.toLowerCase()}[data-testid="${escapeAttr(dataTestId)}"]`;
          }
          
          const dataTest = element.getAttribute("data-test") ?? "";
          if (dataTest.trim().length > 0) {
            return `${element.tagName.toLowerCase()}[data-test="${escapeAttr(dataTest)}"]`;
          }
          
          // ПРИОРИТЕТ 2: ID (но только если не динамический)
          if (html.id && !html.id.match(/^[:\d]/)) {
            return `#${CSS.escape(html.id)}`;
          }

          // ПРИОРИТЕТ 3: aria-label (очень надежный для кнопок)
          const ariaLabel = element.getAttribute("aria-label") ?? "";
          if (ariaLabel.trim().length > 0) {
            return `${element.tagName.toLowerCase()}[aria-label="${escapeAttr(ariaLabel)}"]`;
          }

          // ПРИОРИТЕТ 4: name для input
          if (element instanceof HTMLInputElement) {
            const inputType = (element.type ?? "").toLowerCase();
            if (element.name) {
              if (inputType) {
                return `input[name="${escapeAttr(element.name)}"][type="${escapeAttr(inputType)}"]`;
              }
              return `input[name="${escapeAttr(element.name)}"]`;
            }
          }

          // ПРИОРИТЕТ 5: href для ссылок
          if (element instanceof HTMLAnchorElement) {
            const rawHref = element.getAttribute("href") ?? "";
            if (rawHref.trim().length > 0) {
              return `a[href="${escapeAttr(rawHref)}"]`;
            }
          }

          // ПРИОРИТЕТ 6: placeholder для input
          if ("placeholder" in html && typeof (html as HTMLInputElement).placeholder === "string") {
            const placeholder = (html as HTMLInputElement).placeholder ?? "";
            if (placeholder.trim().length > 0) {
              return `${element.tagName.toLowerCase()}[placeholder="${escapeAttr(placeholder)}"]`;
            }
          }
          
          // ПРИОРИТЕТ 7: текст кнопки (для кнопок с уникальным текстом)
          if (element.tagName.toLowerCase() === 'button') {
            const buttonText = (element.textContent ?? "").trim();
            if (buttonText.length > 0 && buttonText.length < 50) {
              // Проверяем уникальность текста на странице
              const sameTextButtons = document.querySelectorAll(`button`);
              let isUnique = true;
              let matchCount = 0;
              for (const btn of sameTextButtons) {
                if ((btn.textContent ?? "").trim() === buttonText) {
                  matchCount++;
                  if (matchCount > 1) {
                    isUnique = false;
                    break;
                  }
                }
              }
              if (isUnique) {
                return `button:has-text("${escapeAttr(buttonText)}")`;
              }
            }
          }
          
          // ПРИОРИТЕТ 8: CSS path (последний вариант)
          const parts: string[] = [];
          let cursor: Element | null = element;
          while (cursor && parts.length < 6) {
            let selector = cursor.tagName.toLowerCase();
            const parent: Element | null = cursor.parentElement;
            if (parent) {
              const siblings: Element[] = Array.from(parent.children).filter(
                (item: Element) => item.tagName === cursor?.tagName
              );
              if (siblings.length > 1) {
                const index = siblings.indexOf(cursor) + 1;
                selector += `:nth-of-type(${index})`;
              }
            }
            parts.unshift(selector);
            cursor = parent;
          }
          return parts.join(" > ");
        }

        function isVisible(element: Element): boolean {
          const style = window.getComputedStyle(element);
          if (style.visibility === "hidden" || style.display === "none") {
            return false;
          }
          
          // Проверяем opacity, но разрешаем очень малые значения (анимации)
          const opacity = parseFloat(style.opacity);
          if (opacity < 0.1) {
            return false;
          }
          
          const rect = element.getBoundingClientRect();
          // Смягчаем проверку - разрешаем элементы с минимальными размерами
          // Это важно для виртуальных списков и динамического контента
          if (rect.width <= 0 || rect.height <= 0) {
            return false;
          }
          
          // НОВОЕ: Проверка что элемент не перекрыт другими элементами
          // Если есть попап с высоким z-index, элементы за ним должны быть скрыты
          try {
            const elementZIndex = parseInt(style.zIndex) || 0;
            
            // Проверяем центральную точку элемента
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            
            // Получаем элемент в этой точке
            const topElement = document.elementFromPoint(centerX, centerY);
            
            if (topElement && topElement !== element && !element.contains(topElement)) {
              // Проверяем z-index элемента сверху
              const topStyle = window.getComputedStyle(topElement);
              const topZIndex = parseInt(topStyle.zIndex) || 0;
              
              // Если элемент сверху имеет значительно больший z-index (разница > 50)
              // и это не дочерний элемент - значит наш элемент перекрыт
              if (topZIndex - elementZIndex > 50) {
                return false;
              }
              
              // НОВОЕ: Проверяем, не является ли перекрывающий элемент попапом
              let current: Element | null = topElement;
              while (current && current !== document.body) {
                const currentClass = (current.className || '').toString().toLowerCase();
                const currentStyle = window.getComputedStyle(current);
                const currentZIndex = parseInt(currentStyle.zIndex) || 0;
                
                // Признаки попапа
                if (currentClass.includes('modal') || currentClass.includes('popup') || 
                    currentClass.includes('dialog') || currentClass.includes('overlay') ||
                    currentClass.includes('drawer') || currentClass.includes('sheet')) {
                  // Элемент перекрыт попапом
                  return false;
                }
                
                // Высокий z-index + fixed/absolute позиционирование = попап
                if (currentZIndex > 50 && (currentStyle.position === 'fixed' || currentStyle.position === 'absolute')) {
                  return false;
                }
                
                current = current.parentElement;
              }
            }
          } catch {
            // Если проверка не удалась, считаем элемент видимым
          }
          
          return true;
        }

        function isInViewport(element: Element, margin: number): boolean {
          const rect = element.getBoundingClientRect();
          return (
            rect.bottom >= -margin &&
            rect.right >= -margin &&
            rect.top <= window.innerHeight + margin &&
            rect.left <= window.innerWidth + margin
          );
        }

        function normalize(value: string): string {
          return value.replace(/\s+/g, " ").trim();
        }

        function deriveText(node: Element): string {
          const textContent = normalize(node.textContent ?? "");
          if (textContent) {
            return textContent;
          }

          // Для кнопок без текста используем aria-label или title
          const ariaLabel = normalize(node.getAttribute("aria-label") ?? "");
          if (ariaLabel) {
            return ariaLabel;
          }

          const title = normalize(node.getAttribute("title") ?? "");
          if (title) {
            return title;
          }

          if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) {
            const labelText = Array.from(node.labels ?? [])
              .map((item) => normalize(item.textContent ?? ""))
              .filter(Boolean)
              .join(" ");
            if (labelText) {
              return labelText;
            }
          }

          // Для кнопок с иконками попробуем получить текст из data-атрибутов
          const dataLabel = normalize(node.getAttribute("data-label") ?? "");
          if (dataLabel) {
            return dataLabel;
          }

          return "";
        }

        function detectRegion(node: Element): "main" | "header" | "footer" | "nav" | "aside" | "unknown" {
          // ============================================================
          // ПРИОРИТЕТ 1: Проверка на popup/modal (МАКСИМАЛЬНЫЙ ПРИОРИТЕТ)
          // ============================================================
          
          // 1.0: Проверка самого элемента на наличие popup классов
          const elementClassName = (node as HTMLElement).className || '';
          if (typeof elementClassName === 'string') {
            const lowerClass = elementClassName.toLowerCase();
            if (lowerClass.includes('modal') || lowerClass.includes('popup') || 
                lowerClass.includes('dialog') || lowerClass.includes('fullcard') ||
                lowerClass.includes('productcard') || lowerClass.includes('overlay') ||
                lowerClass.includes('uikit')) {
              return "main";
            }
          }
          
          // 1.1: Проверка по HTML тегам и ARIA ролям
          if (node.closest("dialog, [role='dialog'], [role='alertdialog'], [aria-modal='true']")) {
            return "main";
          }
          
          // 1.1.5: Проверка по data-атрибутам (часто используются в React/Vue компонентах)
          const dataAttrPatterns = [
            'data-modal', 'data-popup', 'data-dialog', 'data-overlay',
            'data-drawer', 'data-sheet', 'data-popover', 'data-tooltip',
            'data-testid', 'data-test', 'data-cy', 'data-qa'
          ];
          
          for (const attr of dataAttrPatterns) {
            const element = node.closest(`[${attr}]`);
            if (element) {
              const value = element.getAttribute(attr)?.toLowerCase() || '';
              if (value.includes('modal') || value.includes('popup') || 
                  value.includes('dialog') || value.includes('overlay') ||
                  value.includes('drawer') || value.includes('sheet') ||
                  value.includes('card') || value.includes('fullcard')) {
                return "main";
              }
            }
          }
          
          // 1.2: Проверка по классам (все возможные варианты названий popup)
          const popupClassPatterns = [
            // Modal варианты
            'modal', 'Modal', 'MODAL', 'modals', 'Modals',
            // Popup варианты
            'popup', 'Popup', 'POPUP', 'PopUp', 'popups', 'Popups',
            // Dialog варианты
            'dialog', 'Dialog', 'DIALOG', 'dialogs', 'Dialogs',
            // Overlay варианты
            'overlay', 'Overlay', 'OVERLAY', 'overlays', 'Overlays',
            // Card варианты
            'fullcard', 'FullCard', 'fullCard', 'ProductFullCard', 'ItemFullCard',
            'ProductCard', 'productcard', 'product-card', 'ProductCards',
            'ItemCard', 'itemcard', 'item-card', 'ItemCards',
            'DetailCard', 'detailcard', 'detail-card',
            'ExpandedCard', 'expandedcard', 'expanded-card',
            // Drawer варианты
            'drawer', 'Drawer', 'DRAWER', 'drawers', 'Drawers',
            'sidedrawer', 'SideDrawer', 'side-drawer',
            // Sheet варианты
            'sheet', 'Sheet', 'SHEET', 'bottomsheet', 'BottomSheet', 'bottom-sheet',
            'actionsheet', 'ActionSheet', 'action-sheet',
            // Backdrop варианты
            'backdrop', 'Backdrop', 'BACKDROP', 'backdrops', 'Backdrops',
            // Lightbox варианты
            'lightbox', 'Lightbox', 'LIGHTBOX', 'lightboxes', 'Lightboxes',
            // Tooltip варианты
            'tooltip', 'Tooltip', 'TOOLTIP', 'tooltips', 'Tooltips',
            // Popover варианты
            'popover', 'Popover', 'POPOVER', 'popovers', 'Popovers',
            // Flyout варианты
            'flyout', 'Flyout', 'FLYOUT', 'flyouts', 'Flyouts',
            // UI Kit варианты
            'UiKit', 'uikit', 'UIKit', 'ui-kit', 'UI-Kit',
            'AntD', 'antd', 'ant-', 'Ant',
            'MUI', 'mui', 'Material',
            'Chakra', 'chakra',
            // Window варианты
            'window', 'Window', 'WINDOW', 'windows', 'Windows',
            'subwindow', 'SubWindow', 'sub-window',
            // Panel варианты
            'panel', 'Panel', 'PANEL', 'panels', 'Panels',
            'sidepanel', 'SidePanel', 'side-panel',
            'slidepanel', 'SlidePanel', 'slide-panel',
            // Container варианты для попапов
            'modalContainer', 'ModalContainer', 'modal-container',
            'popupContainer', 'PopupContainer', 'popup-container',
            'dialogContainer', 'DialogContainer', 'dialog-container',
            // Специфичные для e-commerce
            'quickview', 'QuickView', 'quick-view',
            'productview', 'ProductView', 'product-view',
            'itemview', 'ItemView', 'item-view',
            'detailview', 'DetailView', 'detail-view',
            // Другие распространенные варианты
            'layer', 'Layer', 'LAYER', 'layers', 'Layers',
            'float', 'Float', 'floating', 'Floating',
            'fixed', 'Fixed', 'FIXED',
            'absolute', 'Absolute', 'ABSOLUTE',
            'fullscreen', 'FullScreen', 'full-screen', 'Fullscreen'
          ];
          
          for (const pattern of popupClassPatterns) {
            const popupElement = node.closest(`[class*='${pattern}']`);
            if (popupElement) {
              // ВАЖНО: Проверяем что это не header/nav внутри попапа
              // Если элемент внутри header/nav - он остается header/nav
              if (node.closest("header, nav, [role='navigation'], footer, aside")) {
                continue; // Пропускаем, проверим семантические регионы позже
              }
              
              // НОВОЕ: Исключаем выпадающие меню навигации (они не попапы!)
              // Проверяем размер и позицию - если элемент маленький и в углу экрана - это меню
              const rect = (popupElement as HTMLElement).getBoundingClientRect();
              const isSmallMenu = rect.width < 300 && rect.height < 500;
              const isInCorner = (rect.left < 100 || rect.right > window.innerWidth - 100) &&
                                 (rect.top < 100 || rect.bottom > window.innerHeight - 100);
              
              if (isSmallMenu && isInCorner) {
                continue; // Это меню навигации, не попап
              }
              
              return "main";
            }
          }
          
          // 1.2.5: Проверка на backdrop элементы (затемнение фона при попапе)
          // Если есть backdrop, значит есть и попап поверх него
          const hasBackdrop = document.querySelector('[class*="backdrop"]:not([style*="display: none"]), [class*="Backdrop"]:not([style*="display: none"]), [class*="overlay"]:not([style*="display: none"]), [class*="Overlay"]:not([style*="display: none"])');
          if (hasBackdrop) {
            // Проверяем, не является ли текущий элемент частью попапа поверх backdrop
            const allPopups = document.querySelectorAll('[class*="modal"], [class*="Modal"], [class*="popup"], [class*="Popup"], [class*="dialog"], [class*="Dialog"], [class*="FullCard"], [class*="ProductCard"]');
            for (const popup of allPopups) {
              if (popup.contains(node)) {
                return "main";
              }
            }
            
            // НОВОЕ: Если есть backdrop, проверяем z-index элемента
            // Элементы с высоким z-index над backdrop - это содержимое попапа
            try {
              let current: Element | null = node;
              while (current && current !== document.body) {
                const style = window.getComputedStyle(current as HTMLElement);
                const zIndex = parseInt(style.zIndex);
                // ПОНИЖЕН ПОРОГ: с 100 до 50 для лучшего обнаружения попапов
                if (!isNaN(zIndex) && zIndex > 50) {
                  return "main";
                }
                current = current.parentElement;
              }
            } catch {
              // Ignore
            }
          }
          
          // НОВОЕ: Проверка на dialog и role="dialog" (самый надежный способ)
          if (node.closest('dialog, [role="dialog"], [role="alertdialog"]')) {
            return "main";
          }
          
          // 1.3: Проверка родителей на CSS position + z-index (рекурсивно)
          let current: Element | null = node;
          let depth = 0;
          const maxDepth = 20; // Увеличиваем глубину проверки
          
          while (current && current !== document.body && depth < maxDepth) {
            try {
              const style = window.getComputedStyle(current as HTMLElement);
              const zIndex = parseInt(style.zIndex);
              const position = style.position;
              
              // Проверка 1: fixed/absolute с высоким z-index (> 50)
              // ПОНИЖЕН ПОРОГ: с 100 до 50 для лучшего обнаружения попапов
              if ((position === 'fixed' || position === 'absolute') && 
                  !isNaN(zIndex) && zIndex > 50) {
                // Дополнительная проверка: элемент должен быть центрирован или занимать значительную площадь
                const rect = (current as HTMLElement).getBoundingClientRect();
                const screenArea = window.innerWidth * window.innerHeight;
                const elementArea = rect.width * rect.height;
                
                // ПОНИЖЕН ПОРОГ: с 15% до 10% экрана
                if (elementArea > screenArea * 0.10) {
                  return "main";
                }
              }
              
              // Проверка 2: fixed/absolute с ЭКСТРЕМАЛЬНО высоким z-index (> 500)
              // ПОНИЖЕН ПОРОГ: с 999 до 500
              if ((position === 'fixed' || position === 'absolute') && 
                  !isNaN(zIndex) && zIndex > 500) {
                return "main";
              }
              
              // Проверка 3: Элемент занимает большую часть экрана И центрирован
              if (position === 'fixed' || position === 'absolute') {
                const rect = (current as HTMLElement).getBoundingClientRect();
                const screenArea = window.innerWidth * window.innerHeight;
                const elementArea = rect.width * rect.height;
                
                // Центрирование
                const centerX = rect.left + rect.width / 2;
                const centerY = rect.top + rect.height / 2;
                const viewportCenterX = window.innerWidth / 2;
                const viewportCenterY = window.innerHeight / 2;
                const xOffset = Math.abs(centerX - viewportCenterX) / window.innerWidth;
                const yOffset = Math.abs(centerY - viewportCenterY) / window.innerHeight;
                
                // Если элемент занимает > 30% экрана И центрирован (в пределах 30% от центра)
                if (elementArea > screenArea * 0.3 && xOffset < 0.3 && yOffset < 0.3) {
                  return "main";
                }
              }
              
              // Проверка 4: Элемент с backdrop-filter (часто используется для popup)
              // ТОЛЬКО если также есть высокий z-index
              if (style.backdropFilter && style.backdropFilter !== 'none' && 
                  !isNaN(zIndex) && zIndex > 50) {
                return "main";
              }
              
              // Проверка 5: Элемент с transform и ВЫСОКИМ z-index
              // Повышаем порог с 10 до 50
              if (style.transform && style.transform !== 'none' && 
                  !isNaN(zIndex) && zIndex > 50) {
                return "main";
              }
              
              // Проверка 6: Элемент с overflow и высоким z-index (скроллируемые попапы)
              // Повышаем порог с 10 до 100
              if ((style.overflow === 'auto' || style.overflow === 'scroll' || 
                   style.overflowY === 'auto' || style.overflowY === 'scroll') &&
                  (position === 'fixed' || position === 'absolute') &&
                  !isNaN(zIndex) && zIndex > 100) {
                return "main";
              }
              
              // Проверка 7: УДАЛЕНА - слишком агрессивная
              // Центрированные элементы не всегда попапы
              
              // Проверка 8: Элемент с box-shadow и ВЫСОКИМ z-index (визуально выделенные попапы)
              // Повышаем порог с 5 до 100
              if (style.boxShadow && style.boxShadow !== 'none' &&
                  (position === 'fixed' || position === 'absolute') &&
                  !isNaN(zIndex) && zIndex > 100) {
                return "main";
              }
            } catch {
              // Ignore style computation errors
            }
            
            depth++;
            current = current.parentElement;
          }
          
          // ============================================================
          // ПРИОРИТЕТ 2: Стандартные семантические регионы
          // ============================================================
          
          // ВАЖНО: Сначала проверяем header/nav/footer - они НЕ должны быть main
          // даже если имеют высокий z-index
          if (node.closest("header")) {
            return "header";
          }
          if (node.closest("nav, [role='navigation']")) {
            return "nav";
          }
          if (node.closest("footer")) {
            return "footer";
          }
          if (node.closest("aside")) {
            return "aside";
          }
          
          // Только после исключения header/nav/footer проверяем main
          if (node.closest("main, [role='main']")) {
            return "main";
          }
          
          return "unknown";
        }

        const selectors: string[] = [];
        
        // ПРИОРИТЕТ 1: Поля поиска (КРИТИЧЕСКИ ВАЖНО!)
        if (includeInputs) {
          selectors.push(
            "input[type='search']",
            "input[placeholder*='поиск' i]",
            "input[placeholder*='search' i]",
            "input[name*='search' i]",
            "input[id*='search' i]",
            "input[class*='search' i]",
            "input[aria-label*='поиск' i]",
            "input[aria-label*='search' i]",
            "[role='searchbox']"
          );
        }
        
        // ПРИОРИТЕТ 2: ВСЕ остальные поля ввода (ВАЖНО для форм!)
        if (includeInputs) {
          selectors.push(
            "input:not([type='hidden']):not([type='search']):not([type='submit']):not([type='button']):not([type='checkbox']):not([type='radio'])",
            "textarea",
            "select",
            "[contenteditable='true']",
            "[role='textbox']",
            "[role='combobox']",
            // Дополнительные селекторы для полей ввода
            "input[type='text']",
            "input[type='email']",
            "input[type='tel']",
            "input[type='number']",
            "input[type='password']",
            "input[type='url']",
            "input:not([type])", // input без type (по умолчанию text)
            // Поля с placeholder (часто это поля ввода)
            "input[placeholder]",
            "textarea[placeholder]"
          );
        }
        
        // ПРИОРИТЕТ 3: Кнопки (интерактивные элементы)
        if (includeButtons) {
          selectors.push(
            "button:not([class*='price']):not([class*='cost'])", 
            "[role='button']:not([class*='price']):not([class*='cost'])", 
            "input[type='button']", 
            "input[type='submit']",
            "button[aria-label]",
            "button[title]",
            "button[class*='add']",
            "button[class*='Add']",
            "button[class*='plus']",
            "button[class*='cart']",
            "button[class*='Cart']",
            "button[class*='buy']",
            "button[class*='basket']",
            "button[class*='order']",
            "button[class*='search']",
            "button[class*='Search']",
            "button[class*='delete']",
            "button[class*='Delete']",
            "button[class*='remove']",
            "button[class*='Remove']",
            "button[class*='spam']",
            "button[class*='Spam']",
            "button[class*='trash']",
            "button[class*='Trash']",
            "[data-auto*='add']",
            "[data-auto*='cart']",
            "[data-auto*='button']",
            "[data-auto*='search']",
            "[data-auto*='delete']",
            "[data-auto*='spam']",
            "[data-qa*='delete']",
            "[data-qa*='spam']",
            "[data-qa*='remove']",
            "[data-qa*='trash']",
            "[data-testid*='delete']",
            "[data-testid*='spam']",
            "[data-testid*='remove']",
            "[data-testid*='trash']",
            "span[role='button']:not([class*='price'])",
            "div[role='button']:not([class*='price'])",
            "[class*='Button']:not([class*='price'])",
            "[class*='add']:not([class*='price'])",
            "[class*='plus']:not([class*='price'])",
            "[class*='cart']:not([class*='price'])",
            "[class*='buy']:not([class*='price'])"
          );
        }
        
        // ПРИОРИТЕТ 4: Ссылки
        if (includeLinks) {
          selectors.push("a[href]");
        }
        
        // ПРИОРИТЕТ 5: Заголовки
        if (includeHeadings) {
          selectors.push("h1", "h2", "h3");
        }
        
        // ПРИОРИТЕТ 6: Кликабельные контейнеры (только с явными признаками интерактивности)
        selectors.push(
          "[role='article']",
          "[role='listitem']",
          "[role='option']",
          "[role='tab']",
          "[role='menuitem']",
          "[role='link']",
          "[role='row']",
          "[role='gridcell']",
          "article",
          "li[class]",
          "[onclick]",
          "[data-testid*='button']",
          "[data-testid*='link']",
          "[data-testid*='item']",
          "[data-testid*='row']",
          "[data-testid*='message']",
          "[data-testid*='mail']",
          "[data-testid*='letter']",
          "[data-qa*='item']",
          "[data-qa*='row']",
          "[data-qa*='message']",
          "[data-qa*='mail']",
          "[data-qa*='letter']",
          "[class*='card']",
          "[class*='Card']",
          "[class*='item']",
          "[class*='Item']",
          "[class*='row']",
          "[class*='Row']",
          "[class*='message']",
          "[class*='Message']",
          "[class*='mail']",
          "[class*='Mail']",
          "[class*='letter']",
          "[class*='Letter']",
          "div[class][tabindex]:not([tabindex='-1'])",
          "div[class][role='button']",
          "span[class][role='button']"
        );

        const nodes: Element[] = Array.from(document.querySelectorAll(selectors.join(",")))
          .filter((item: Element) => isVisible(item))
          .filter((item: Element) => !onlyViewportElements || isInViewport(item, viewportMarginPx));
        
        // Удаляем дубликаты (один элемент может попасть под несколько селекторов)
        const uniqueNodes = Array.from(new Set(nodes)).slice(0, maxElements);

        const elements = uniqueNodes.map((node, index) => {
          const html = node as HTMLInputElement;
          const id = `e-${index + 1}`;
          const role = node.getAttribute("role") ?? node.tagName.toLowerCase();
          const text = deriveText(node).slice(0, 160);
          const inputType = node instanceof HTMLInputElement ? (node.type ?? "").toLowerCase() : "";
          const name = typeof html.name === "string" ? html.name : "";
          const domId = typeof (node as HTMLElement).id === "string" ? (node as HTMLElement).id : "";
          const rawHref = node instanceof HTMLAnchorElement ? (node.getAttribute("href") ?? "") : "";
          const region = detectRegion(node);
          
          // НОВОЕ: Собираем метаданные о позиционировании и z-index
          let zIndex = 0;
          let position = "static";
          let isOverlay = false;
          let boundingBox = { x: 0, y: 0, width: 0, height: 0 };
          let isClickable = false;
          let isCoveredByOther = false;
          
          try {
            const style = window.getComputedStyle(node as HTMLElement);
            const parsedZIndex = parseInt(style.zIndex);
            zIndex = isNaN(parsedZIndex) ? 0 : parsedZIndex;
            position = style.position;
            
            // Получаем Bounding Box
            const rect = (node as HTMLElement).getBoundingClientRect();
            boundingBox = {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            };
            
            // Элемент считается overlay если:
            // 1. Имеет fixed/absolute позиционирование
            // 2. z-index > 100
            // 3. Занимает значительную часть экрана (> 20%)
            if ((position === 'fixed' || position === 'absolute') && zIndex > 100) {
              const screenArea = window.innerWidth * window.innerHeight;
              const elementArea = rect.width * rect.height;
              if (elementArea > screenArea * 0.2) {
                isOverlay = true;
              }
            }
            
            // НОВОЕ: Проверка кликабельности через elementFromPoint
            // Проверяем центр элемента
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            
            if (centerX >= 0 && centerY >= 0 && centerX <= window.innerWidth && centerY <= window.innerHeight) {
              const topElement = document.elementFromPoint(centerX, centerY);
              
              if (topElement) {
                // Элемент кликабелен если:
                // 1. elementFromPoint вернул сам элемент
                // 2. или вернул дочерний элемент
                // 3. или вернул родительский элемент (для inline элементов)
                if (topElement === node || node.contains(topElement) || topElement.contains(node)) {
                  isClickable = true;
                } else {
                  // Элемент перекрыт другим элементом
                  isCoveredByOther = true;
                }
              }
            }
          } catch {
            // Ignore errors
          }

          return {
            id,
            tag: node.tagName.toLowerCase(),
            role,
            text,
            placeholder: html.placeholder ?? "",
            ariaLabel: node.getAttribute("aria-label") ?? "",
            href: (node as HTMLAnchorElement).href ?? "",
            rawHref,
            value: html.value ?? "",
            disabled: Boolean((node as HTMLButtonElement).disabled),
            inputType,
            name,
            domId,
            region,
            inViewport: isInViewport(node, viewportMarginPx),
            zIndex,
            position,
            isOverlay,
            boundingBox,
            isClickable,
            isCoveredByOther,
            selector: toSelector(node)
          };
        });

        // КРИТИЧЕСКИ ВАЖНО: Фильтруем некликабельные элементы
        // Если элемент не кликабелен (перекрыт или невидим) - не показываем его агенту
        const clickableElements = elements.filter(el => {
          // СТРОГАЯ ФИЛЬТРАЦИЯ: Оставляем только реально кликабельные элементы
          // Если isClickable === false - элемент точно перекрыт, не показываем
          if (el.isClickable === false) {
            return false;
          }
          
          // Если элемент вне viewport и не в попапе - скорее всего недоступен
          if (!el.inViewport && el.region !== 'main') {
            return false;
          }
          
          // Если элемент перекрыт другим - не показываем
          if (el.isCoveredByOther) {
            return false;
          }
          
          // НОВОЕ: Фильтруем слишком большие контейнеры И слишком маленькие элементы
          // Если элемент занимает > 80% ширины экрана и > 50% высоты - это контейнер, не целевой элемент
          const screenArea = window.innerWidth * window.innerHeight;
          const elementArea = el.boundingBox.width * el.boundingBox.height;
          const widthRatio = el.boundingBox.width / window.innerWidth;
          const heightRatio = el.boundingBox.height / window.innerHeight;
          
          // Исключаем огромные контейнеры (кроме попапов)
          if (el.region !== 'main' && widthRatio > 0.8 && heightRatio > 0.5) {
            return false;
          }
          
          // Исключаем элементы которые занимают весь экран (кроме попапов)
          if (el.region !== 'main' && elementArea > screenArea * 0.7) {
            return false;
          }
          
          // НОВОЕ: Исключаем слишком маленькие элементы (иконки, чекбоксы)
          // Элементы меньше 20x20 пикселей - скорее всего не целевые
          if (el.boundingBox.width < 20 || el.boundingBox.height < 20) {
            // Исключение: кнопки и input могут быть маленькими
            if (el.tag !== 'button' && el.tag !== 'input' && el.tag !== 'a') {
              return false;
            }
          }
          
          return true;
        });
        
        // НОВОЕ: Сортируем элементы по позиции на странице (сверху вниз, слева направо)
        // Это важно для понимания порядка элементов (первое письмо, последнее письмо и т.д.)
        clickableElements.sort((a, b) => {
          // Сначала по Y (сверху вниз)
          const yDiff = a.boundingBox.y - b.boundingBox.y;
          if (Math.abs(yDiff) > 10) { // Если разница > 10px - считаем что на разных строках
            return yDiff;
          }
          // Если на одной строке - сортируем по X (слева направо)
          return a.boundingBox.x - b.boundingBox.x;
        });
        
        // НОВОЕ: Переназначаем ID после сортировки чтобы они шли по порядку
        clickableElements.forEach((el, index) => {
          el.id = `e-${index + 1}`;
        });
        
        // НОВОЕ: Добавляем data-agent-id атрибут для визуальной отладки
        clickableElements.forEach(el => {
          try {
            const element = document.querySelector(el.selector);
            if (element) {
              element.setAttribute('data-agent-id', el.id);
            }
          } catch {
            // Ignore
          }
        });

        const bodyText = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim();

        return {
          url: location.href,
          title: document.title,
          textExcerpt: bodyText.slice(0, textExcerptLength),
          elements: clickableElements
        };
        },
        this.config.snapshot
      );
    } catch (error) {
      console.error('[BrowserRuntime] page.evaluate() failed:', error);
      // Возвращаем пустой snapshot при ошибке
      return {
        url: page.url(),
        title: await page.title(),
        textExcerpt: "",
        elements: []
      };
    }

    const typedPayload = payload as SnapshotPayload;

    this.elementMap.clear();
    for (const item of typedPayload.elements) {
      this.elementMap.set(item.id, {
        id: item.id,
        selector: item.selector,
        tag: item.tag,
        role: item.role,
        text: item.text,
        placeholder: item.placeholder,
        ariaLabel: item.ariaLabel,
        href: item.href,
        rawHref: item.rawHref,
        inputType: item.inputType,
        name: item.name,
        domId: item.domId,
        region: item.region
      });
    }

    const snapshot = {
      url: typedPayload.url,
      title: typedPayload.title,
      textExcerpt: typedPayload.textExcerpt,
      elements: typedPayload.elements.map(({ selector: _selector, ...rest }) => rest)
    };

    // НОВОЕ: Логируем статистику элементов для отладки
    const hasPopup = snapshot.elements.some(el => el.region === "main");
    const popupElements = snapshot.elements.filter(el => el.region === "main");
    const visibleElements = snapshot.elements.filter(el => el.inViewport);
    
    // Визуальная отладка - подсвечиваем топ элементы
    try {
      const topElements = snapshot.elements
        .slice(0, 10)
        .map(el => ({ id: el.id, score: 0, inViewport: el.inViewport }));
      
      if (topElements.length > 0) {
        await this.visualDebugger.highlightRankedElements(page, topElements);
      }
      
      // Подсвечиваем попапы если есть
      if (hasPopup) {
        await this.visualDebugger.highlightPopup(page);
      }
    } catch (error) {
      // Ignore visual debug errors
    }

    return snapshot;
  }

  public async executeBrowserAction(name: string, args: Record<string, unknown>): Promise<ToolExecutionResult> {
    const page = await this.ensurePage();

    switch (name) {
      case "navigate": {
        const rawUrl = String(args.url ?? "").trim();
        if (!rawUrl) {
          return { ok: false, message: "navigate: empty url" };
        }

        const resolved = this.resolveNavigationTarget(rawUrl, page.url());
        if (!resolved.ok || !resolved.url) {
          return {
            ok: false,
            message: `navigate: ${resolved.reason}`
          };
        }

        const message = await this.openUrlWithTolerance(page, resolved.url);
        await page.waitForTimeout(this.config.waitAfterActionMs);
        return { ok: true, message };
      }
      case "click": {
        const elementId = String(args.elementId ?? "").trim();
        const element = this.resolveElement(elementId);
        const locator = await this.resolveLocator(page, element);
        
        // НОВОЕ: Визуальная отладка - подсвечиваем элемент перед кликом
        try {
          await this.visualDebugger.highlightBeforeClick(page, elementId);
        } catch (error) {
          // Ignore visual debug errors
        }
        
        // Пробуем разные стратегии клика
        const clickResult = await this.tryClickStrategies(page, locator, elementId, element);
        if (!clickResult.ok) {
          // Очищаем подсветку при ошибке
          try {
            await this.visualDebugger.clearHighlights(page);
          } catch {
            // Ignore
          }
          return clickResult;
        }
        
        // Очищаем подсветку после успешного клика
        try {
          await this.visualDebugger.clearHighlights(page);
        } catch {
          // Ignore
        }
        
        // Умное ожидание после клика: проверяем появление попапа/модала
        await page.waitForTimeout(this.config.waitAfterActionMs);
        
        try {
          // Проверяем появился ли попап/модал после клика (универсальный селектор)
          const popupAppeared = await page.locator(this.getPopupSelector(true)).count();
          if (popupAppeared > 0) {
            // Короткое ожидание для загрузки содержимого попапа
            await page.waitForTimeout(1000);
            
            // Ждем появления интерактивных элементов
            try {
              await page.waitForSelector(this.getPopupButtonSelector(), { timeout: 3000 });
            } catch {
              // Если кнопок нет, продолжаем
            }
          }
        } catch (_error) {
          // Ignore
        }
        
        return { ok: true, message: `Clicked ${elementId}` };
      }
      case "type": {
        const elementId = String(args.elementId ?? "").trim();
        const rawText = String(args.text ?? "");
        const text = rawText.slice(0, this.config.actionLimits.maxTypeTextLength);
        const clear = args.clear !== false;
        const element = this.resolveElement(elementId);
        const locator = await this.resolveLocator(page, element);
        
        const meta = await locator.evaluate((element) => {
          const html = element as HTMLInputElement;
          const tag = element.tagName.toLowerCase();
          const role = element.getAttribute("role") ?? tag;
          const inputType = element instanceof HTMLInputElement ? (element.type ?? "").toLowerCase() : "";
          const contentEditable = element instanceof HTMLElement ? element.isContentEditable : false;

          return {
            tag,
            role: role.toLowerCase(),
            inputType,
            disabled: Boolean((html as HTMLButtonElement).disabled),
            contentEditable
          };
        });

        if (!this.isTextEditableElement(meta)) {
          return {
            ok: false,
            message: `type: element ${elementId} is not text-editable (tag=${meta.tag}, type=${meta.inputType || "-"})`
          };
        }

        await locator.click({ timeout: this.config.actionTimeoutMs });
        if (clear) {
          await locator.fill("");
        }
        await locator.type(text, { delay: this.config.typeDelayMs });
        await page.waitForTimeout(this.config.waitAfterActionMs);
        const truncated = rawText.length > text.length ? ` (truncated to ${text.length} chars)` : "";
        return { ok: true, message: `Typed into ${elementId}${truncated}` };
      }
      case "press": {
        const key = String(args.key ?? "Enter");
        await page.keyboard.press(key);
        await page.waitForTimeout(this.config.waitAfterActionMs);
        return { ok: true, message: `Pressed ${key}` };
      }
      case "scroll": {
        const direction = String(args.direction ?? "down");
        const requestedAmount = Number(args.amount ?? 600);
        const amount = this.normalizeScrollAmount(requestedAmount);
        const y = direction === "up" ? -Math.abs(amount) : Math.abs(amount);
        
        // НОВОЕ: Умный скролл - определяем нужно ли скроллить контейнер или всю страницу
        const scrollResult = await page.evaluate((delta) => {
          // Функция поиска скроллируемого контейнера под курсором
          function findScrollableContainer(x: number, y: number): Element | null {
            const elements = document.elementsFromPoint(x, y);
            
            for (const el of elements) {
              if (el === document.body || el === document.documentElement) continue;
              
              const style = window.getComputedStyle(el);
              const overflowY = style.overflowY;
              
              // Проверяем что элемент скроллируемый
              if (overflowY === 'auto' || overflowY === 'scroll') {
                // Проверяем что есть что скроллить
                if (el.scrollHeight > el.clientHeight) {
                  return el;
                }
              }
            }
            
            return null;
          }
          
          // Ищем скроллируемый контейнер в центре экрана
          const centerX = window.innerWidth / 2;
          const centerY = window.innerHeight / 2;
          const scrollableContainer = findScrollableContainer(centerX, centerY);
          
          if (scrollableContainer) {
            // Скроллим контейнер
            const before = scrollableContainer.scrollTop;
            scrollableContainer.scrollBy({ top: delta, behavior: 'smooth' });
            const after = scrollableContainer.scrollTop;
            return {
              type: 'container',
              scrolled: Math.abs(after - before),
              element: scrollableContainer.tagName + (scrollableContainer.className ? '.' + scrollableContainer.className.split(' ')[0] : '')
            };
          } else {
            // Скроллим всю страницу
            const before = window.scrollY;
            window.scrollBy({ top: delta, behavior: 'smooth' });
            const after = window.scrollY;
            return {
              type: 'window',
              scrolled: Math.abs(after - before),
              element: 'window'
            };
          }
        }, y);
        
        // console.log(`[BrowserRuntime] Scrolled ${scrollResult.type}: ${scrollResult.element}, distance: ${scrollResult.scrolled}px`);
        
        await page.waitForTimeout(this.config.waitAfterActionMs);
        
        // Дополнительное ожидание для lazy-loaded контента
        await page.waitForTimeout(500);
        
        return { ok: true, message: `Scrolled ${direction} ${Math.abs(y)}px in ${scrollResult.type}` };
      }
      case "wait": {
        const ms = this.resolveWaitDurationMs(args);
        await page.waitForTimeout(ms);
        return { ok: true, message: `Waited ${ms}ms` };
      }
      default:
        return { ok: false, message: `Unsupported browser action: ${name}` };
    }
  }

  private resolveNavigationTarget(rawUrl: string, baseUrl: string): ReturnType<typeof resolveSafeNavigationUrl> {
    const resolved = resolveSafeNavigationUrl(rawUrl, baseUrl, this.config.actionLimits);
    if (!resolved.ok) {
      return resolved;
    }
    return {
      ...resolved,
      reason: "ok"
    };
  }

  private resolveElement(elementIdOrDomId: string): InternalElement {
    const direct = this.elementMap.get(elementIdOrDomId);
    if (direct) {
      return direct;
    }

    for (const element of this.elementMap.values()) {
      if (element.domId && element.domId === elementIdOrDomId) {
        return element;
      }
    }

    const knownElementIds = Array.from(this.elementMap.keys()).slice(0, 20);
    throw new Error(
      `Unknown elementId: ${elementIdOrDomId}. Request a new snapshot first. Known ids: ${knownElementIds.join(", ")}`
    );
  }

  private async resolveLocator(page: Page, element: InternalElement): Promise<Locator> {
    // НОВОЕ: Сначала пробуем data-agent-id (самый надежный)
    try {
      const agentIdLocator = page.locator(`[data-agent-id="${element.id}"]`).first();
      const count = await agentIdLocator.count();
      if (count > 0) {
        // console.log(`[BrowserRuntime] Found element by data-agent-id: ${element.id}`);
        return agentIdLocator;
      }
    } catch {
      // Ignore
    }
    
    const candidates = this.buildLocatorCandidates(element);
    for (const selector of candidates) {
      if (!selector) {
        continue;
      }

      try {
        const locator = page.locator(selector).first();
        const count = await locator.count();
        if (count > 0) {
          // console.log(`[BrowserRuntime] Found element by selector: ${selector}`);
          return locator;
        }
      } catch {
        // Ignore invalid selector and continue fallback chain.
      }
    }

    // console.log(`[BrowserRuntime] Falling back to element.selector: ${element.selector}`);
    return page.locator(element.selector).first();
  }

  private buildLocatorCandidates(element: InternalElement): string[] {
    const selectors: string[] = [];

    if (element.domId) {
      selectors.push(`[id="${this.escapeCssAttrValue(element.domId)}"]`);
    }

    if (element.tag === "a") {
      if (element.rawHref) {
        selectors.push(`a[href="${this.escapeCssAttrValue(element.rawHref)}"]`);
      }
      if (element.href) {
        selectors.push(`a[href="${this.escapeCssAttrValue(element.href)}"]`);
      }
      if (element.text) {
        selectors.push(`a:has-text("${this.escapeHasTextValue(element.text)}")`);
      }
    }
    
    // НОВОЕ: Для кнопок добавляем поиск по тексту
    if (element.tag === "button" && element.text) {
      const buttonText = element.text.trim();
      if (buttonText.length > 0 && buttonText.length < 100) {
        selectors.push(`button:has-text("${this.escapeHasTextValue(buttonText)}")`);
      }
    }

    if (element.tag === "input") {
      if (element.name && element.inputType) {
        selectors.push(
          `input[name="${this.escapeCssAttrValue(element.name)}"][type="${this.escapeCssAttrValue(element.inputType)}"]`
        );
      }
      if (element.name) {
        selectors.push(`input[name="${this.escapeCssAttrValue(element.name)}"]`);
      }
    }

    if (element.placeholder) {
      selectors.push(`${element.tag}[placeholder="${this.escapeCssAttrValue(element.placeholder)}"]`);
    }

    if (element.ariaLabel) {
      selectors.push(`${element.tag}[aria-label="${this.escapeCssAttrValue(element.ariaLabel)}"]`);
    }

    // НОВОЕ: Добавляем XPath как один из кандидатов (если selector это XPath)
    if (element.selector && element.selector.startsWith('/')) {
      selectors.push(`xpath=${element.selector}`);
    } else {
      selectors.push(element.selector);
    }
    
    return selectors;
  }

  private escapeCssAttrValue(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  private escapeHasTextValue(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  private applyPageTimeouts(target: Page): void {
    target.setDefaultNavigationTimeout(this.config.navigationTimeoutMs);
    target.setDefaultTimeout(this.config.actionTimeoutMs);
  }

  private syncPageReference(): void {
    if (!this.context) {
      return;
    }

    const pages = this.context.pages().filter((item) => !item.isClosed());
    if (pages.length === 0) {
      return;
    }

    if (!this.page || this.page.isClosed()) {
      const replacement = pages.at(-1) ?? pages[0];
      if (!replacement) {
        return;
      }
      this.page = replacement;
      this.applyPageTimeouts(replacement);
      return;
    }

    if (this.config.adoptLatestPageOnNewTab) {
      const last = pages.at(-1);
      if (last && last !== this.page) {
        this.page = last;
        this.applyPageTimeouts(last);
      }
    }
  }

  private async openUrlWithTolerance(page: Page, url: string): Promise<string> {
    const beforeUrl = page.url();
    try {
      await page.goto(url, {
        waitUntil: this.config.navigationWaitUntil,
        timeout: this.config.navigationTimeoutMs
      });
      return `Opened ${url}`;
    } catch (error) {
      if (this.isNavigationTimeout(error) && page.url() !== beforeUrl) {
        return `Opened ${url} (partial load; timeout on ${this.config.navigationWaitUntil})`;
      }
      throw error;
    }
  }

  private async resolveHrefFromLocator(page: Page, locator: Locator): Promise<string | null> {
    const href = await locator.getAttribute("href").catch(() => null);
    if (!href) {
      return null;
    }

    try {
      return new URL(href, page.url()).toString();
    } catch {
      return null;
    }
  }

  private isTextEditableElement(meta: {
    tag: string;
    role: string;
    inputType: string;
    disabled: boolean;
    contentEditable: boolean;
  }): boolean {
    if (meta.disabled) {
      return false;
    }

    if (meta.contentEditable) {
      return true;
    }

    if (meta.tag === "textarea") {
      return true;
    }

    if (meta.tag === "input") {
      return this.config.typeActionAllowedInputTypes.includes(meta.inputType || "text");
    }

    return ["textbox", "searchbox", "combobox"].includes(meta.role);
  }

  private resolveWaitDurationMs(args: Record<string, unknown>): number {
    const rawMs = args.ms;
    if (typeof rawMs === "number" && Number.isFinite(rawMs)) {
      return this.clampWaitMs(rawMs);
    }

    const duration = args.duration;
    if (typeof duration === "number" && Number.isFinite(duration)) {
      const normalized = duration <= 60 ? duration * 1000 : duration;
      return this.clampWaitMs(normalized);
    }

    return this.clampWaitMs(this.config.waitAfterActionMs);
  }

  private clampWaitMs(value: number): number {
    return this.clampNumber(value, 0, this.config.actionLimits.maxWaitMs);
  }

  private normalizeScrollAmount(value: number): number {
    const fallback = this.config.defaultScrollAmountPx;
    if (!Number.isFinite(value)) {
      return fallback;
    }
    const normalized = Math.abs(Math.round(value));
    return this.clampNumber(normalized, 0, this.config.actionLimits.maxScrollAmountPx);
  }

  private clampNumber(value: number, min: number, max: number): number {
    const normalized = Math.round(value);
    if (normalized < min) {
      return min;
    }
    if (normalized > max) {
      return max;
    }
    return normalized;
  }

  private isNavigationTimeout(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }
    return error.message.toLowerCase().includes("timeout");
  }

  public async captureScreenshot(reason: string): Promise<string | null> {
    try {
      const page = await this.ensurePage();
      const screenshotsDir = path.join(process.cwd(), 'logs', 'screenshots');
      
      if (!fs.existsSync(screenshotsDir)) {
        fs.mkdirSync(screenshotsDir, { recursive: true });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const sanitizedReason = reason.replace(/[^a-z0-9]/gi, '_').substring(0, 50);
      const filename = `${timestamp}_${sanitizedReason}.png`;
      const filepath = path.join(screenshotsDir, filename);

      await page.screenshot({ path: filepath, fullPage: true });
      return filepath;
    } catch (error) {
      console.error('Failed to capture screenshot:', error);
      return null;
    }
  }

  /**
   * Пробует разные стратегии клика для надежного взаимодействия с элементом
   */
  private async tryClickStrategies(
    page: Page,
    locator: Locator,
    elementId: string,
    element: InternalElement
  ): Promise<ToolExecutionResult> {
    // Проверяем находится ли элемент в попапе или имеет высокий z-index
    const isInPopup = await locator.evaluate((el) => {
      // Проверка 1: Высокий z-index (попап)
      let current: Element | null = el;
      while (current && current !== document.body) {
        const style = window.getComputedStyle(current as HTMLElement);
        const zIndex = parseInt(style.zIndex);
        if (!isNaN(zIndex) && zIndex > 100) {
          return true;
        }
        current = current.parentElement;
      }
      
      // Проверка 2: Классы попапов
      current = el;
      while (current && current !== document.body) {
        const className = current.className || '';
        if (typeof className === 'string' && 
            (className.includes('modal') || className.includes('Modal') ||
             className.includes('popup') || className.includes('Popup') ||
             className.includes('dialog') || className.includes('Dialog') ||
             className.includes('FullCard') || className.includes('ProductCard') ||
             className.includes('UiKit') || className.includes('ewc_'))) {
          return true;
        }
        
        // Проверка 3: role="dialog"
        const role = current.getAttribute('role');
        if (role === 'dialog' || role === 'alertdialog') {
          return true;
        }
        
        // Проверка 4: data-portal (часто используется для попапов)
        if (current.hasAttribute('data-portal')) {
          return true;
        }
        
        current = current.parentElement;
      }
      return false;
    }).catch(() => false);
    
    // Для попапов используем coordinate-click первым (они всегда в viewport)
    // Для обычных элементов используем стандартный Playwright клик (надежнее чем JS)
    const strategies = isInPopup ? [
      { name: 'coordinate-click', method: 'coordinate', delay: 500 }, // ПЕРВЫЙ - самый точный для попапов
      { name: 'dispatch-event', method: 'dispatch', delay: 300 },
      { name: 'js-click-popup', method: 'js', delay: 300 },
      { name: 'force-popup', method: 'playwright', force: true, delay: 500 },
      { name: 'dispatch-with-wait', method: 'dispatch', delay: 1000 },
      { name: 'force-with-wait', method: 'playwright', force: true, delay: 1000 },
      { name: 'standard', method: 'playwright', force: false, delay: 300 }
    ] : [
      { name: 'standard', method: 'playwright', force: false, delay: 300 }, // ПЕРВЫЙ - стандартный клик
      { name: 'with-wait', method: 'playwright', force: false, delay: 1000 },
      { name: 'js-click', method: 'js', delay: 300 },
      { name: 'dispatch', method: 'dispatch', delay: 300 },
      { name: 'force', method: 'playwright', force: true, delay: 500 },
      { name: 'double-wait', method: 'playwright', force: false, delay: 2000 }
    ];

    let lastError: any = null;

    for (const strategy of strategies) {
      try {
        // Ждем, пока элемент станет видимым
        await locator.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
        
        // Дополнительное ожидание для попапов
        if (isInPopup) {
          await page.waitForTimeout(strategy.delay);
        }
        
        // Скроллим к элементу
        await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
        
        // Пауза после скролла чтобы страница стабилизировалась
        await page.waitForTimeout(strategy.delay);
        
        // Выбираем метод клика
        if (strategy.method === 'js') {
          // JavaScript клик - обходит все проверки видимости
          // console.log(`[BrowserRuntime] Trying JS click on ${elementId}`);
          await locator.evaluate((el: any) => el.click());
        } else if (strategy.method === 'coordinate') {
          // Клик по координатам - получаем актуальные координаты НЕПОСРЕДСТВЕННО перед кликом
          const coords = await locator.evaluate((el: any) => {
            // Сначала убеждаемся что элемент полностью видим
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            
            // Небольшая задержка для завершения скролла
            return new Promise<{
              centerX: number;
              centerY: number;
              visible: boolean;
              isCorrectElement: boolean;
            }>(resolve => {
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
                  visible: rect.width > 0 && rect.height > 0 && 
                           rect.left >= 0 && rect.top >= 0 &&
                           rect.left < window.innerWidth && rect.top < window.innerHeight,
                  isCorrectElement
                });
              }, 100);
            });
          });
          
          if (!coords.visible) {
            await locator.click({ timeout: this.config.actionTimeoutMs, force: true });
          } else if (!coords.isCorrectElement) {
            // Элемент перекрыт - используем JS клик
            await locator.evaluate((el: any) => el.click());
          } else {
            // Кликаем СРАЗУ после получения координат
            await page.mouse.click(coords.centerX, coords.centerY);
          }
        } else if (strategy.method === 'dispatch') {
          // Dispatch события - для React/Vue компонентов
          // console.log(`[BrowserRuntime] Trying dispatch event on ${elementId}`);
          
          // Проверяем состояние элемента перед кликом
          const elementInfo = await locator.evaluate((el: any) => {
            return {
              tag: el.tagName,
              text: el.textContent?.trim().slice(0, 100),
              disabled: el.disabled || el.getAttribute('aria-disabled') === 'true',
              classes: el.className,
              computed: window.getComputedStyle(el).pointerEvents
            };
          });
          // console.log(`[BrowserRuntime] Element info:`, elementInfo);
          
          await locator.evaluate((el: any) => {
            // Полная последовательность событий мыши
            el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
            el.focus();
            el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
            el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
          });
        } else {
          // Стандартный Playwright клик
          await locator.click({ timeout: this.config.actionTimeoutMs, force: strategy.force });
        }
        
        // Успех! Ждем после клика
        await page.waitForTimeout(this.config.waitAfterActionMs);
        
        // Проверяем изменения после клика (попап открылся/закрылся, URL изменился)
        let statusMessage = '';
        try {
          const popupCountBefore = isInPopup ? 1 : 0;
          const popupCountAfter = await page.locator(this.getPopupSelector(true)).count();
          const urlAfter = page.url();
          
          if (popupCountBefore > 0 && popupCountAfter === 0) {
            statusMessage = ' (popup closed)';
          } else if (popupCountBefore === 0 && popupCountAfter > 0) {
            statusMessage = ' (popup opened)';
            await page.waitForTimeout(3000);
            try {
              await page.waitForSelector(this.getPopupButtonSelector(), { timeout: 2000 });
            } catch {}
          } else if (urlAfter !== page.url()) {
            statusMessage = ' (page changed)';
          }
        } catch {}
        
        console.log(`[BrowserRuntime] Click succeeded with strategy: ${strategy.name}`);
        return { 
          ok: true, 
          message: `Clicked ${elementId}${statusMessage}` 
        };
        
      } catch (error) {
        lastError = error;
        // console.log(`[BrowserRuntime] Strategy ${strategy.name} failed: ${error instanceof Error ? error.message : String(error)}`);
        
        // Если это последняя стратегия - пробуем fallback на href
        if (strategy === strategies[strategies.length - 1]) {
          if (this.config.clickFallbackToHrefOnTimeout && this.isNavigationTimeout(error)) {
            const fallbackHref = (await this.resolveHrefFromLocator(page, locator)) ?? (element.href || null);
            if (fallbackHref) {
              const resolved = this.resolveNavigationTarget(fallbackHref, page.url());
              if (resolved.ok && resolved.url) {
                const message = await this.openUrlWithTolerance(page, resolved.url);
                await page.waitForTimeout(this.config.waitAfterActionMs);
                return {
                  ok: true,
                  message: `Clicked ${elementId} (fallback to href). ${message}`
                };
              }
              return {
                ok: false,
                message: `click: all strategies failed, fallback href rejected (${resolved.reason})`
              };
            }
          }
        }
        
        // Продолжаем со следующей стратегией
        continue;
      }
    }

    // Все стратегии провалились
    return {
      ok: false,
      message: `click: all strategies failed for ${elementId}. Last error: ${lastError?.message || 'unknown'}`
    };
  }
}
