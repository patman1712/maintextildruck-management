import crypto from 'crypto';
import type { Request } from 'express';
import db from '../db.js';

export type CategoryAccessMap = Record<string, string>;

export function hashCategoryPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyCategoryPassword(password: string, storedHash: string): boolean {
  try {
    const [saltHex, hashHex] = storedHash.split(':');
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    if (!salt.length || !expected.length) return false;
    const actual = crypto.scryptSync(password, salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function readCategoryAccess(value: unknown): CategoryAccessMap {
  if (!value || typeof value !== 'string' || value.length > 20000) return {};
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed)
        .filter(([categoryId, token]) =>
          categoryId.length <= 100 && typeof token === 'string' && token.length <= 200
        )
    ) as CategoryAccessMap;
  } catch {
    return {};
  }
}

export function categoryAccessFromRequest(req: Request, bodyValue?: unknown): CategoryAccessMap {
  const fromHeader = readCategoryAccess(req.get('x-category-access'));
  const fromBody = bodyValue && typeof bodyValue === 'object' && !Array.isArray(bodyValue)
    ? readCategoryAccess(JSON.stringify(bodyValue))
    : {};
  return { ...fromHeader, ...fromBody };
}

export function issueCategoryAccessToken(categoryId: string): string {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
  db.prepare('DELETE FROM shop_category_access_tokens WHERE expires_at <= ?').run(new Date().toISOString());
  db.prepare(`
    INSERT INTO shop_category_access_tokens (token_hash, category_id, expires_at)
    VALUES (?, ?, ?)
  `).run(tokenHash, categoryId, expiresAt);
  return token;
}

export function hasCategoryAccess(categoryId: string, access: CategoryAccessMap): boolean {
  const token = access[categoryId];
  if (!token) return false;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  return Boolean(db.prepare(`
    SELECT 1
    FROM shop_category_access_tokens
    WHERE token_hash = ? AND category_id = ? AND expires_at > ?
  `).get(tokenHash, categoryId, new Date().toISOString()));
}

function hasCategoryAndParentAccess(shopId: string, categoryId: string, access: CategoryAccessMap): boolean {
  let currentId: string | null = categoryId;
  const seen = new Set<string>();
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId);
    const category = db.prepare(
      'SELECT id, parent_id, password_hash FROM shop_categories WHERE id = ? AND shop_id = ?'
    ).get(currentId, shopId) as { id: string; parent_id: string | null; password_hash: string | null } | undefined;
    if (!category) return false;
    if (category.password_hash && !hasCategoryAccess(category.id, access)) return false;
    currentId = category.parent_id;
  }
  return true;
}

export function canAccessAssignmentCategories(
  shopId: string,
  assignmentId: string,
  access: CategoryAccessMap
): boolean {
  const categories = db.prepare(`
    SELECT sc.id, sc.password_hash
    FROM shop_categories sc
    JOIN shop_product_assignments spa ON spa.shop_id = sc.shop_id
    LEFT JOIN shop_product_assignment_categories spac
      ON spac.shop_product_assignment_id = spa.id AND spac.category_id = sc.id
    WHERE spa.shop_id = ? AND spa.id = ?
      AND (spa.category_id = sc.id OR spac.category_id = sc.id)
  `).all(shopId, assignmentId) as any[];
  if (!categories.length) return true;
  return categories.some(category =>
    hasCategoryAndParentAccess(shopId, category.id, access)
  );
}

export function filterProductsByCategoryAccess(
  shopId: string,
  products: any[],
  access: CategoryAccessMap
): any[] {
  if (!products.length) return products;
  const assignmentIds = products
    .map(product => String(product.assignment_id || ''))
    .filter(Boolean);
  const categoryRows = assignmentIds.length
    ? db.prepare(`
        SELECT spac.shop_product_assignment_id, sc.id, sc.password_hash
        FROM shop_product_assignment_categories spac
        JOIN shop_categories sc ON sc.id = spac.category_id AND sc.shop_id = ?
        WHERE spac.shop_product_assignment_id IN (${assignmentIds.map(() => '?').join(',')})
        UNION
        SELECT spa.id, sc.id, sc.password_hash
        FROM shop_product_assignments spa
        JOIN shop_categories sc ON sc.id = spa.category_id AND sc.shop_id = ?
        WHERE spa.shop_id = ? AND spa.id IN (${assignmentIds.map(() => '?').join(',')})
      `).all(shopId, ...assignmentIds, shopId, shopId, ...assignmentIds) as any[]
    : [];
  const byAssignment = new Map<string, any[]>();
  categoryRows.forEach(row => {
    const rows = byAssignment.get(row.shop_product_assignment_id) || [];
    rows.push(row);
    byAssignment.set(row.shop_product_assignment_id, rows);
  });

  return products.filter(product => {
    const categories = byAssignment.get(String(product.assignment_id || '')) || [];
    if (!categories.length) return true;
    return categories.some(category => hasCategoryAndParentAccess(shopId, category.id, access));
  });
}
