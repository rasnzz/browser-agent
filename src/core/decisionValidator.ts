import { AgentDecision, PageSnapshot } from "../core/types.js";

/**
 * Валидатор решений агента
 * Проверяет решения на здравый смысл перед выполнением
 */
export class DecisionValidator {
  /**
   * Валидирует решение агента
   */
  public validate(
    decision: AgentDecision,
    snapshot: PageSnapshot,
    task: string
  ): {
    valid: boolean;
    issues: string[];
    warnings: string[];
  } {
    const issues: string[] = [];
    const warnings: string[] = [];

    // 1. Проверяем что действие имеет смысл
    if (decision.action.name === "finish" && snapshot.elements.length > 0) {
      // Проверяем не рано ли завершать задачу
      const taskLower = task.toLowerCase();
      if (taskLower.includes("найди") || taskLower.includes("откликнись")) {
        warnings.push("Завершение задачи может быть преждевременным");
      }
    }

    // 2. Проверяем элемент для клика
    if (decision.action.name === "click") {
      const elementId = decision.action.args.elementId as string;
      const element = snapshot.elements.find(e => e.id === elementId);
      
      if (!element) {
        issues.push(`Элемент ${elementId} не найден в снапшоте`);
      } else {
        if (element.disabled) {
          issues.push(`Элемент ${elementId} отключен (disabled)`);
        }
        if (!element.inViewport) {
          warnings.push(`Элемент ${elementId} вне viewport - может быть недоступен`);
        }
      }
    }

    // 3. Проверяем элемент для ввода текста
    if (decision.action.name === "type") {
      const elementId = decision.action.args.elementId as string;
      const text = decision.action.args.text as string;
      const element = snapshot.elements.find(e => e.id === elementId);
      
      if (!element) {
        issues.push(`Элемент ${elementId} не найден в снапшоте`);
      } else {
        const isInputField = ['input', 'textarea'].includes(element.tag) || 
                            ['textbox', 'combobox', 'searchbox'].includes(element.role);
        if (!isInputField) {
          issues.push(`Элемент ${elementId} не является полем ввода`);
        }
        if (!text || text.trim().length === 0) {
          warnings.push("Попытка ввести пустой текст");
        }
      }
    }

    // 4. Проверяем навигацию
    if (decision.action.name === "navigate") {
      const url = decision.action.args.url as string;
      if (!url || url.trim().length === 0) {
        issues.push("Пустой URL для навигации");
      }
      
      // Проверяем что URL отличается от текущего
      if (url === snapshot.url) {
        warnings.push("Навигация на текущую страницу");
      }
    }

    // 5. Проверяем уровень риска
    if ((decision.riskLevel === "destructive" || decision.riskLevel === "financial" || decision.riskLevel === "external_send") 
        && !decision.requiresConfirmation) {
      warnings.push("Высокий риск без запроса подтверждения");
    }

    // 6. Проверяем reasoning
    if (!decision.reasoning || decision.reasoning.trim().length < 10) {
      warnings.push("Слишком короткое обоснование решения");
    }

    return {
      valid: issues.length === 0,
      issues,
      warnings
    };
  }

  /**
   * Проверяет соответствие решения задаче
   */
  public checkTaskAlignment(
    decision: AgentDecision,
    task: string,
    snapshot: PageSnapshot
  ): {
    aligned: boolean;
    confidence: number;
    reason: string;
  } {
    const taskLower = task.toLowerCase();
    const reasoning = decision.reasoning.toLowerCase();

    // Извлекаем ключевые слова из задачи
    const taskKeywords = taskLower
      .split(/\s+/)
      .filter(w => w.length > 3)
      .filter(w => !['найди', 'найти', 'открой', 'откройся', 'перейди'].includes(w));

    // Проверяем упоминание ключевых слов в reasoning
    let matchedKeywords = 0;
    for (const keyword of taskKeywords) {
      if (reasoning.includes(keyword)) {
        matchedKeywords++;
      }
    }

    const confidence = taskKeywords.length > 0 
      ? matchedKeywords / taskKeywords.length 
      : 0.5;

    if (confidence < 0.3) {
      return {
        aligned: false,
        confidence,
        reason: "Решение слабо связано с задачей"
      };
    }

    return {
      aligned: true,
      confidence,
      reason: "Решение соответствует задаче"
    };
  }
}
