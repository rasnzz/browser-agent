/**
 * Accessibility Tree Extractor
 * Извлекает интерактивные элементы используя Chrome Accessibility API
 * Основано на лучших практиках из HyperAgent (94% WebVoyager)
 */

import { Page, CDPSession } from "playwright";

export interface A11yElement {
  id: string;
  role: string;
  name?: string;
  description?: string;
  value?: string;
  backendNodeId?: number;
  tag?: string;
  selector?: string;
  isInteractive: boolean;
  isVisible: boolean;
  inViewport: boolean;
  boundingBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

interface AXNode {
  role?: { value: string };
  name?: { value: string };
  description?: { value: string };
  value?: { value: string };
  nodeId: string;
  backendDOMNodeId?: number;
  parentId?: string;
  childIds?: string[];
  ignored?: boolean;
}

/**
 * Роли интерактивных элементов из ARIA спецификации
 */
const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "radiogroup",
  "switch",
  "tab",
  "tablist",
  "menu",
  "menubar",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "slider",
  "spinbutton",
  "scrollbar",
]);

export class AccessibilityTreeExtractor {
  /**
   * Извлекает интерактивные элементы используя Accessibility API
   */
  async extractInteractiveElements(page: Page, waitForPopup: boolean = false): Promise<A11yElement[]> {
    try {
      // Если ожидаем попап, даем время на его появление
      if (waitForPopup) {
        // TODO: Вынести в конфиг timeouts.popupWaitMs
        await page.waitForTimeout(500);
      }
      
      // Получаем CDP сессию
      const cdpSession = await page.context().newCDPSession(page);
      
      // Включаем Accessibility domain
      await cdpSession.send("Accessibility.enable");
      
      // Даем время на построение accessibility tree
      // TODO: Вынести в конфиг timeouts.a11yTreeBuildMs
      await page.waitForTimeout(300);
      
      // Получаем полное accessibility дерево
      const { nodes } = await cdpSession.send("Accessibility.getFullAXTree") as { nodes: AXNode[] };
      
      console.log(`[A11y] Received ${nodes.length} nodes from Accessibility API`);
      
      // Фильтруем только интерактивные элементы
      const interactiveNodes = nodes.filter(node => {
        if (node.ignored) return false;
        const role = node.role?.value ?? "";
        return INTERACTIVE_ROLES.has(role);
      });
      
      console.log(`[A11y] Found ${interactiveNodes.length} interactive nodes`);
      
      // Получаем viewport для проверки видимости
      const viewport = page.viewportSize() ?? { width: 1280, height: 1100 };
      const scrollPosition = await page.evaluate(() => ({
        x: window.scrollX,
        y: window.scrollY
      }));
      
      // Обогащаем элементы дополнительной информацией
      const elements: A11yElement[] = [];
      let idCounter = 0;
      
      for (const node of interactiveNodes) {
        if (!node.backendDOMNodeId) continue;
        
        try {
          // Получаем bounding box через CDP
          const { model } = await cdpSession.send("DOM.getBoxModel", {
            backendNodeId: node.backendDOMNodeId
          }) as any;
          
          if (!model?.content) continue;
          
          const [x1, y1, x2, y2, x3, y3, x4, y4] = model.content;
          const x = Math.min(x1, x2, x3, x4);
          const y = Math.min(y1, y2, y3, y4);
          const width = Math.max(x1, x2, x3, x4) - x;
          const height = Math.max(y1, y2, y3, y4) - y;
          
          // Проверяем видимость
          const isVisible = width > 0 && height > 0;
          const inViewport = 
            x + width >= scrollPosition.x &&
            y + height >= scrollPosition.y &&
            x <= scrollPosition.x + viewport.width &&
            y <= scrollPosition.y + viewport.height;
          
          // Получаем tag name
          const { node: domNode } = await cdpSession.send("DOM.describeNode", {
            backendNodeId: node.backendDOMNodeId
          }) as any;
          
          const element: A11yElement = {
            id: `a11y-${idCounter++}`,
            role: node.role?.value ?? "unknown",
            name: node.name?.value,
            description: node.description?.value,
            value: node.value?.value,
            backendNodeId: node.backendDOMNodeId,
            tag: domNode?.nodeName?.toLowerCase(),
            isInteractive: true,
            isVisible,
            inViewport,
            boundingBox: { x, y, width, height }
          };
          
          elements.push(element);
        } catch (error) {
          // Пропускаем элементы, для которых не удалось получить информацию
          continue;
        }
      }
      
      await cdpSession.detach();
      
      return elements;
    } catch (error) {
      console.error("[A11y] Failed to extract accessibility tree:", error);
      return [];
    }
  }
  
  /**
   * Фильтрует элементы по viewport с расширенной зоной
   */
  filterByViewport(
    elements: A11yElement[],
    viewport: { width: number; height: number },
    scrollPosition: { x: number; y: number },
    expansion: number = 200
  ): A11yElement[] {
    const vpTop = scrollPosition.y - expansion;
    const vpBottom = scrollPosition.y + viewport.height + expansion;
    const vpLeft = scrollPosition.x - expansion;
    const vpRight = scrollPosition.x + viewport.width + expansion;
    
    return elements.filter(el => {
      if (!el.boundingBox) return false;
      
      const { x, y, width, height } = el.boundingBox;
      const right = x + width;
      const bottom = y + height;
      
      // Элемент хотя бы частично в расширенном viewport
      return !(
        bottom < vpTop ||
        y > vpBottom ||
        right < vpLeft ||
        x > vpRight
      );
    });
  }
  
  /**
   * Ранжирует элементы по важности для агента
   */
  rankElements(elements: A11yElement[]): A11yElement[] {
    return elements.sort((a, b) => {
      // 1. Элементы в viewport важнее
      if (a.inViewport !== b.inViewport) {
        return a.inViewport ? -1 : 1;
      }
      
      // 2. Приоритет по роли
      const rolePriority: Record<string, number> = {
        button: 10,
        link: 9,
        textbox: 8,
        searchbox: 8,
        combobox: 7,
        checkbox: 6,
        radio: 6,
        menuitem: 5,
      };
      
      const aPriority = rolePriority[a.role] ?? 0;
      const bPriority = rolePriority[b.role] ?? 0;
      
      if (aPriority !== bPriority) {
        return bPriority - aPriority;
      }
      
      // 3. Элементы с именем важнее
      if ((a.name?.length ?? 0) !== (b.name?.length ?? 0)) {
        return (b.name?.length ?? 0) - (a.name?.length ?? 0);
      }
      
      return 0;
    });
  }
}
