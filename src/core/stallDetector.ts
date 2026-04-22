/**
 * Stall Detector - определяет зависание агента
 * Основано на OpenBrowser с улучшениями
 */

export interface StallDetectorConfig {
  maxRepeatedActions: number;
  maxRepeatedPages: number;
  windowSize: number;
  maxStagnantPages: number;
}

const DEFAULT_CONFIG: StallDetectorConfig = {
  maxRepeatedActions: 3,
  maxRepeatedPages: 3,
  windowSize: 10,
  maxStagnantPages: 5,
};

export interface StallCheckResult {
  stuck: boolean;
  reason?: string;
  severity: number; // 0 = не застрял, 1 = легкое, 2 = среднее, 3 = критическое
}

interface PageFingerprint {
  url: string;
  elementCount: number;
  scrollY: number;
}

/**
 * Эскалирующие предупреждения при зависании
 */
const ESCALATING_WARNINGS = [
  {
    threshold: 5,
    severity: 1,
    message:
      "⚠️ Ты повторяешь похожие действия. Попробуй другой подход:\n" +
      "- Кликни на другой элемент\n" +
      "- Используй поиск на странице\n" +
      "- Попробуй альтернативный путь навигации",
  },
  {
    threshold: 8,
    severity: 2,
    message:
      "⚠️⚠️ ВНИМАНИЕ: Ты застрял в цикле! ОБЯЗАТЕЛЬНО измени подход:\n" +
      "- Перейди на совершенно другую страницу\n" +
      "- Используй принципиально другую стратегию\n" +
      "- Если текущий подход не работает, используй finish для отчета",
  },
  {
    threshold: 12,
    severity: 3,
    message:
      "🚨 КРИТИЧНО: Ты застрял на много шагов. Этот подход НЕ РАБОТАЕТ.\n" +
      "Ты ДОЛЖЕН:\n" +
      "1. Использовать finish чтобы сообщить что задача не может быть выполнена\n" +
      "2. Перейти на совершенно другой сайт или страницу\n" +
      "3. Попробовать радикально другой метод взаимодействия\n" +
      "НЕ ПОВТОРЯЙ те же действия снова!",
  },
];

export class StallDetector {
  private actionHistory: string[] = [];
  private pageHistory: PageFingerprint[] = [];
  private totalRepetitions = 0;
  private config: StallDetectorConfig;

  constructor(config?: Partial<StallDetectorConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Записывает действие агента
   */
  recordAction(actionName: string, args: Record<string, unknown>): void {
    const hash = this.normalizeActionHash(actionName, args);
    this.actionHistory.push(hash);

    // Сохраняем только окно
    if (this.actionHistory.length > this.config.windowSize * 2) {
      this.actionHistory = this.actionHistory.slice(-this.config.windowSize * 2);
    }
  }

  /**
   * Записывает состояние страницы
   */
  recordPage(url: string, elementCount: number, scrollY: number): void {
    this.pageHistory.push({ url, elementCount, scrollY });

    if (this.pageHistory.length > this.config.windowSize * 2) {
      this.pageHistory = this.pageHistory.slice(-this.config.windowSize * 2);
    }
  }

  /**
   * Проверяет, застрял ли агент
   */
  isStuck(): StallCheckResult {
    // Проверка 1: Повторяющиеся действия
    const actionRepetitions = this.countTrailingRepetitions(this.actionHistory);
    if (actionRepetitions >= this.config.maxRepeatedActions) {
      this.totalRepetitions += actionRepetitions;
      return {
        stuck: true,
        reason: `Одно и то же действие повторено ${actionRepetitions} раз`,
        severity: this.getSeverity(actionRepetitions),
      };
    }

    // Проверка 2: Цикл из 2 действий (A -> B -> A -> B)
    if (this.actionHistory.length >= 4) {
      const last4 = this.actionHistory.slice(-4);
      if (last4[0] === last4[2] && last4[1] === last4[3]) {
        this.totalRepetitions += 2;
        return {
          stuck: true,
          reason: "Обнаружен цикл действий (чередование двух действий)",
          severity: this.getSeverity(this.totalRepetitions),
        };
      }
    }

    // Проверка 3: Цикл из 3 действий (A -> B -> C -> A -> B -> C)
    if (this.actionHistory.length >= 6) {
      const last6 = this.actionHistory.slice(-6);
      if (
        last6[0] === last6[3] &&
        last6[1] === last6[4] &&
        last6[2] === last6[5]
      ) {
        this.totalRepetitions += 3;
        return {
          stuck: true,
          reason: "Обнаружен 3-шаговый цикл действий",
          severity: this.getSeverity(this.totalRepetitions),
        };
      }
    }

    // Проверка 4: Застревание на одной странице
    const stagnantCount = this.countStagnantPages();
    if (stagnantCount >= this.config.maxStagnantPages) {
      this.totalRepetitions += stagnantCount;
      return {
        stuck: true,
        reason: `Страница не меняется ${stagnantCount} шагов подряд (тот же URL и структура)`,
        severity: this.getSeverity(stagnantCount),
      };
    }

    return { stuck: false, severity: 0 };
  }

  /**
   * Получает предупреждающее сообщение для агента
   */
  getWarningMessage(): string {
    const result = this.isStuck();
    if (!result.stuck) {
      return "";
    }

    const warning = this.getEscalatingWarning();
    return `${result.reason}\n\n${warning}`;
  }

  /**
   * Сбрасывает историю
   */
  reset(): void {
    this.actionHistory = [];
    this.pageHistory = [];
    this.totalRepetitions = 0;
  }

  /**
   * Получает общее количество повторений
   */
  getTotalRepetitions(): number {
    return this.totalRepetitions;
  }

  // ── Приватные методы ──

  /**
   * Нормализует действие в хеш для сравнения
   */
  private normalizeActionHash(
    actionName: string,
    args: Record<string, unknown>
  ): string {
    switch (actionName) {
      case "click":
        // Для клика важен только ID элемента
        return `click:${args.elementId}`;

      case "type":
        // Для ввода важен элемент и текст
        return `type:${args.elementId}:${args.text}`;

      case "navigate":
        // Для навигации важен только URL
        return `navigate:${args.url}`;

      case "scroll":
        // Для скролла важно направление
        return `scroll:${args.direction}`;

      case "wait":
        return "wait";

      case "finish":
        return "finish";

      default:
        // Для остальных - полная сериализация
        return `${actionName}:${JSON.stringify(args)}`;
    }
  }

  /**
   * Считает количество одинаковых элементов в конце массива
   */
  private countTrailingRepetitions(history: string[]): number {
    if (history.length === 0) return 0;

    const last = history[history.length - 1];
    let count = 0;

    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i] === last) {
        count++;
      } else {
        break;
      }
    }

    return count;
  }

  /**
   * Считает количество шагов на застывшей странице
   */
  private countStagnantPages(): number {
    if (this.pageHistory.length < 2) return 0;

    const latest = this.pageHistory[this.pageHistory.length - 1];
    if (!latest) return 0;
    
    let count = 1;

    for (let i = this.pageHistory.length - 2; i >= 0; i--) {
      const page = this.pageHistory[i];
      if (!page) continue;

      // Проверяем что URL тот же
      if (page.url !== latest.url) break;

      // Проверяем что количество элементов примерно то же (±5% или ±10 элементов)
      const diff = Math.abs(latest.elementCount - page.elementCount);
      const threshold = Math.max(10, Math.floor(latest.elementCount * 0.05));

      if (diff > threshold) break;

      count++;
    }

    return count;
  }

  /**
   * Определяет уровень серьезности по количеству повторений
   */
  private getSeverity(repetitions: number): number {
    if (repetitions >= 12) return 3;
    if (repetitions >= 8) return 2;
    if (repetitions >= 5) return 1;
    return 0;
  }

  /**
   * Получает эскалирующее предупреждение
   */
  private getEscalatingWarning(): string {
    let bestWarning = ESCALATING_WARNINGS[0];
    if (!bestWarning) {
      return "Попробуй другой подход";
    }

    for (const warning of ESCALATING_WARNINGS) {
      if (this.totalRepetitions >= warning.threshold) {
        bestWarning = warning;
      }
    }

    return bestWarning.message;
  }
}
