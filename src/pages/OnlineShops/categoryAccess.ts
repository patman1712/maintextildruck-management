const accessKey = (shopId: string) => `shop-category-access-${shopId}`;

// Gültigkeitsdauer im Client: an die serverseitige Token-Laufzeit (12 h) angelehnt.
// Wichtig: Der Kategoriezugriff wird – wie der Warenkorb – in localStorage gehalten,
// damit ein gespeicherter Warenkorb mit passwortgeschützten Artikeln nicht am
// serverseitigen Kategorie-Guard scheitert (Tab-Wechsel/Neuladen/schließen).
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

interface StoredAccess {
  token: string;
  expiresAt: number;
}

function readStore(shopId: string): Record<string, StoredAccess> {
  try {
    const parsed = JSON.parse(localStorage.getItem(accessKey(shopId)) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const now = Date.now();
    const result: Record<string, StoredAccess> = {};
    for (const [categoryId, value] of Object.entries(parsed as Record<string, any>)) {
      const entry = value as any;
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.token === 'string' &&
        typeof entry.expiresAt === 'number' &&
        entry.expiresAt > now
      ) {
        result[categoryId] = { token: entry.token, expiresAt: entry.expiresAt };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function getCategoryAccess(shopId: string): Record<string, string> {
  const store = readStore(shopId);
  return Object.fromEntries(Object.entries(store).map(([categoryId, entry]) => [categoryId, entry.token]));
}

export function saveCategoryAccess(shopId: string, categoryId: string, token: string): void {
  const store = readStore(shopId);
  store[categoryId] = { token, expiresAt: Date.now() + TOKEN_TTL_MS };
  try {
    localStorage.setItem(accessKey(shopId), JSON.stringify(store));
  } catch {
    // Speicher voll / privater Modus – Zugriff gilt dann nur für die aktuelle Anfrage.
  }
}

export function categoryAccessHeaders(shopId: string): Record<string, string> {
  return { 'x-category-access': JSON.stringify(getCategoryAccess(shopId)) };
}
