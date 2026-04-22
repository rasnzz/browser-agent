import { PageSnapshot } from "../core/types.js";

/**
 * Анализатор структуры страницы
 * Понимает семантику и назначение различных частей страницы
 */
export class PageStructureAnalyzer {
  /**
   * Анализирует структуру страницы
   */
  public analyze(snapshot: PageSnapshot): {
    pageType: string;
    mainContent: string[];
    navigation: string[];
    forms: string[];
    actions: string[];
    dataDisplay: string[];
    complexity: number;
    recommendations: string[];
  } {
    const elements = snapshot.elements;
    const url = snapshot.url;
    const text = snapshot.textExcerpt.toLowerCase();

    const mainContent: string[] = [];
    const navigation: string[] = [];
    const forms: string[] = [];
    const actions: string[] = [];
    const dataDisplay: string[] = [];
    const recommendations: string[] = [];

    // Классифицируем элементы по назначению
    for (const element of elements) {
      const elementText = `${element.text} ${element.ariaLabel}`.toLowerCase();

      // Навигация
      if (element.tag === 'a' || element.role === 'link') {
        navigation.push(element.id);
      }

      // Формы
      if (['input', 'textarea', 'select'].includes(element.tag) || 
          ['textbox', 'combobox', 'searchbox'].includes(element.role)) {
        forms.push(element.id);
      }

      // Действия (кнопки)
      if (element.tag === 'button' || element.role === 'button') {
        actions.push(element.id);
      }

      // Основной контент
      if (element.region === 'main' || ['h1', 'h2', 'h3'].includes(element.tag)) {
        mainContent.push(element.id);
      }

      // Отображение данных
      if (['table', 'list', 'listitem'].includes(element.role) || 
          ['ul', 'ol', 'dl', 'table'].includes(element.tag)) {
        dataDisplay.push(element.id);
      }
    }

    // Определяем тип страницы
    const pageType = this.detectPageType(url, text, elements);

    // Рассчитываем сложность
    const complexity = this.calculateComplexity(elements, forms, actions);

    // Генерируем рекомендации
    if (forms.length > 5) {
      recommendations.push("Страница содержит много форм - будь внимателен при выборе полей");
    }

    if (actions.length > 20) {
      recommendations.push("Много кнопок на странице - используй текст и aria-label для точного выбора");
    }

    if (complexity > 0.7) {
      recommendations.push("Сложная страница - действуй осторожно и проверяй результаты");
    }

    if (mainContent.length === 0) {
      recommendations.push("Не найден основной контент - возможно страница еще загружается");
    }

    return {
      pageType,
      mainContent,
      navigation,
      forms,
      actions,
      dataDisplay,
      complexity,
      recommendations
    };
  }

  /**
   * Определяет тип страницы ТОЛЬКО по содержимому (без хардкода URL)
   */
  private detectPageType(url: string, text: string, elements: any[]): string {
    const textLower = text.toLowerCase();

    // Проверяем содержимое страницы
    if (textLower.includes('корзина') || textLower.includes('cart')) return 'cart';
    if (textLower.includes('оформление заказа') || textLower.includes('checkout')) return 'checkout';
    
    const hasAddToCart = elements.some(e => {
      const t = (e.text + ' ' + e.ariaLabel).toLowerCase();
      return t.includes('в корзину') || t.includes('add to cart');
    });
    if (hasAddToCart) return 'product';

    const hasSearchField = elements.some(e => 
      e.inputType === 'search' || e.role === 'searchbox'
    );
    if (hasSearchField && textLower.includes('результат')) return 'search';
    
    if (textLower.includes('вакансии') || textLower.includes('vacancies') || textLower.includes('jobs')) return 'vacancy_list';
    if (textLower.includes('войти') || textLower.includes('login') || textLower.includes('signin')) return 'login';
    if (textLower.includes('регистрация') || textLower.includes('register')) return 'register';
    if (textLower.includes('профиль') || textLower.includes('profile') || textLower.includes('account')) return 'profile';

    // Проверяем количество форм
    const inputCount = elements.filter(e => 
      ['input', 'textarea'].includes(e.tag)
    ).length;
    if (inputCount >= 5) return 'form';

    // Проверяем списки
    const hasListItems = text.includes('вакансия') || text.includes('vacancy') ||
                         text.includes('товар') || text.includes('product');
    if (hasListItems) return 'listing';

    return 'unknown';
  }

  /**
   * Рассчитывает сложность страницы
   */
  private calculateComplexity(
    elements: any[],
    forms: string[],
    actions: string[]
  ): number {
    let complexity = 0;

    // Базовая сложность от количества элементов
    complexity += Math.min(elements.length / 100, 0.3);

    // Сложность от форм
    complexity += Math.min(forms.length / 20, 0.3);

    // Сложность от действий
    complexity += Math.min(actions.length / 30, 0.2);

    // Сложность от вложенности (попапы, модалы)
    const hasPopups = elements.some(e => e.region === 'main' && e.zIndex && e.zIndex > 50);
    if (hasPopups) {
      complexity += 0.2;
    }

    return Math.min(complexity, 1.0);
  }

  /**
   * Находит основные точки взаимодействия
   */
  public findInteractionPoints(snapshot: PageSnapshot): {
    primaryActions: string[];
    secondaryActions: string[];
    inputFields: string[];
    navigationLinks: string[];
  } {
    const elements = snapshot.elements;
    const primaryActions: string[] = [];
    const secondaryActions: string[] = [];
    const inputFields: string[] = [];
    const navigationLinks: string[] = [];

    for (const element of elements) {
      const text = `${element.text} ${element.ariaLabel}`.toLowerCase();

      // Первичные действия (целевые кнопки)
      if (element.tag === 'button' || element.role === 'button') {
        const isPrimary = text.includes('купить') || text.includes('buy') ||
                         text.includes('заказать') || text.includes('order') ||
                         text.includes('откликнуться') || text.includes('apply') ||
                         text.includes('отправить') || text.includes('submit') ||
                         text.includes('подтвердить') || text.includes('confirm');
        
        if (isPrimary) {
          primaryActions.push(element.id);
        } else {
          secondaryActions.push(element.id);
        }
      }

      // Поля ввода
      if (['input', 'textarea'].includes(element.tag) || 
          ['textbox', 'combobox', 'searchbox'].includes(element.role)) {
        inputFields.push(element.id);
      }

      // Навигационные ссылки
      if (element.tag === 'a' || element.role === 'link') {
        navigationLinks.push(element.id);
      }
    }

    return {
      primaryActions,
      secondaryActions,
      inputFields,
      navigationLinks
    };
  }

  /**
   * Определяет следующий логический шаг
   */
  public suggestNextStep(
    snapshot: PageSnapshot,
    task: string,
    currentStep: number
  ): {
    suggestion: string;
    reasoning: string;
    confidence: number;
  } {
    const structure = this.analyze(snapshot);
    const taskLower = task.toLowerCase();

    // Если это первый шаг и есть поиск
    if (currentStep === 1 && structure.forms.length > 0) {
      const hasSearch = snapshot.elements.some(e => 
        e.inputType === 'search' || e.role === 'searchbox'
      );
      
      if (hasSearch && (taskLower.includes('найди') || taskLower.includes('найти'))) {
        return {
          suggestion: "Используй поле поиска для начала",
          reasoning: "Задача требует поиска, на странице есть поле поиска",
          confidence: 0.9
        };
      }
    }

    // Если есть формы и задача требует ввода
    if (structure.forms.length > 0 && 
        (taskLower.includes('заполни') || taskLower.includes('введи'))) {
      return {
        suggestion: "Заполни форму на странице",
        reasoning: "Задача требует ввода данных, на странице есть формы",
        confidence: 0.8
      };
    }

    // Если есть первичные действия
    const interactions = this.findInteractionPoints(snapshot);
    if (interactions.primaryActions.length > 0) {
      return {
        suggestion: "Выполни целевое действие (кнопка купить/откликнуться/отправить)",
        reasoning: "На странице есть целевые кнопки действий",
        confidence: 0.7
      };
    }

    // По умолчанию
    return {
      suggestion: "Изучи страницу и выбери релевантный элемент",
      reasoning: "Структура страницы неясна, требуется анализ",
      confidence: 0.5
    };
  }
}
