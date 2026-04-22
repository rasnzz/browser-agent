/**
 * Система метрик для отслеживания производительности агента
 */
export class MetricsCollector {
  private metrics: {
    totalSteps: number;
    successfulActions: number;
    failedActions: number;
    totalTime: number;
    actionTimes: Map<string, number[]>;
    errorTypes: Map<string, number>;
    recoveryAttempts: number;
    recoverySuccesses: number;
    popupsClosed: number;
    popupsInteracted: number;
    elementsClicked: number;
    textTyped: number;
    navigations: number;
    scrolls: number;
  };

  constructor() {
    this.metrics = {
      totalSteps: 0,
      successfulActions: 0,
      failedActions: 0,
      totalTime: 0,
      actionTimes: new Map(),
      errorTypes: new Map(),
      recoveryAttempts: 0,
      recoverySuccesses: 0,
      popupsClosed: 0,
      popupsInteracted: 0,
      elementsClicked: 0,
      textTyped: 0,
      navigations: 0,
      scrolls: 0
    };
  }

  /**
   * Записывает успешное действие
   */
  public recordSuccess(actionName: string, durationMs: number): void {
    this.metrics.totalSteps++;
    this.metrics.successfulActions++;
    this.recordActionTime(actionName, durationMs);

    // Специфичные счетчики
    switch (actionName) {
      case 'click':
        this.metrics.elementsClicked++;
        break;
      case 'type':
        this.metrics.textTyped++;
        break;
      case 'navigate':
        this.metrics.navigations++;
        break;
      case 'scroll':
        this.metrics.scrolls++;
        break;
    }
  }

  /**
   * Записывает неудачное действие
   */
  public recordFailure(actionName: string, errorMessage: string, durationMs: number): void {
    this.metrics.totalSteps++;
    this.metrics.failedActions++;
    this.recordActionTime(actionName, durationMs);

    // Классифицируем ошибку
    const errorType = this.classifyError(errorMessage);
    const count = this.metrics.errorTypes.get(errorType) || 0;
    this.metrics.errorTypes.set(errorType, count + 1);
  }

  /**
   * Записывает попытку восстановления
   */
  public recordRecovery(success: boolean): void {
    this.metrics.recoveryAttempts++;
    if (success) {
      this.metrics.recoverySuccesses++;
    }
  }

  /**
   * Записывает работу с попапами
   */
  public recordPopupAction(closed: number, interacted: number): void {
    this.metrics.popupsClosed += closed;
    this.metrics.popupsInteracted += interacted;
  }

  /**
   * Записывает время действия
   */
  private recordActionTime(actionName: string, durationMs: number): void {
    if (!this.metrics.actionTimes.has(actionName)) {
      this.metrics.actionTimes.set(actionName, []);
    }
    this.metrics.actionTimes.get(actionName)!.push(durationMs);
    this.metrics.totalTime += durationMs;
  }

  /**
   * Классифицирует ошибку
   */
  private classifyError(errorMessage: string): string {
    const msg = errorMessage.toLowerCase();
    
    if (msg.includes('timeout')) return 'timeout';
    if (msg.includes('detached')) return 'detached';
    if (msg.includes('not visible')) return 'not_visible';
    if (msg.includes('not clickable')) return 'not_clickable';
    if (msg.includes('navigation')) return 'navigation';
    if (msg.includes('not found')) return 'not_found';
    
    return 'other';
  }

  /**
   * Получает статистику
   */
  public getStatistics(): {
    successRate: number;
    avgStepTime: number;
    mostCommonError: string | null;
    recoveryRate: number;
    actionBreakdown: Record<string, number>;
    avgActionTimes: Record<string, number>;
  } {
    const successRate = this.metrics.totalSteps > 0
      ? this.metrics.successfulActions / this.metrics.totalSteps
      : 0;

    const avgStepTime = this.metrics.totalSteps > 0
      ? this.metrics.totalTime / this.metrics.totalSteps
      : 0;

    // Находим самую частую ошибку
    let mostCommonError: string | null = null;
    let maxCount = 0;
    for (const [error, count] of this.metrics.errorTypes) {
      if (count > maxCount) {
        maxCount = count;
        mostCommonError = error;
      }
    }

    const recoveryRate = this.metrics.recoveryAttempts > 0
      ? this.metrics.recoverySuccesses / this.metrics.recoveryAttempts
      : 0;

    // Разбивка по действиям
    const actionBreakdown: Record<string, number> = {
      clicks: this.metrics.elementsClicked,
      types: this.metrics.textTyped,
      navigations: this.metrics.navigations,
      scrolls: this.metrics.scrolls,
      popupsClosed: this.metrics.popupsClosed,
      popupsInteracted: this.metrics.popupsInteracted
    };

    // Средние времена действий
    const avgActionTimes: Record<string, number> = {};
    for (const [action, times] of this.metrics.actionTimes) {
      const avg = times.reduce((a, b) => a + b, 0) / times.length;
      avgActionTimes[action] = Math.round(avg);
    }

    return {
      successRate: Math.round(successRate * 100) / 100,
      avgStepTime: Math.round(avgStepTime),
      mostCommonError,
      recoveryRate: Math.round(recoveryRate * 100) / 100,
      actionBreakdown,
      avgActionTimes
    };
  }

  /**
   * Выводит отчет
   */
  public printReport(): void {
    const stats = this.getStatistics();
    
    console.log('\n' + '═'.repeat(80));
    console.log('📊 МЕТРИКИ ПРОИЗВОДИТЕЛЬНОСТИ');
    console.log('═'.repeat(80));
    console.log(`Всего шагов: ${this.metrics.totalSteps}`);
    console.log(`Успешных: ${this.metrics.successfulActions} (${(stats.successRate * 100).toFixed(1)}%)`);
    console.log(`Неудачных: ${this.metrics.failedActions}`);
    console.log(`Среднее время шага: ${stats.avgStepTime}ms`);
    console.log(`\nВосстановления: ${this.metrics.recoveryAttempts} (успешных: ${(stats.recoveryRate * 100).toFixed(1)}%)`);
    
    if (stats.mostCommonError) {
      console.log(`Самая частая ошибка: ${stats.mostCommonError}`);
    }
    
    console.log('\nДействия:');
    console.log(`  Кликов: ${stats.actionBreakdown.clicks}`);
    console.log(`  Ввод текста: ${stats.actionBreakdown.types}`);
    console.log(`  Навигаций: ${stats.actionBreakdown.navigations}`);
    console.log(`  Прокруток: ${stats.actionBreakdown.scrolls}`);
    console.log(`  Попапов закрыто: ${stats.actionBreakdown.popupsClosed}`);
    console.log(`  Попапов использовано: ${stats.actionBreakdown.popupsInteracted}`);
    
    console.log('\nСредние времена:');
    for (const [action, time] of Object.entries(stats.avgActionTimes)) {
      console.log(`  ${action}: ${time}ms`);
    }
    
    console.log('═'.repeat(80) + '\n');
  }

  /**
   * Сбрасывает метрики
   */
  public reset(): void {
    this.metrics = {
      totalSteps: 0,
      successfulActions: 0,
      failedActions: 0,
      totalTime: 0,
      actionTimes: new Map(),
      errorTypes: new Map(),
      recoveryAttempts: 0,
      recoverySuccesses: 0,
      popupsClosed: 0,
      popupsInteracted: 0,
      elementsClicked: 0,
      textTyped: 0,
      navigations: 0,
      scrolls: 0
    };
  }
}
