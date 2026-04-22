import { AgentHistoryItem } from "../core/types.js";

/**
 * Анализатор паттернов поведения агента
 * Выявляет циклы, застревания и неэффективные действия
 */
export class BehaviorPatternAnalyzer {
  /**
   * Определяет застрял ли агент в цикле
   */
  public detectLoop(history: AgentHistoryItem[], windowSize: number = 5): {
    isLoop: boolean;
    pattern: string | null;
    confidence: number;
  } {
    if (history.length < windowSize * 2) {
      return { isLoop: false, pattern: null, confidence: 0 };
    }

    const recent = history.slice(-windowSize * 2);
    const signatures = recent.map(h => this.createActionSignature(h));

    // Проверяем повторяющиеся паттерны
    for (let patternLength = 2; patternLength <= windowSize; patternLength++) {
      const pattern = signatures.slice(-patternLength);
      const previousPattern = signatures.slice(-patternLength * 2, -patternLength);

      if (this.arraysEqual(pattern, previousPattern)) {
        return {
          isLoop: true,
          pattern: pattern.join(' -> '),
          confidence: 0.9
        };
      }
    }

    // Проверяем повторение одного действия
    const lastAction = signatures[signatures.length - 1];
    const sameActionCount = signatures.filter(s => s === lastAction).length;
    
    if (sameActionCount >= windowSize) {
      return {
        isLoop: true,
        pattern: `Repeating: ${lastAction}`,
        confidence: 0.8
      };
    }

    return { isLoop: false, pattern: null, confidence: 0 };
  }

  /**
   * Определяет застрял ли агент на одной странице
   */
  public detectStuckOnPage(history: AgentHistoryItem[], threshold: number = 10): {
    isStuck: boolean;
    url: string | null;
    stepCount: number;
  } {
    if (history.length < threshold) {
      return { isStuck: false, url: null, stepCount: 0 };
    }

    const recent = history.slice(-threshold);
    const urls = recent.map(h => h.observedUrl);
    const uniqueUrls = new Set(urls);

    if (uniqueUrls.size === 1) {
      return {
        isStuck: true,
        url: urls[0] || null,
        stepCount: threshold
      };
    }

    return { isStuck: false, url: null, stepCount: 0 };
  }

  /**
   * Анализирует эффективность действий
   */
  public analyzeEfficiency(history: AgentHistoryItem[]): {
    successRate: number;
    avgStepsPerSuccess: number;
    failureStreak: number;
  } {
    if (history.length === 0) {
      return { successRate: 0, avgStepsPerSuccess: 0, failureStreak: 0 };
    }

    const successes = history.filter(h => h.actionSucceeded).length;
    const successRate = successes / history.length;

    // Считаем среднее количество шагов между успехами
    let stepsBetweenSuccesses: number[] = [];
    let currentSteps = 0;
    
    for (const item of history) {
      currentSteps++;
      if (item.actionSucceeded) {
        stepsBetweenSuccesses.push(currentSteps);
        currentSteps = 0;
      }
    }

    const avgStepsPerSuccess = stepsBetweenSuccesses.length > 0
      ? stepsBetweenSuccesses.reduce((a, b) => a + b, 0) / stepsBetweenSuccesses.length
      : 0;

    // Считаем текущую серию неудач
    let failureStreak = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      if (!history[i]?.actionSucceeded) {
        failureStreak++;
      } else {
        break;
      }
    }

    return { successRate, avgStepsPerSuccess, failureStreak };
  }

  /**
   * Предлагает альтернативные действия при застревании
   */
  public suggestAlternatives(history: AgentHistoryItem[]): string[] {
    const suggestions: string[] = [];
    
    const loopDetection = this.detectLoop(history);
    if (loopDetection.isLoop) {
      suggestions.push("Обнаружен цикл действий. Попробуй другой подход.");
      suggestions.push("Рассмотри альтернативные элементы на странице.");
    }

    const stuckDetection = this.detectStuckOnPage(history);
    if (stuckDetection.isStuck) {
      suggestions.push(`Застрял на странице ${stuckDetection.stepCount} шагов. Попробуй навигацию.`);
      suggestions.push("Возможно нужно использовать поиск или меню.");
    }

    const efficiency = this.analyzeEfficiency(history);
    if (efficiency.failureStreak >= 5) {
      suggestions.push(`Серия из ${efficiency.failureStreak} неудач. Пересмотри стратегию.`);
      suggestions.push("Возможно элементы недоступны. Попробуй прокрутить страницу.");
    }

    if (efficiency.successRate < 0.3 && history.length >= 10) {
      suggestions.push(`Низкая эффективность (${(efficiency.successRate * 100).toFixed(0)}%). Измени подход.`);
    }

    return suggestions;
  }

  /**
   * Создает сигнатуру действия
   */
  private createActionSignature(item: AgentHistoryItem): string {
    const action = item.decision.action;
    return `${action.name}:${action.args.elementId || action.args.url || 'none'}`;
  }

  /**
   * Сравнивает два массива
   */
  private arraysEqual(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    return a.every((val, idx) => val === b[idx]);
  }
}
