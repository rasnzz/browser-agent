import { Page } from "playwright";

/**
 * Детектор дубликатов элементов
 * Помогает избежать повторного выбора одних и тех же элементов
 */
export class DuplicateElementDetector {
  private interactedElements: Map<string, number> = new Map();

  /**
   * Отмечает элемент как использованный
   */
  public markAsUsed(elementId: string, selector: string, text: string): void {
    const signature = this.createSignature(selector, text);
    const count = this.interactedElements.get(signature) || 0;
    this.interactedElements.set(signature, count + 1);
  }

  /**
   * Проверяет был ли элемент уже использован
   */
  public wasUsed(selector: string, text: string): boolean {
    const signature = this.createSignature(selector, text);
    return this.interactedElements.has(signature);
  }

  /**
   * Получает количество использований элемента
   */
  public getUsageCount(selector: string, text: string): number {
    const signature = this.createSignature(selector, text);
    return this.interactedElements.get(signature) || 0;
  }

  /**
   * Создает уникальную сигнатуру элемента
   */
  private createSignature(selector: string, text: string): string {
    const normalizedText = text.toLowerCase().trim().slice(0, 50);
    return `${selector}:${normalizedText}`;
  }

  /**
   * Очищает историю
   */
  public clear(): void {
    this.interactedElements.clear();
  }

  /**
   * Получает статистику
   */
  public getStatistics(): {
    totalElements: number;
    mostUsedElement: { signature: string; count: number } | null;
  } {
    const totalElements = this.interactedElements.size;
    let mostUsedElement: { signature: string; count: number } | null = null;

    for (const [signature, count] of this.interactedElements) {
      if (!mostUsedElement || count > mostUsedElement.count) {
        mostUsedElement = { signature, count };
      }
    }

    return { totalElements, mostUsedElement };
  }
}
