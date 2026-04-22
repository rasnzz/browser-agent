import { PageSnapshot } from "../core/types.js";

/**
 * Кэш снапшотов страниц
 * Оптимизирует повторные запросы к одним и тем же страницам
 */
export class SnapshotCache {
  private cache: Map<string, { snapshot: PageSnapshot; timestamp: number }> = new Map();
  private readonly maxAge: number = 30000; // 30 секунд
  private readonly maxSize: number = 10;
  private hits: number = 0;
  private misses: number = 0;

  /**
   * Сохраняет снапшот в кэш
   */
  public set(url: string, snapshot: PageSnapshot): void {
    // Очищаем старые записи если кэш переполнен
    if (this.cache.size >= this.maxSize) {
      const oldestKey = this.findOldestEntry();
      if (oldestKey) {
        this.cache.delete(oldestKey);
      }
    }

    this.cache.set(url, {
      snapshot,
      timestamp: Date.now()
    });
  }

  /**
   * Получает снапшот из кэша
   */
  public get(url: string): PageSnapshot | null {
    const entry = this.cache.get(url);
    
    if (!entry) {
      this.misses++;
      return null;
    }

    // Проверяем не устарел ли снапшот
    const age = Date.now() - entry.timestamp;
    if (age > this.maxAge) {
      this.cache.delete(url);
      this.misses++;
      return null;
    }

    this.hits++;
    return entry.snapshot;
  }

  /**
   * Проверяет есть ли актуальный снапшот в кэше
   */
  public has(url: string): boolean {
    return this.get(url) !== null;
  }

  /**
   * Очищает кэш
   */
  public clear(): void {
    this.cache.clear();
    this.hits = 0;
    this.misses = 0;
  }

  /**
   * Удаляет устаревшие записи
   */
  public cleanup(): void {
    const now = Date.now();
    const keysToDelete: string[] = [];

    for (const [key, entry] of this.cache) {
      if (now - entry.timestamp > this.maxAge) {
        keysToDelete.push(key);
      }
    }

    for (const key of keysToDelete) {
      this.cache.delete(key);
    }
  }

  /**
   * Находит самую старую запись
   */
  private findOldestEntry(): string | null {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;

    for (const [key, entry] of this.cache) {
      if (entry.timestamp < oldestTime) {
        oldestTime = entry.timestamp;
        oldestKey = key;
      }
    }

    return oldestKey;
  }

  /**
   * Получает статистику кэша
   */
  public getStatistics(): {
    size: number;
    maxSize: number;
    hitRate: number;
  } {
    const totalRequests = this.hits + this.misses;
    const hitRate = totalRequests > 0 ? this.hits / totalRequests : 0;
    
    return {
      size: this.cache.size,
      maxSize: this.maxSize,
      hitRate: Math.round(hitRate * 100) / 100 // Округляем до 2 знаков
    };
  }
}
