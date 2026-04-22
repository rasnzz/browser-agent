# Site Knowledge Storage

This directory stores learned knowledge about websites that the agent has visited.

## Structure

Each website gets its own JSON file named after its domain:
- `eda.yandex.ru.json` - Knowledge about Яндекс.Еда
- `ozon.ru.json` - Knowledge about Ozon
- `wildberries.ru.json` - Knowledge about Wildberries

## Knowledge Format

```json
{
  "domain": "eda.yandex.ru",
  "name": "Яндекс.Еда",
  "pages": [
    {
      "url": "https://eda.yandex.ru/restaurant/123",
      "pageType": "vendor",
      "elements": [
        {
          "selector": "[aria-label='Добавить в корзину']",
          "role": "add_to_cart",
          "description": "Button to add item to cart",
          "confidence": 0.9,
          "successCount": 5,
          "failureCount": 0,
          "lastUsed": "2026-04-21T08:00:00.000Z",
          "patterns": ["[aria-label='Добавить в корзину']", ".add-to-cart-button"]
        }
      ],
      "navigation": {
        "toCart": "/cart",
        "toCheckout": "/checkout"
      },
      "popups": [],
      "lastVisited": "2026-04-21T08:00:00.000Z",
      "visitCount": 3
    }
  ],
  "commonPatterns": {
    "searchField": ["input[type='search']", "[placeholder*='Поиск']"],
    "addToCartButton": ["[aria-label*='корзину']", ".add-button"]
  },
  "uiFramework": "react",
  "cssFramework": "custom",
  "version": 1,
  "createdAt": "2026-04-21T07:00:00.000Z",
  "updatedAt": "2026-04-21T08:00:00.000Z"
}
```

## How It Works

1. **Learning**: As the agent interacts with websites, it learns:
   - Element selectors that work reliably
   - Page structure and navigation paths
   - Common patterns (search fields, buttons, etc.)
   - UI/CSS frameworks used

2. **Confidence**: Each learned element has a confidence score (0-1):
   - Increases with successful uses
   - Decreases with failures
   - Elements with low confidence are eventually removed

3. **Patterns**: Multiple selectors for the same element:
   - Primary selector (most reliable)
   - Alternative selectors (fallbacks)
   - Helps when site structure changes

4. **Cleanup**: Old knowledge (not used for 30+ days) is automatically removed

## Benefits

- **Faster execution**: Agent knows where to find elements
- **Higher success rate**: Uses proven selectors
- **Adaptability**: Learns from failures and updates knowledge
- **Persistence**: Knowledge survives between sessions

## Privacy

All knowledge is stored locally. No data is sent to external servers.
