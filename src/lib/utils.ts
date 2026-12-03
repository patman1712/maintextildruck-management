import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Prüft, ob ein Auftrag per Vorkasse/Überweisung bestellt und noch nicht bezahlt ist.
 * Solche Aufträge dürfen erst nach Zahlungseingang bestellt werden.
 */
export function isVorkasseUnpaid(order: any): boolean {
  if (!order) return false;
  const method = String(order.paymentMethod || order.payment_method || '').toLowerCase().trim();
  const isVorkasse = method === 'vorkasse' || method === 'advance' || method === 'bank_transfer'
    || method === 'überweisung' || method === 'uberweisung'
    || method.includes('vorkass') || method.includes('uberweis') || method.includes('bank');
  if (!isVorkasse) return false;
  const status = String(order.paymentStatus || order.payment_status || 'pending').toLowerCase().trim();
  return !(status === 'paid' || status === 'completed');
}
