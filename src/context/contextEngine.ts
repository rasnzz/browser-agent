import { ContextConfig } from "../config/types.js";
import { AgentHistoryItem, PageElementDescriptor, PageSnapshot } from "../core/types.js";

export interface RankedElement {
  id: string;
  tag: string;
  role: string;
  text: string;
  ariaLabel: string;
  placeholder: string;
  href: string;
  rawHref?: string;
  disabled: boolean;
  inputType?: string;
  name?: string;
  domId?: string;
  region?: "main" | "header" | "footer" | "nav" | "aside" | "unknown";
  inViewport?: boolean;
  positionY?: number;
  score: number;
  reasons: string[];
}

export interface ContextPacket {
  taskKeywords: string[];
  pageSummary: string;
  rankedElements: RankedElement[];
  attentionHints: string[];
  compression: {
    totalElements: number;
    selectedElements: number;
  };
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function tokenize(input: string): string[] {
  return normalizeText(input)
    .split(/[^\p{L}\p{N}]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

export class ContextEngine {
  public constructor(private readonly config: ContextConfig) {}

  public build(task: string, snapshot: PageSnapshot, history: AgentHistoryItem[]): ContextPacket {
    const taskKeywords = this.extractTaskKeywords(task);
    const recentElementStats = this.extractRecentElementStats(history);
    const loopHints = this.buildLoopHints(history);

    const pageType = this.detectPageType(snapshot.url, snapshot.textExcerpt, snapshot.elements);

    const mainElements = snapshot.elements.filter(el => el.region === "main");
    const hasRealPopup = mainElements.length >= 2;

    // ИСПРАВЛЕНО: Всегда включаем header и nav элементы, даже если есть попап
    // Поиск часто находится в header и должен быть доступен
    let filteredElements = hasRealPopup 
      ? snapshot.elements.filter(el => 
          el.region === "main" || 
          el.region === "header" || 
          el.region === "nav"
        )
      : snapshot.elements;

    if (hasRealPopup) {
      filteredElements = filteredElements.filter(el => 
        el.inViewport !== false && 
        el.disabled !== true
      );
    }

    const ranked = filteredElements
      .map((element) => this.rankElement(element, taskKeywords, recentElementStats, pageType))
      .sort((a, b) => b.score - a.score)
      .slice(0, this.config.maxRankedElements);

    const hints = this.buildAttentionHints(taskKeywords, ranked, loopHints, pageType, hasRealPopup);

    return {
      taskKeywords,
      pageSummary: snapshot.textExcerpt.slice(0, this.config.maxTextExcerptForModel),
      rankedElements: ranked,
      attentionHints: hints,
      compression: {
        totalElements: snapshot.elements.length,
        selectedElements: ranked.length
      }
    };
  }

  private extractTaskKeywords(task: string): string[] {
    const unique = new Set<string>();

    for (const token of tokenize(task)) {
      if (token.length < this.config.keywordMinLength) {
        continue;
      }
      if (this.config.stopWords.includes(token)) {
        continue;
      }
      unique.add(token);
    }

    return Array.from(unique);
  }

  private extractRecentElementStats(history: AgentHistoryItem[]): {
    usageCountByElementId: Map<string, number>;
    failedElementIds: Set<string>;
  } {
    const usageCountByElementId = new Map<string, number>();
    const failedElementIds = new Set<string>();

    const recent = history.slice(-this.config.recentHistoryDepth);
    for (const item of recent) {
      const elementId = String(item.decision.action.args.elementId ?? "");
      if (!elementId) {
        continue;
      }
      usageCountByElementId.set(elementId, (usageCountByElementId.get(elementId) ?? 0) + 1);
      if (!item.actionSucceeded) {
        failedElementIds.add(elementId);
      }
    }

    return { usageCountByElementId, failedElementIds };
  }

  private detectPageType(url: string, textExcerpt: string, elements: PageElementDescriptor[]): string {
    const textLower = textExcerpt.toLowerCase();

    // Определяем тип страницы ТОЛЬКО по содержимому (без хардкода URL)
    if (textLower.includes('добавить в корзину') || textLower.includes('add to cart')) {
      return 'product';
    }

    if (elements.some(el => el.inputType === 'search')) {
      return 'search';
    }

    if (textLower.includes('корзина') || textLower.includes('shopping cart')) {
      return 'cart';
    }

    if (textLower.includes('оформление заказа') || textLower.includes('checkout')) {
      return 'checkout';
    }

    if (elements.filter(el => el.tag === 'input' && el.inputType !== 'hidden').length > 3) {
      return 'form';
    }

    return 'unknown';
  }

  private rankElement(
    element: PageElementDescriptor,
    taskKeywords: string[],
    recentElementStats: {
      usageCountByElementId: Map<string, number>;
      failedElementIds: Set<string>;
    },
    pageType?: string
  ): RankedElement {
    const normalizedText = normalizeText([element.text, element.ariaLabel, element.placeholder, element.href].join(" "));
    const reasons: string[] = [];
    let score = 0;

    const isInputField = element.tag === 'input' || element.tag === 'textarea' || element.role === 'textbox' || element.role === 'combobox';
    if (isInputField) {
      score += this.config.scoreWeights.interactiveRoleBonus * 5;
      reasons.push('input-field');
      
      if (element.placeholder && element.placeholder.length > 0) {
        score += this.config.scoreWeights.placeholderMatch * 3;
        reasons.push('has-placeholder');
      }
      
      if (element.inputType === 'text' || element.inputType === 'email' || 
          element.inputType === 'tel' || element.inputType === 'number' ||
          element.inputType === 'password' || element.inputType === 'url' ||
          !element.inputType) {
        score += this.config.scoreWeights.interactiveRoleBonus * 2;
        reasons.push('text-input');
      }
      
      if (element.inViewport) {
        score += this.config.scoreWeights.interactiveRoleBonus * 1;
        reasons.push('visible-input');
      }
    }

    // СУПЕР БОНУС для полей поиска
    const isSearchField = element.inputType === 'search' || 
        normalizeText(element.placeholder).includes('поиск') ||
        normalizeText(element.placeholder).includes('search') ||
        normalizeText(element.placeholder).includes('найти') ||
        normalizeText(element.placeholder).includes('find') ||
        normalizeText(element.placeholder).includes('искать') ||
        normalizeText(element.ariaLabel).includes('поиск') ||
        normalizeText(element.ariaLabel).includes('search') ||
        normalizeText(element.name || '').includes('search') ||
        normalizeText(element.name || '').includes('query') ||
        normalizeText(element.domId || '').includes('search') ||
        element.role === 'searchbox';
    
    if (isSearchField) {
      score += this.config.scoreWeights.interactiveRoleBonus * 15;
      reasons.push('search-field');
    }

    for (const keyword of taskKeywords) {
      if (element.text && normalizeText(element.text).includes(keyword)) {
        score += this.config.scoreWeights.textMatch;
        reasons.push(`text:${keyword}`);
      }
      if (element.ariaLabel && normalizeText(element.ariaLabel).includes(keyword)) {
        score += this.config.scoreWeights.ariaMatch;
        reasons.push(`aria:${keyword}`);
      }
      if (element.placeholder && normalizeText(element.placeholder).includes(keyword)) {
        score += this.config.scoreWeights.placeholderMatch;
        reasons.push(`placeholder:${keyword}`);
      }
      if (element.href && normalizeText(element.href).includes(keyword)) {
        score += this.config.scoreWeights.hrefMatch;
        reasons.push(`href:${keyword}`);
      }
    }
    
    const matchedKeywords = taskKeywords.filter(kw => normalizedText.includes(kw));
    if (matchedKeywords.length > 1) {
      score += this.config.scoreWeights.textMatch * 0.5 * (matchedKeywords.length - 1);
      reasons.push(`multi-match:${matchedKeywords.length}`);
    }

    const interactiveRoles = ["button", "textbox", "input", "a", "link", "select", "combobox", "textarea", "searchbox", "search", "menuitem", "option", "tab", "listitem"];
    if (interactiveRoles.includes(element.role.toLowerCase())) {
      score += this.config.scoreWeights.interactiveRoleBonus;
      reasons.push("interactive-role");
    }
    
    // БОНУС для элементов списка (письма, сообщения, карточки)
    // Увеличиваем бонус чтобы они всегда были в топе
    if (element.role.toLowerCase() === "listitem") {
      score += this.config.scoreWeights.interactiveRoleBonus * 5;
      reasons.push("list-item");
      
      // ПОЗИЦИОННЫЙ БОНУС для всех элементов списка
      // Чем выше элемент на странице (меньше Y), тем больше бонус
      if (element.boundingBox) {
        const y = element.boundingBox.y;
        
        // Базовый позиционный бонус (работает для всех Y)
        const positionBonus = Math.max(0, (1000 - y) / 50);
        score += positionBonus;
        
        // ДОПОЛНИТЕЛЬНЫЙ квадратичный бонус для самых верхних (Y < 300)
        if (y < 300) {
          const topBonus = Math.pow((300 - y) / 50, 2) * 5;
          score += topBonus;
          reasons.push(`top:${topBonus.toFixed(1)}`);
        }
        
        reasons.push(`pos:${positionBonus.toFixed(1)}`);
      }
    }
    
    if (element.tag === "button" || element.role.toLowerCase() === "button") {
      score += this.config.scoreWeights.interactiveRoleBonus * 0.3;
      reasons.push("button-element");
    }

    if (element.disabled) {
      score += this.config.scoreWeights.disabledPenalty;
      reasons.push("disabled");
    }

    if (pageType) {
      if (pageType === 'product' && (element.tag === 'button' || element.role === 'button')) {
        score += this.config.scoreWeights.interactiveRoleBonus * 0.5;
        reasons.push('product-page-button');
      }
    }

    if (element.tag.toLowerCase() === "input") {
      const inputType = (element.inputType ?? "").toLowerCase();
      if (inputType && this.config.nonTextInputTypes.includes(inputType)) {
        score += this.config.scoreWeights.nonTextInputPenalty;
        reasons.push(`non-text-input:${inputType}`);
      }
    }

    const lowSignal = [element.text, element.ariaLabel, element.placeholder, element.href, element.name ?? ""]
      .join("")
      .trim().length === 0;
    if (lowSignal) {
      if (interactiveRoles.includes(element.role.toLowerCase()) || element.tag === "button") {
        score += this.config.scoreWeights.lowSignalElementPenalty * 0.3;
      } else {
        score += this.config.scoreWeights.lowSignalElementPenalty;
      }
      reasons.push("low-signal");
    }

    const usageCount = recentElementStats.usageCountByElementId.get(element.id) ?? 0;
    if (usageCount > 0) {
      score += this.config.scoreWeights.recentlyUsedBonus;
      reasons.push("recently-used");
      if (usageCount > 1) {
        score += this.config.scoreWeights.repeatedRecentUsePenalty * (usageCount - 1);
        reasons.push(`repeated:${usageCount}`);
      }
    }

    if (recentElementStats.failedElementIds.has(element.id)) {
      score += this.config.scoreWeights.recentlyFailedPenalty;
      reasons.push("recently-failed");
    }
    
    if (element.inViewport) {
      score += this.config.scoreWeights.interactiveRoleBonus * 0.5;
      reasons.push("in-viewport");
    } else {
      if (element.region === "main") {
        score += this.config.scoreWeights.disabledPenalty * 2;
        reasons.push("out-of-viewport-in-popup");
      } else {
        score += this.config.scoreWeights.nonMainRegionPenalty * 0.5;
        reasons.push("out-of-viewport");
      }
    }

    const region = (element.region ?? "unknown").toLowerCase();
    if (region === "main") {
      score += this.config.scoreWeights.interactiveRoleBonus * 3;
      reasons.push(`region:${region}`);
    } else if (region === "header" || region === "footer" || region === "nav") {
      score += this.config.scoreWeights.nonMainRegionPenalty;
      reasons.push(`region:${region}`);
    }

    if (score <= 0 && normalizedText.length > 0) {
      score += 0.1;
    }

    return {
      ...element,
      positionY: element.boundingBox?.y,
      score,
      reasons: reasons.slice(0, 6)
    };
  }

  private buildAttentionHints(
    taskKeywords: string[], 
    rankedElements: RankedElement[], 
    loopHints: string[],
    pageType?: string,
    hasPopup?: boolean
  ): string[] {
    const hints: string[] = [];

    if (pageType) {
      hints.push(`Тип страницы: ${pageType}. Учитывай это при выборе элементов.`);
    }

    const sortedByPosition = rankedElements
      .filter(el => el.positionY !== undefined)
      .sort((a, b) => (a.positionY || 0) - (b.positionY || 0));
    
    if (sortedByPosition.length > 0) {
      const firstElement = sortedByPosition[0];
      const lastElement = sortedByPosition[sortedByPosition.length - 1];
      if (firstElement && lastElement) {
        hints.push(`ПОРЯДОК ЭЛЕМЕНТОВ: Элементы отсортированы СВЕРХУ ВНИЗ и СЛЕВА НАПРАВО по их позиции на странице. ${firstElement.id} - самый ВЕРХНИЙ элемент (первый в списке), ${lastElement.id} - самый НИЖНИЙ элемент (последний в списке). Когда говорят "первые 10 писем" - это ${firstElement.id} до e-10. Когда говорят "последние 10 писем" - это тоже ${firstElement.id} до e-10 (самые свежие письма обычно сверху).`);
      }
    }
    
    hints.push(`СКРОЛЛ: Если не видишь нужные элементы - используй scroll. На страницах с почтой/списками можно скроллить как всю страницу, так и область со списком писем. Если после scroll элементы не появляются - попробуй scroll в другую сторону или меньшее расстояние.`);
    
    const taskLower = taskKeywords.join(' ').toLowerCase();
    if (taskLower.includes('найди') || taskLower.includes('найти') || taskLower.includes('поиск') || taskLower.includes('search')) {
      const searchFields = rankedElements.filter(el => 
        el.tag === 'input' && 
        (el.inputType === 'search' || el.inputType === 'text' || !el.inputType)
      );
      if (searchFields.length > 0) {
        hints.push(`ПОИСК: В задаче требуется найти что-то. На странице есть ${searchFields.length} поле(й) ввода. ПРИОРИТЕТ: Сначала используй поле поиска (type текст + press Enter), а не navigate или scroll.`);
      }
    }

    if (hasPopup) {
      hints.push(`ВНИМАНИЕ: На странице открыт попап/модал. Сфокусируйся ТОЛЬКО на элементах внутри попапа. Игнорируй элементы основной страницы за попапом.`);
      hints.push(`ВАЖНО: Выбирай только ВИДИМЫЕ элементы (inViewport=true). Элементы вне viewport в попапе недоступны для клика.`);
    }

    if (rankedElements.length === 0) {
      hints.push("На странице нет видимых релевантных интерактивных элементов; сначала нужна дополнительная навигация или прокрутка.");
      return [...hints, ...loopHints];
    }

    const top = rankedElements.slice(0, 5);
    for (const item of top) {
      const label = item.text || item.ariaLabel || item.placeholder || item.href || item.id;
      const visibility = item.inViewport ? "✓ видим" : "✗ скрыт";
      hints.push(`Кандидат ${item.id}: ${label} [${visibility}] (score=${item.score.toFixed(1)}; ${item.reasons.join(", ")})`);
    }

    hints.push(...loopHints);

    if (taskKeywords.length > 0) {
      hints.push(`Ключевые слова задачи: ${taskKeywords.join(", ")}`);
    }

    return hints;
  }

  private buildLoopHints(history: AgentHistoryItem[]): string[] {
    const recent = history.slice(-this.config.loopHints.historyWindow);
    if (recent.length === 0) {
      return [];
    }

    const hints: string[] = [];
    const last = recent.at(-1);
    if (last) {
      const signature = this.actionSignature(last.decision.action.name, last.decision.action.args);
      const sameCount = recent.filter(
        (item) => this.actionSignature(item.decision.action.name, item.decision.action.args) === signature
      ).length;

      if (sameCount >= this.config.loopHints.repeatActionThreshold) {
        hints.push(
          `ЗАЦИКЛИВАНИЕ: Действие "${signature}" повторяется ${sameCount} раз. Попробуй другой подход или элемент.`
        );
      }
    }

    const failedCount = recent.filter((item) => !item.actionSucceeded).length;
    if (failedCount >= this.config.loopHints.failedActionHintLimit) {
      hints.push(
        `МНОГО ОШИБОК: ${failedCount} из ${recent.length} последних действий провалились. Проанализируй причину и измени стратегию.`
      );
    }

    return hints;
  }

  private actionSignature(name: string, args: Record<string, unknown>): string {
    const elementId = String(args.elementId ?? "");
    if (elementId) {
      return `${name}(${elementId})`;
    }
    return name;
  }
}
