import { RecoveryConfig } from "../config/types.js";
import { AgentAction, AgentDecision, AgentHistoryItem } from "./types.js";
import { computeBoundedBackoffDelayMs } from "./backoff.js";

export interface RecoveryPlan {
  actions: AgentAction[];
  rationale: string[];
  shouldPause: boolean;
  strategy: string; // Название использованной стратегии
}

function containsAny(text: string, needles: string[]): boolean {
  const normalized = text.toLowerCase();
  return needles.some((item) => normalized.includes(item.toLowerCase()));
}

/**
 * Улучшенный Recovery Manager с интеллектуальными стратегиями восстановления
 */
export class RecoveryManager {
  private recoveryHistory: Map<string, { attempts: number; lastSuccess: number }>;

  public constructor(private readonly config: RecoveryConfig) {
    this.recoveryHistory = new Map();
  }

  public buildPlan(
    decision: AgentDecision,
    errorMessage: string,
    consecutiveFailures: number,
    history?: AgentHistoryItem[]
  ): RecoveryPlan {
    if (!this.config.enabled) {
      return {
        actions: [],
        rationale: ["Recovery отключен в конфиге"],
        shouldPause: false,
        strategy: "disabled"
      };
    }

    if (consecutiveFailures >= this.config.maxConsecutiveFailuresBeforePause) {
      return {
        actions: [],
        rationale: [
          `Достигнут лимит последовательных ошибок (${consecutiveFailures}); требуется ручная проверка и resume пользователем.`
        ],
        shouldPause: true,
        strategy: "pause"
      };
    }

    // Выбираем стратегию восстановления на основе типа ошибки и контекста
    const strategy = this.selectStrategy(decision, errorMessage, consecutiveFailures, history);
    return this.executeStrategy(strategy, decision, errorMessage, consecutiveFailures);
  }

  /**
   * Выбирает оптимальную стратегию восстановления
   */
  private selectStrategy(
    decision: AgentDecision,
    errorMessage: string,
    consecutiveFailures: number,
    history?: AgentHistoryItem[]
  ): string {
    const lowerError = errorMessage.toLowerCase();

    // 1. Transient ошибки (проверяем первыми, чтобы они имели приоритет)
    const isTransient = containsAny(lowerError, this.config.transientErrorKeywords);
    if (isTransient && this.config.retrySameActionOnTransientErrors) {
      return 'transient_error';
    }

    // 2. Timeout ошибки - элемент не найден или не кликабелен
    if (lowerError.includes('timeout') || lowerError.includes('timed out')) {
      if (decision.action.name === 'click') {
        return 'click_timeout';
      }
      if (decision.action.name === 'type') {
        return 'type_timeout';
      }
      return 'generic_timeout';
    }

    // 3. Detached элемент - страница изменилась
    if (lowerError.includes('detached') || lowerError.includes('context was destroyed')) {
      return 'detached_element';
    }

    // 4. Элемент не видим
    if (lowerError.includes('not visible') || lowerError.includes('hidden')) {
      return 'element_not_visible';
    }

    // 5. Элемент перекрыт другим элементом
    if (lowerError.includes('intercept') || lowerError.includes('covered')) {
      return 'element_covered';
    }

    // 6. Навигационные ошибки
    if (lowerError.includes('navigation') || lowerError.includes('net::err')) {
      return 'navigation_error';
    }

    // 7. Повторяющиеся ошибки на одном элементе
    if (consecutiveFailures >= 3 && history && history.length > 0) {
      const lastFailed = history.slice(-3).filter(h => !h.actionSucceeded);
      const sameElement = lastFailed.every(h => 
        h.decision.action.args.elementId === decision.action.args.elementId
      );
      if (sameElement) {
        return 'repeated_element_failure';
      }
    }

    // 8. По умолчанию
    return 'generic_recovery';
  }

  /**
   * Выполняет выбранную стратегию восстановления
   */
  private executeStrategy(
    strategy: string,
    decision: AgentDecision,
    errorMessage: string,
    consecutiveFailures: number
  ): RecoveryPlan {
    const actions: AgentAction[] = [];
    const rationale: string[] = [];
    const waitMs = this.computeBackoffWaitMs(consecutiveFailures);

    switch (strategy) {
      case 'click_timeout':
        // Элемент не кликабелен - пробуем разные подходы
        rationale.push(`Стратегия: click_timeout - элемент не кликабелен`);
        
        // 1. Ждем
        actions.push({ name: "wait", args: { ms: waitMs } });
        rationale.push(`Ожидание ${waitMs}ms для загрузки элемента`);
        
        // 2. Скроллим к элементу
        if (decision.action.args.elementId) {
          actions.push({
            name: "scroll",
            args: { direction: "down", amount: 300 }
          });
          rationale.push("Скролл для обеспечения видимости элемента");
        }
        
        // 3. Пробуем закрыть блокирующие попапы (только после 2+ ошибок)
        if (consecutiveFailures >= 2) {
          actions.push({ name: "press", args: { key: "Escape" } });
          rationale.push("Попытка закрыть блокирующий попап через Escape");
          actions.push({ name: "wait", args: { ms: 500 } });
        }
        break;

      case 'type_timeout':
        // Поле ввода недоступно
        rationale.push(`Стратегия: type_timeout - поле ввода недоступно`);
        
        actions.push({ name: "wait", args: { ms: waitMs } });
        rationale.push(`Ожидание ${waitMs}ms`);
        
        // Кликаем на поле перед вводом
        if (decision.action.args.elementId) {
          actions.push({
            name: "click",
            args: { elementId: decision.action.args.elementId }
          });
          rationale.push("Клик на поле ввода для активации");
          actions.push({ name: "wait", args: { ms: 300 } });
        }
        break;

      case 'detached_element':
        // Страница изменилась - нужен новый snapshot
        rationale.push(`Стратегия: detached_element - страница изменилась`);
        
        actions.push({ name: "wait", args: { ms: waitMs * 2 } });
        rationale.push(`Увеличенное ожидание ${waitMs * 2}ms для стабилизации DOM`);
        
        // Не повторяем действие - нужен новый snapshot
        break;

      case 'element_not_visible':
        // Элемент скрыт - скроллим
        rationale.push(`Стратегия: element_not_visible - элемент скрыт`);
        
        actions.push({
          name: "scroll",
          args: { direction: "down", amount: 500 }
        });
        rationale.push("Скролл вниз для поиска элемента");
        
        actions.push({ name: "wait", args: { ms: 500 } });
        break;

      case 'element_covered':
        // Элемент перекрыт - закрываем попапы
        rationale.push(`Стратегия: element_covered - элемент перекрыт`);
        
        actions.push({ name: "press", args: { key: "Escape" } });
        rationale.push("Закрытие перекрывающего попапа через Escape");
        
        actions.push({ name: "wait", args: { ms: 800 } });
        rationale.push("Ожидание закрытия попапа");
        
        // Повторяем действие
        if (this.config.retrySameActionOnTransientErrors) {
          actions.push(decision.action);
          rationale.push("Повтор действия после закрытия попапа");
        }
        break;

      case 'navigation_error':
        // Ошибка навигации - ждем дольше
        rationale.push(`Стратегия: navigation_error - проблема с загрузкой страницы`);
        
        actions.push({ name: "wait", args: { ms: waitMs * 3 } });
        rationale.push(`Увеличенное ожидание ${waitMs * 3}ms для загрузки страницы`);
        break;

      case 'repeated_element_failure':
        // Повторяющиеся ошибки на одном элементе - пропускаем его
        rationale.push(`Стратегия: repeated_element_failure - элемент ${decision.action.args.elementId} постоянно недоступен`);
        rationale.push("РЕКОМЕНДАЦИЯ: Выбрать альтернативный элемент на следующем шаге");
        
        actions.push({ name: "wait", args: { ms: waitMs } });
        break;

      case 'transient_error':
        // Временная ошибка - просто повторяем
        rationale.push(`Стратегия: transient_error - временная ошибка`);
        
        actions.push({ name: "wait", args: { ms: waitMs } });
        rationale.push(`Ожидание ${waitMs}ms`);
        
        if (this.config.retrySameActionOnTransientErrors) {
          actions.push(decision.action);
          rationale.push("Повтор действия");
        }
        break;

      case 'generic_recovery':
      default:
        // Базовая стратегия
        rationale.push(`Стратегия: generic_recovery - базовое восстановление`);
        
        actions.push({ name: "wait", args: { ms: waitMs } });
        rationale.push(`Ожидание ${waitMs}ms`);
        
        if (["click", "type", "press"].includes(decision.action.name)) {
          actions.push({
            name: "scroll",
            args: { direction: "down", amount: this.config.scrollRecoveryAmount }
          });
          rationale.push("Корректирующий скролл");
        }
        break;
    }

    const deduplicated = this.deduplicateActions(actions);

    return {
      actions: deduplicated.slice(0, this.config.maxAutoRecoveryActions),
      rationale,
      shouldPause: false,
      strategy
    };
  }

  private computeBackoffWaitMs(consecutiveFailures: number): number {
    return computeBoundedBackoffDelayMs({
      baseDelayMs: this.config.waitMsAfterFailure,
      attempt: consecutiveFailures,
      multiplier: this.config.backoffMultiplier,
      maxDelayMs: this.config.maxWaitMsAfterFailure,
      jitterRatio: this.config.jitterRatio
    });
  }

  private deduplicateActions(actions: AgentAction[]): AgentAction[] {
    const deduplicated: AgentAction[] = [];
    let previousSignature = "";

    for (const action of actions) {
      const signature = `${action.name}:${this.stableStringify(action.args)}`;
      if (signature === previousSignature) {
        continue;
      }
      deduplicated.push(action);
      previousSignature = signature;
    }

    return deduplicated;
  }

  private stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => this.stableStringify(item)).join(",")}]`;
    }

    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${this.stableStringify(nested)}`).join(",")}}`;
  }
}
