import { Page } from "playwright";

/**
 * Визуальный отладчик для подсветки элементов на странице
 */
export class VisualDebugger {
  private enabled = true;

  public enable(): void {
    this.enabled = true;
  }

  public disable(): void {
    this.enabled = false;
  }

  /**
   * Подсвечивает все ранжированные элементы на странице
   */
  public async highlightRankedElements(
    page: Page,
    elements: Array<{ id: string; score: number; inViewport?: boolean }>
  ): Promise<void> {
    if (!this.enabled) return;

    try {
      await page.evaluate((elementsData) => {
        // Удаляем старые подсветки
        document.querySelectorAll('.agent-debug-highlight').forEach(el => el.remove());

        elementsData.forEach((elem, index) => {
          // Ищем элемент по data-agent-id
          const target = document.querySelector(`[data-agent-id="${elem.id}"]`);
          if (!target) return;

          const rect = target.getBoundingClientRect();
          
          // Создаем overlay для подсветки
          const overlay = document.createElement('div');
          overlay.className = 'agent-debug-highlight';
          overlay.style.cssText = `
            position: fixed;
            left: ${rect.left}px;
            top: ${rect.top}px;
            width: ${rect.width}px;
            height: ${rect.height}px;
            border: 2px solid ${elem.inViewport ? '#00ff00' : '#ff0000'};
            background: ${elem.inViewport ? 'rgba(0, 255, 0, 0.1)' : 'rgba(255, 0, 0, 0.1)'};
            pointer-events: none;
            z-index: 999999;
            box-sizing: border-box;
          `;

          // Добавляем метку с рангом
          const label = document.createElement('div');
          label.style.cssText = `
            position: absolute;
            top: -20px;
            left: 0;
            background: ${elem.inViewport ? '#00ff00' : '#ff0000'};
            color: white;
            padding: 2px 6px;
            font-size: 11px;
            font-family: monospace;
            border-radius: 3px;
            white-space: nowrap;
          `;
          label.textContent = `#${index + 1} ${elem.id} (${elem.score.toFixed(1)})`;
          overlay.appendChild(label);

          document.body.appendChild(overlay);
        });
      }, elements);

      // Держим подсветку 1.5 секунды
      await page.waitForTimeout(1500);
    } catch (error) {
      console.error('[VisualDebugger] Failed to highlight elements:', error);
    }
  }

  /**
   * Подсвечивает конкретный элемент перед кликом
   */
  public async highlightBeforeClick(
    page: Page,
    elementId: string,
    color: string = '#ff0000'
  ): Promise<void> {
    if (!this.enabled) return;

    try {
      await page.evaluate(({ id, highlightColor }) => {
        // Удаляем старые подсветки клика
        document.querySelectorAll('.agent-click-highlight, .agent-click-point').forEach(el => el.remove());

        const target = document.querySelector(`[data-agent-id="${id}"]`);
        if (!target) return;

        // ИСПРАВЛЕНИЕ: Получаем актуальные координаты элемента
        const rect = target.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        
        // Создаем пульсирующую подсветку элемента
        const overlay = document.createElement('div');
        overlay.className = 'agent-click-highlight';
        overlay.style.cssText = `
          position: fixed;
          left: ${rect.left - 10}px;
          top: ${rect.top - 10}px;
          width: ${rect.width + 20}px;
          height: ${rect.height + 20}px;
          border: 5px solid ${highlightColor};
          background: rgba(255, 0, 0, 0.15);
          pointer-events: none;
          z-index: 9999998;
          box-sizing: border-box;
          animation: agent-pulse 0.8s infinite;
          border-radius: 8px;
        `;

        // Создаем БОЛЬШУЮ точку клика в центре элемента
        const clickPoint = document.createElement('div');
        clickPoint.className = 'agent-click-point';
        clickPoint.style.cssText = `
          position: fixed;
          left: ${centerX - 40}px;
          top: ${centerY - 40}px;
          width: 80px;
          height: 80px;
          background: radial-gradient(circle, ${highlightColor} 0%, ${highlightColor} 30%, transparent 60%);
          border: 6px solid ${highlightColor};
          border-radius: 50%;
          pointer-events: none;
          z-index: 9999999;
          animation: agent-click-pulse 0.5s infinite;
          box-shadow: 0 0 40px ${highlightColor}, 0 0 80px ${highlightColor}, 0 0 120px ${highlightColor};
        `;
        
        // Добавляем внутреннюю точку для большей заметности
        const innerPoint = document.createElement('div');
        innerPoint.style.cssText = `
          position: absolute;
          left: 50%;
          top: 50%;
          transform: translate(-50%, -50%);
          width: 20px;
          height: 20px;
          background: white;
          border-radius: 50%;
          animation: agent-inner-pulse 0.5s infinite;
        `;
        clickPoint.appendChild(innerPoint);

        // Добавляем CSS анимацию
        if (!document.getElementById('agent-debug-styles')) {
          const style = document.createElement('style');
          style.id = 'agent-debug-styles';
          style.textContent = `
            @keyframes agent-pulse {
              0%, 100% { opacity: 1; transform: scale(1); }
              50% { opacity: 0.6; transform: scale(1.03); }
            }
            @keyframes agent-click-pulse {
              0% { opacity: 1; transform: scale(1); }
              50% { opacity: 0.7; transform: scale(1.4); }
              100% { opacity: 1; transform: scale(1); }
            }
            @keyframes agent-inner-pulse {
              0% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
              50% { opacity: 0.5; transform: translate(-50%, -50%) scale(1.5); }
              100% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
            }
          `;
          document.head.appendChild(style);
        }

        // Добавляем метку с ID элемента
        const label = document.createElement('div');
        label.style.cssText = `
          position: absolute;
          top: -35px;
          left: 50%;
          transform: translateX(-50%);
          background: ${highlightColor};
          color: white;
          padding: 6px 12px;
          font-size: 14px;
          font-weight: bold;
          font-family: monospace;
          border-radius: 6px;
          white-space: nowrap;
          box-shadow: 0 2px 10px rgba(0,0,0,0.5);
        `;
        label.textContent = `🎯 CLICK ${id}`;
        overlay.appendChild(label);

        document.body.appendChild(overlay);
        document.body.appendChild(clickPoint);
      }, { id: elementId, highlightColor: color });

      // Держим подсветку 2 секунды перед кликом (чтобы было видно)
      await page.waitForTimeout(2000);
    } catch (error) {
      console.error('[VisualDebugger] Failed to highlight click target:', error);
    }
  }

  /**
   * Очищает все подсветки
   */
  public async clearHighlights(page: Page): Promise<void> {
    try {
      await page.evaluate(() => {
        document.querySelectorAll('.agent-debug-highlight, .agent-click-highlight').forEach(el => el.remove());
      });
    } catch (error) {
      // Ignore
    }
  }

  /**
   * Показывает информацию о попапе
   */
  public async highlightPopup(page: Page): Promise<void> {
    if (!this.enabled) return;

    try {
      await page.evaluate(() => {
        // Ищем попапы
        const popups = Array.from(document.querySelectorAll('[class*="modal"], [class*="Modal"], [class*="popup"], [class*="Popup"], [class*="dialog"], [class*="Dialog"]'));
        
        popups.forEach((popup) => {
          const rect = popup.getBoundingClientRect();
          
          const overlay = document.createElement('div');
          overlay.className = 'agent-debug-highlight';
          overlay.style.cssText = `
            position: fixed;
            left: ${rect.left}px;
            top: ${rect.top}px;
            width: ${rect.width}px;
            height: ${rect.height}px;
            border: 3px dashed #ff00ff;
            background: rgba(255, 0, 255, 0.05);
            pointer-events: none;
            z-index: 999998;
            box-sizing: border-box;
          `;

          const label = document.createElement('div');
          label.style.cssText = `
            position: absolute;
            top: 5px;
            left: 5px;
            background: #ff00ff;
            color: white;
            padding: 4px 8px;
            font-size: 12px;
            font-weight: bold;
            font-family: monospace;
            border-radius: 4px;
          `;
          label.textContent = 'POPUP/MODAL';
          overlay.appendChild(label);

          document.body.appendChild(overlay);
        });
      });

      await page.waitForTimeout(1000);
    } catch (error) {
      console.error('[VisualDebugger] Failed to highlight popup:', error);
    }
  }

  /**
   * Показывает что агент видит - топ элементы с их score и причинами
   */
  public async showAgentVision(
    page: Page,
    elements: Array<{ 
      id: string; 
      score: number; 
      reasons: string[];
      text?: string;
      inViewport?: boolean;
    }>,
    task: string
  ): Promise<void> {
    if (!this.enabled) return;

    try {
      // Показываем информационную панель
      await page.evaluate(({ elementsData, taskText }) => {
        // Удаляем старую панель
        document.querySelectorAll('.agent-vision-panel').forEach(el => el.remove());

        // Создаем панель
        const panel = document.createElement('div');
        panel.className = 'agent-vision-panel';
        panel.style.cssText = `
          position: fixed;
          top: 10px;
          right: 10px;
          width: 400px;
          max-height: 80vh;
          background: rgba(0, 0, 0, 0.9);
          color: white;
          padding: 15px;
          font-family: monospace;
          font-size: 11px;
          border-radius: 8px;
          z-index: 10000000;
          overflow-y: auto;
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
        `;

        // Заголовок
        const header = document.createElement('div');
        header.style.cssText = `
          font-size: 14px;
          font-weight: bold;
          margin-bottom: 10px;
          color: #00ff00;
          border-bottom: 2px solid #00ff00;
          padding-bottom: 5px;
        `;
        header.textContent = '🤖 AGENT VISION';
        panel.appendChild(header);

        // Задача
        const taskDiv = document.createElement('div');
        taskDiv.style.cssText = `
          margin-bottom: 15px;
          padding: 8px;
          background: rgba(0, 100, 255, 0.2);
          border-left: 3px solid #0066ff;
          border-radius: 4px;
        `;
        taskDiv.innerHTML = `<strong>TASK:</strong> ${taskText}`;
        panel.appendChild(taskDiv);

        // Элементы
        const elementsTitle = document.createElement('div');
        elementsTitle.style.cssText = `
          font-weight: bold;
          margin-bottom: 8px;
          color: #ffff00;
        `;
        elementsTitle.textContent = `TOP ${elementsData.length} ELEMENTS:`;
        panel.appendChild(elementsTitle);

        elementsData.forEach((elem, index) => {
          const elemDiv = document.createElement('div');
          elemDiv.style.cssText = `
            margin-bottom: 10px;
            padding: 8px;
            background: ${elem.inViewport ? 'rgba(0, 255, 0, 0.1)' : 'rgba(255, 0, 0, 0.1)'};
            border-left: 3px solid ${elem.inViewport ? '#00ff00' : '#ff0000'};
            border-radius: 4px;
            cursor: pointer;
          `;
          
          elemDiv.innerHTML = `
            <div style="font-weight: bold; color: ${elem.inViewport ? '#00ff00' : '#ff0000'};">
              #${index + 1} ${elem.id} (score: ${elem.score.toFixed(1)})
            </div>
            ${elem.text ? `<div style="color: #ccc; margin-top: 3px;">Text: "${elem.text.substring(0, 50)}${elem.text.length > 50 ? '...' : ''}"</div>` : ''}
            <div style="color: #aaa; margin-top: 3px; font-size: 10px;">
              ${elem.reasons.join(', ')}
            </div>
          `;

          // При клике на элемент - подсвечиваем его на странице
          elemDiv.addEventListener('click', () => {
            const target = document.querySelector(`[data-agent-id="${elem.id}"]`);
            if (target) {
              target.scrollIntoView({ behavior: 'smooth', block: 'center' });
              
              // Временная подсветка
              const rect = target.getBoundingClientRect();
              const flash = document.createElement('div');
              flash.style.cssText = `
                position: fixed;
                left: ${rect.left - 5}px;
                top: ${rect.top - 5}px;
                width: ${rect.width + 10}px;
                height: ${rect.height + 10}px;
                border: 4px solid #ffff00;
                background: rgba(255, 255, 0, 0.3);
                pointer-events: none;
                z-index: 9999999;
                animation: flash-pulse 0.5s ease-out;
              `;
              document.body.appendChild(flash);
              setTimeout(() => flash.remove(), 500);
            }
          });

          panel.appendChild(elemDiv);
        });

        // Добавляем CSS для анимации
        if (!document.getElementById('agent-vision-styles')) {
          const style = document.createElement('style');
          style.id = 'agent-vision-styles';
          style.textContent = `
            @keyframes flash-pulse {
              0% { opacity: 1; transform: scale(1); }
              100% { opacity: 0; transform: scale(1.1); }
            }
            .agent-vision-panel::-webkit-scrollbar {
              width: 8px;
            }
            .agent-vision-panel::-webkit-scrollbar-track {
              background: rgba(255, 255, 255, 0.1);
              border-radius: 4px;
            }
            .agent-vision-panel::-webkit-scrollbar-thumb {
              background: rgba(255, 255, 255, 0.3);
              border-radius: 4px;
            }
          `;
          document.head.appendChild(style);
        }

        document.body.appendChild(panel);
      }, { elementsData: elements, taskText: task });

      // Также подсвечиваем элементы на странице
      await this.highlightRankedElements(page, elements);
    } catch (error) {
      console.error('[VisualDebugger] Failed to show agent vision:', error);
    }
  }

  /**
   * Показывает текущее действие агента
   */
  public async showCurrentAction(
    page: Page,
    action: string,
    elementId?: string
  ): Promise<void> {
    if (!this.enabled) return;

    try {
      await page.evaluate(({ actionText, elemId }) => {
        // Удаляем старое уведомление
        document.querySelectorAll('.agent-action-notification').forEach(el => el.remove());

        // Создаем уведомление
        const notification = document.createElement('div');
        notification.className = 'agent-action-notification';
        notification.style.cssText = `
          position: fixed;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          background: rgba(0, 0, 0, 0.95);
          color: #00ff00;
          padding: 20px 30px;
          font-family: monospace;
          font-size: 16px;
          font-weight: bold;
          border-radius: 10px;
          z-index: 10000001;
          box-shadow: 0 4px 30px rgba(0, 255, 0, 0.3);
          border: 2px solid #00ff00;
          animation: action-fade-in 0.3s ease-out;
        `;
        notification.textContent = `⚡ ${actionText}`;

        // Добавляем CSS для анимации
        if (!document.getElementById('agent-action-styles')) {
          const style = document.createElement('style');
          style.id = 'agent-action-styles';
          style.textContent = `
            @keyframes action-fade-in {
              0% { opacity: 0; transform: translate(-50%, -50%) scale(0.8); }
              100% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
            }
          `;
          document.head.appendChild(style);
        }

        document.body.appendChild(notification);

        // Автоматически удаляем через 2 секунды
        setTimeout(() => notification.remove(), 2000);
      }, { actionText: action, elemId: elementId });
    } catch (error) {
      console.error('[VisualDebugger] Failed to show action:', error);
    }
  }
}
