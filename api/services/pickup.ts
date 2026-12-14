// Individuelle Abhol-/Übergabeoptionen pro Shop.
// Jede Option beschreibt eine eigene Abhol-, Übergabe- oder Selbstabhol-Möglichkeit
// inkl. Gebühr und Mailtext. Die Optionsliste wird als JSON in
// shop_shipping_config.pickup_options (bzw. global_shipping_config.pickup_options)
// gespeichert. Die alten Einzelfelder (pickup_enabled/pickup_fee/
// pickup_email_template) bleiben als Fallback für Bestandsdaten erhalten.

export interface PickupOption {
    id: string;
    label: string;
    description: string;
    fee: number;
    email_template: string;
    enabled: boolean;
}

export const DEFAULT_PICKUP_LABEL = 'Abholung Packstation Main Textildruck';
export const DEFAULT_PICKUP_DESCRIPTION = 'Du holst deine Bestellung persönlich bei uns ab. Du erhältst einen Code + Fachnummer, sobald deine Bestellung fertig ist.';

// Robuste Umwandlung eines beliebigen Wertes in einen Wahrheitswert (0/1/"1"/true).
export const isEnabledFlag = (value: any): boolean =>
    value === true || value === 1 || String(value) === '1' || String(value).toLowerCase() === 'true';

// Validiert und normalisiert eine Optionsliste aus dem Request-Body.
export function normalizePickupOptions(input: any): PickupOption[] {
    if (!Array.isArray(input)) return [];
    return input
        .filter((o) => o && typeof o === 'object')
        .map((o, idx) => ({
            id: String(o.id || `pickup-${Date.now().toString(36)}-${idx}`).trim(),
            label: String(o.label ?? '').trim(),
            description: String(o.description ?? '').trim(),
            fee: Number.isFinite(Number(o.fee)) ? Number(o.fee) : 0,
            email_template: typeof o.email_template === 'string' ? o.email_template : '',
            enabled: !!o.enabled,
        }));
}

// Liest die gespeicherten Optionen. Ist noch keine Liste vorhanden, wird aus den
// bisherigen Einzelfeldern genau eine Option gebildet (Bestandsdaten-Kompatibilität).
export function parsePickupOptions(row: any): PickupOption[] {
    let options: PickupOption[] = [];
    if (row?.pickup_options) {
        try {
            const parsed = typeof row.pickup_options === 'string' ? JSON.parse(row.pickup_options) : row.pickup_options;
            if (Array.isArray(parsed)) options = normalizePickupOptions(parsed);
        } catch { /* ungültiges JSON ignorieren */ }
    }
    if (options.length === 0 && row && isEnabledFlag(row.pickup_enabled)) {
        options = [{
            id: 'pickup-legacy',
            label: DEFAULT_PICKUP_LABEL,
            description: DEFAULT_PICKUP_DESCRIPTION,
            fee: Number(row.pickup_fee) || 0,
            email_template: typeof row.pickup_email_template === 'string' ? row.pickup_email_template : '',
            enabled: true,
        }];
    }
    return options;
}

// Nur die für Kunden sichtbaren (aktivierten) Optionen.
export const enabledPickupOptions = (row: any): PickupOption[] =>
    parsePickupOptions(row).filter((o) => o.enabled);

// Wählt die passende Option: bevorzugt die vom Kunden gewählte (optionId),
// sonst die erste aktivierte Shop-Option, sonst die globale Standardoption.
export function pickPickupOption(shopRow: any, globalRow: any, optionId?: string | null): PickupOption | null {
    const shopOptions = parsePickupOptions(shopRow || {});
    let opt = optionId ? shopOptions.find((o) => o.id === optionId) : undefined;
    if (!opt) opt = shopOptions.find((o) => o.enabled) || shopOptions[0];
    if (!opt) {
        const globalOptions = parsePickupOptions(globalRow || {});
        opt = globalOptions.find((o) => o.enabled) || globalOptions[0];
    }
    return opt || null;
}
