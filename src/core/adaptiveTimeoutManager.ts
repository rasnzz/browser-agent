/**
 * Адаптивная система таймаутов
 * Автоматически подстраивает таймауты на основе производительности сайта
 */
export class AdaptiveTimeoutManager {
  private sitePerformance: Map<string, {
    avgLoadTime: number;
    avgActionTime: number;
    samples: number;
  }> = new Map();

  private readonly minTimeout = 3000;
  private readonly maxTimeout = 15000;
  private readonly defaultTimeout = 10000;

  /**
   * Записывает время загрузки страницы
   */
  public recordPageLoad(url: string, loadTimeMs: number): void {
    const domain = this.extractDomain(url);
    const perf = this.sitePerformance.get(domain) || {
      avgLoadTime: 0,
      avgActionTime: 0,
      samples: 0
    };

    // Скользящее среднее
    perf.avgLoadTime = (perf.avgLoadTime * perf.samples + loadTimeMs) / (perf.samples + 1);
    perf.samples++;
    
    this.sitePerformance.set(domain, perf);
  }

  /**
   * Записывает время выполнения действия
   */
  public recordActionTime(url: string, actionTimeMs: number): void {
    const domain = this.extractDomain(url);
    const perf = this.sitePerformance.get(domain) || {
      avgLoadTime: 0,
      avgActionTime: 0,
      samples: 0
    };

    perf.avgActionTime = (perf.avgActionTime * perf.samples + actionTimeMs) / (perf.samples + 1);
    
    this.sitePerformance.set(domain, perf);
  }

  /**
   * Получает рекомендуемый таймаут для сайта
   */
  public getRecommendedTimeout(url: string): number {
    const domain = this.extractDomain(url);
    const perf = this.sitePerformance.get(domain);

    if (!perf || perf.samples < 3) {
      return this.defaultTimeout;
    }

    // Таймаут = среднее время * 1.5 + буфер 2 секунды
    const avgTime = Math.max(perf.avgLoadTime, perf.avgActionTime);
    const recommended = avgTime * 1.5 + 2000;

    // Ограничиваем min/max
    return Math.max(this.minTimeout, Math.min(this.maxTimeout, recommended));
  }

  /**
   * Определяет медленный ли сайт
   */
  public isSiteSlow(url: string): boolean {
    const domain = this.extractDomain(url);
    const perf = this.sitePerformance.get(domain);

    if (!perf || perf.samples < 3) {
      return false;
    }

    // Сайт считается медленным если среднее время > 5 секунд
    return perf.avgLoadTime > 5000 || perf.avgActionTime > 5000;
  }

  /**
   * Получает статистику по сайту
   */
  public getSiteStats(url: string): {
    avgLoadTime: number;
    avgActionTime: number;
    samples: number;
    recommendedTimeout: number;
    isSlow: boolean;
  } | null {
    const domain = this.extractDomain(url);
    const perf = this.sitePerformance.get(domain);

    if (!perf) {
      return null;
    }

    return {
      avgLoadTime: Math.round(perf.avgLoadTime),
      avgActionTime: Math.round(perf.avgActionTime),
      samples: perf.samples,
      recommendedTimeout: this.getRecommendedTimeout(url),
      isSlow: this.isSiteSlow(url)
    };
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
   * Очищает статистику
   */
  public clear(): void {
    this.sitePerformance.clear();
  }
}
