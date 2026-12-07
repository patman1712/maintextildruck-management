const accessKey = (shopId: string) => `shop-category-access-${shopId}`;

export function getCategoryAccess(shopId: string): Record<string, string> {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(accessKey(shopId)) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([, token]) => typeof token === 'string')
    ) as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveCategoryAccess(shopId: string, categoryId: string, token: string): void {
  sessionStorage.setItem(accessKey(shopId), JSON.stringify({
    ...getCategoryAccess(shopId),
    [categoryId]: token
  }));
}

export function categoryAccessHeaders(shopId: string): Record<string, string> {
  return { 'x-category-access': JSON.stringify(getCategoryAccess(shopId)) };
}
