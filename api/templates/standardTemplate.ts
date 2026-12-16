/**
 * Standard-Vorlage für Custom-Design-Templates (Warenkorb-ZIP-Download).
 *
 * Enthält die Einstiegsdatei (index.html) sowie das Stylesheet (assets/style.css).
 * Alle Platzhalter im Format {{...}} werden beim Rendern im Shop ersetzt.
 *
 * Hinweis: Die Einstiegs-HTML verweist per <link rel="stylesheet" href="assets/style.css">
 * auf das Stylesheet. Beim Upload eines ZIP-Pakets werden relative Pfade automatisch
 * auf /shop-assets/<shopId>/ aufgelöst.
 */

export const STANDARD_TEMPLATE_ENTRY = `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{{shop_name}}</title>
  <link rel="stylesheet" href="assets/style.css" />
</head>
<body>

<!-- ============================================================
     LAYOUT: Rahmen für ALLE Seiten. {{content}} ist der Platzhalter
     für den jeweiligen Seiteninhalt.
     ============================================================ -->
<template data-page="layout">
  <div class="tpl-announcement">Offizieller Fanshop</div>

  <header class="tpl-header">
    <a class="tpl-brand" href="{{shop_url}}">
      {{#logo_url}}<img src="{{logo_url}}" alt="{{shop_name}}" class="tpl-logo">{{/logo_url}}
      {{^logo_url}}<span class="tpl-brand-text">{{shop_name}}</span>{{/logo_url}}
    </a>
    <nav class="tpl-nav">
      <a href="{{shop_url}}">Start</a>
      {{#categories}}<a href="{{url}}">{{name}}</a>{{/categories}}
      <a href="{{shop_url}}/cart">Warenkorb ({{cart_count}})</a>
    </nav>
  </header>

  <main class="tpl-main">
    {{content}}
  </main>

  <footer class="tpl-footer">
    <div class="tpl-footer-grid">
      <div>
        <h4>{{shop_name}}</h4>
        {{#contact_phone}}<p>Tel: {{contact_phone}}</p>{{/contact_phone}}
        {{#opening_hours}}<p>{{opening_hours}}</p>{{/opening_hours}}
        {{#contact_email}}<p>{{contact_email}}</p>{{/contact_email}}
      </div>
      <div>
        <h4>Information</h4>
        <a href="{{shop_url}}/page/impressum">Impressum</a>
        <a href="{{shop_url}}/page/datenschutz">Datenschutz</a>
        <a href="{{shop_url}}/page/ueber-uns">Über uns</a>
      </div>
      <div>
        <h4>Service</h4>
        <a href="{{shop_url}}/page/kontakt">Kontakt</a>
        <a href="{{shop_url}}/page/widerrufsrecht">Widerrufsrecht</a>
        <a href="{{shop_url}}/page/versand">Versand &amp; Zahlung</a>
        <a href="{{shop_url}}/page/agb">AGB</a>
      </div>
    </div>
    <p class="tpl-copy">{{shop_name}} &copy; {{year}} – Alle Preise inkl. gesetzl. MwSt.</p>
  </footer>
</template>

<!-- ============================================================
     STARTSEITE
     ============================================================ -->
<template data-page="home">
  <section class="tpl-hero">
    <h1>{{shop_name}}</h1>
    {{#welcome_text}}<p>{{welcome_text}}</p>{{/welcome_text}}
  </section>

  <section class="tpl-section">
    <h2>Unsere Produkte</h2>
    <div class="tpl-grid">
      {{#products}}
        <a class="tpl-card" href="{{url}}">
          {{#image}}<img src="{{image}}" alt="{{name}}" loading="lazy">{{/image}}
          <h3>{{name}}</h3>
          <span class="tpl-price">{{price}} €</span>
        </a>
      {{/products}}
    </div>
  </section>
</template>

<!-- ============================================================
     KATEGORIESEITE
     ============================================================ -->
<template data-page="category">
  <section class="tpl-section">
    <h1>{{category_name}}</h1>
    <div class="tpl-grid">
      {{#products}}
        <a class="tpl-card" href="{{url}}">
          {{#image}}<img src="{{image}}" alt="{{name}}" loading="lazy">{{/image}}
          <h3>{{name}}</h3>
          <span class="tpl-price">{{price}} €</span>
        </a>
      {{/products}}
    </div>
  </section>
</template>

<!-- ============================================================
     PRODUKTSEITE – {{content}} bleibt erhalten (Auswahl, Preise, Warenkorb)
     ============================================================ -->
<template data-page="product">
  <section class="tpl-section">
    {{content}}
  </section>
</template>

<!-- ============================================================
     WARENKORB – {{content}} MUSS erhalten bleiben (Warenkorb-Logik)
     ============================================================ -->
<template data-page="cart">
  <section class="tpl-section">
    <h1>Warenkorb</h1>
    {{content}}
  </section>
</template>

<!-- ============================================================
     CHECKOUT – {{content}} MUSS erhalten bleiben (Bestell-/PayPal-Logik)
     ============================================================ -->
<template data-page="checkout">
  <section class="tpl-section">
    {{content}}
  </section>
</template>

<!-- ============================================================
     BESTELLABSCHLUSS (order_success) – OPTIONAL.
     Wird nach erfolgreicher Bestellung angezeigt. Fehlt dieser Block,
     wird automatisch die native Bestellabschlussseite des Shops verwendet.
     Alle Werte stammen aus der gespeicherten Bestellung.
     ============================================================ -->
<template data-page="order_success">
  <section class="tpl-section tpl-narrow">
    <div class="tpl-success-head">
      <div class="tpl-success-badge">✓</div>
      <h1>Vielen Dank für deine Bestellung!</h1>
      <p>Bestellung <strong>#{{order_number}}</strong> ist bei uns eingegangen.</p>
    </div>

    <div class="tpl-status">
      <strong>{{payment_status_label}}</strong>
      {{#payment_pending}} – Bitte schließe die Zahlung noch ab.{{/payment_pending}}
      {{#payment_failed}} – Die Zahlung ist fehlgeschlagen.{{/payment_failed}}
      {{#payment_cancelled}} – Die Zahlung wurde abgebrochen.{{/payment_cancelled}}
    </div>

    {{#is_vorkasse}}
    <div class="tpl-bank">
      <h3>Zahlungsinformationen (Vorkasse)</h3>
      {{#bank_name}}<p><strong>Empfänger:</strong> {{bank_name}}</p>{{/bank_name}}
      {{#bank_iban}}<p><strong>IBAN:</strong> {{bank_iban}}</p>{{/bank_iban}}
      {{#bank_bic}}<p><strong>BIC:</strong> {{bank_bic}}</p>{{/bank_bic}}
      <p><strong>Verwendungszweck:</strong> {{purpose}}</p>
      <p><strong>Betrag:</strong> {{total}}</p>
    </div>
    {{/is_vorkasse}}

    <h2>Bestellübersicht</h2>
    <ul class="tpl-meta">
      <li><span>Bestellnummer</span><strong>{{order_number}}</strong></li>
      <li><span>Bestelldatum</span><strong>{{order_date}}</strong></li>
      <li><span>Bestellstatus</span><strong>{{order_status_label}}</strong></li>
      <li><span>Zahlungsstatus</span><strong>{{payment_status_label}}</strong></li>
      <li><span>Zahlungsart</span><strong>{{payment_method_label}}</strong></li>
      <li><span>Versandart</span><strong>{{shipping_method_label}}</strong></li>
      {{#delivery_time}}<li><span>Lieferzeit</span><strong>{{delivery_time}}</strong></li>{{/delivery_time}}
      <li><span>Kunde</span><strong>{{customer_name}}</strong></li>
    </ul>

    <h2>Rechnungsadresse</h2>
    <p>{{customer_name}}<br>{{billing_address}}</p>

    <h2>Lieferadresse</h2>
    <p>{{shipping_address}}</p>

    <h2>Bestellte Artikel</h2>
    <div class="tpl-order-items">
      {{#order_items}}
      <div class="tpl-order-item">
        {{#image}}<img src="{{image}}" alt="{{name}}" loading="lazy">{{/image}}
        <div class="tpl-order-item-info">
          <strong>{{name}}</strong>
          {{#sku}}<span>Art.-Nr.: {{sku}}</span>{{/sku}}
          {{#variant}}<span>{{variant}}</span>{{/variant}}
          <span>{{quantity}} × {{unit_price}}</span>
        </div>
        <span class="tpl-order-item-total">{{total_price}}</span>
      </div>
      {{/order_items}}
    </div>

    <div class="tpl-totals">
      <div><span>Warenwert</span><span>{{subtotal}}</span></div>
      {{#has_discount}}<div><span>Rabatt{{#voucher_code}} ({{voucher_code}}){{/voucher_code}}</span><span>−{{discount}}</span></div>{{/has_discount}}
      <div><span>Versandkosten</span><span>{{shipping_cost}}</span></div>
      <div><span>Netto</span><span>{{net}}</span></div>
      <div><span>inkl. MwSt.</span><span>{{tax}}</span></div>
      <div class="tpl-total"><span>Gesamtbetrag</span><span>{{total}}</span></div>
    </div>

    <div class="tpl-actions">
      {{#is_logged_in}}<a class="tpl-btn" href="{{order_status_url}}">Bestellstatus ansehen</a>{{/is_logged_in}}
      {{#is_logged_in}}<a class="tpl-btn tpl-btn-ghost" href="{{account_url}}">Meine Bestellungen</a>{{/is_logged_in}}
      <a class="tpl-btn tpl-btn-ghost" href="{{shop_url}}">Zurück zum Shop</a>
    </div>
  </section>
</template>

<!-- ============================================================
     RECHTS-/INHALTSSEITEN (Impressum, Datenschutz, Über uns, Kontakt, …)
     ============================================================ -->
<template data-page="content">
  <section class="tpl-section tpl-narrow">
    <h1>{{content_title}}</h1>
    {{{content_body}}}
  </section>
</template>

</body>
</html>
`;

export const STANDARD_TEMPLATE_CSS = `:root {
  --tpl-primary: {{primary_color}};
  --tpl-secondary: {{secondary_color}};
}

* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: 'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif;
  color: #0f172a;
  background: #ffffff;
}

img { max-width: 100%; display: block; }

/* ---------- Announcement ---------- */
.tpl-announcement {
  background: var(--tpl-primary);
  color: var(--tpl-secondary);
  text-align: center;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 8px 16px;
}

/* ---------- Header ---------- */
.tpl-header {
  position: sticky;
  top: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 0 24px;
  height: 80px;
  background: #fff;
  border-bottom: 1px solid #e2e8f0;
}

.tpl-brand { display: flex; align-items: center; text-decoration: none; }
.tpl-logo { height: 48px; width: auto; object-fit: contain; }
.tpl-brand-text {
  font-size: 24px;
  font-weight: 900;
  font-style: italic;
  text-transform: uppercase;
  letter-spacing: -0.02em;
  color: var(--tpl-primary);
}

.tpl-nav { display: flex; align-items: center; gap: 22px; flex-wrap: wrap; }
.tpl-nav a {
  color: #334155;
  text-decoration: none;
  font-size: 13px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.tpl-nav a:hover { color: var(--tpl-primary); }

/* ---------- Layout ---------- */
.tpl-main { flex: 1; }

.tpl-section {
  max-width: 1200px;
  margin: 0 auto;
  padding: 56px 24px;
}
.tpl-narrow { max-width: 900px; }

.tpl-section h1 { font-size: 34px; font-weight: 900; margin: 0 0 28px; }
.tpl-section h2 { font-size: 26px; font-weight: 800; margin: 0 0 28px; }

/* ---------- Hero ---------- */
.tpl-hero {
  padding: 88px 24px;
  text-align: center;
  color: var(--tpl-secondary);
  background: linear-gradient(135deg, var(--tpl-primary), #0f172a);
}
.tpl-hero h1 {
  margin: 0 0 14px;
  font-size: 48px;
  font-weight: 900;
  text-transform: uppercase;
  letter-spacing: -0.03em;
}
.tpl-hero p { margin: 0; font-size: 18px; opacity: 0.9; }

/* ---------- Produkt-Raster ---------- */
.tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 28px;
}

.tpl-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  background: #fff;
  text-decoration: none;
  color: inherit;
  transition: box-shadow 0.2s ease, transform 0.2s ease;
}
.tpl-card:hover {
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12);
  transform: translateY(-3px);
}
.tpl-card img {
  width: 100%;
  aspect-ratio: 1 / 1;
  object-fit: contain;
  background: #f8fafc;
  border-radius: 10px;
}
.tpl-card h3 { margin: 0; font-size: 15px; font-weight: 700; line-height: 1.35; }
.tpl-price { font-size: 16px; font-weight: 900; }

/* ---------- Footer ---------- */
.tpl-footer {
  background: var(--tpl-primary);
  color: var(--tpl-secondary);
  padding: 48px 24px 24px;
  margin-top: 64px;
}
.tpl-footer-grid {
  max-width: 1200px;
  margin: 0 auto 32px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 32px;
}
.tpl-footer h4 {
  margin: 0 0 14px;
  font-size: 16px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.tpl-footer p { margin: 0 0 8px; font-size: 14px; opacity: 0.9; }
.tpl-footer a {
  display: block;
  color: inherit;
  text-decoration: none;
  font-size: 14px;
  padding: 3px 0;
  opacity: 0.9;
}
.tpl-footer a:hover { opacity: 1; text-decoration: underline; }
.tpl-copy {
  max-width: 1200px;
  margin: 0 auto;
  padding-top: 20px;
  border-top: 1px solid rgba(255, 255, 255, 0.25);
  font-size: 12px;
  opacity: 0.85;
  text-align: center;
}

/* ---------- Bestellabschluss ---------- */
.tpl-success-head { text-align: center; margin-bottom: 32px; }
.tpl-success-badge {
  width: 72px;
  height: 72px;
  margin: 0 auto 18px;
  border-radius: 50%;
  background: #dcfce7;
  color: #16a34a;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 34px;
  font-weight: 900;
}
.tpl-success-head h1 { margin: 0 0 10px; font-size: 32px; font-weight: 900; }
.tpl-success-head p { margin: 0; color: #475569; }
.tpl-status {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 16px 20px;
  margin-bottom: 24px;
  font-size: 15px;
}
.tpl-bank {
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 12px;
  padding: 20px;
  margin-bottom: 24px;
}
.tpl-bank h3 { margin: 0 0 12px; font-size: 16px; font-weight: 800; }
.tpl-bank p { margin: 4px 0; font-size: 14px; }
.tpl-meta {
  list-style: none;
  padding: 0;
  margin: 0 0 28px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 14px;
}
.tpl-meta li {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 12px 14px;
}
.tpl-meta span {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #64748b;
  font-weight: 800;
}
.tpl-meta strong { font-size: 14px; }
.tpl-order-items { display: flex; flex-direction: column; gap: 12px; margin-bottom: 28px; }
.tpl-order-item {
  display: flex;
  align-items: center;
  gap: 14px;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 12px;
}
.tpl-order-item img {
  width: 64px;
  height: 64px;
  object-fit: contain;
  background: #f8fafc;
  border-radius: 8px;
  flex-shrink: 0;
}
.tpl-order-item-info { display: flex; flex-direction: column; gap: 2px; flex: 1; font-size: 13px; }
.tpl-order-item-info strong { font-size: 14px; }
.tpl-order-item-info span { color: #64748b; }
.tpl-order-item-total { font-weight: 900; white-space: nowrap; }
.tpl-totals { border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin-bottom: 28px; }
.tpl-totals > div { display: flex; justify-content: space-between; font-size: 14px; padding: 5px 0; }
.tpl-totals .tpl-total {
  border-top: 2px solid #0f172a;
  margin-top: 8px;
  padding-top: 12px;
  font-size: 18px;
  font-weight: 900;
}
.tpl-actions { display: flex; flex-wrap: wrap; gap: 12px; }
.tpl-btn {
  display: inline-block;
  padding: 12px 22px;
  border-radius: 10px;
  background: var(--tpl-primary);
  color: var(--tpl-secondary);
  font-weight: 800;
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  text-decoration: none;
}
.tpl-btn-ghost { background: transparent; color: #334155; border: 2px solid #e2e8f0; }

/* ---------- Mobil ---------- */
@media (max-width: 768px) {
  .tpl-header { height: auto; padding: 12px 16px; flex-direction: column; gap: 12px; }
  .tpl-nav { justify-content: center; gap: 14px; }
  .tpl-hero { padding: 56px 20px; }
  .tpl-hero h1 { font-size: 32px; }
  .tpl-section { padding: 36px 16px; }
  .tpl-success-head h1 { font-size: 26px; }
}
`;

// ============================================================
// Beispiel: E-Mail-Vorlage für ALLE Kunden-Mails eines Shops
// ============================================================
// Wird als "email.html" ins ZIP gelegt. Sie bildet den Rahmen um jede Kunden-Mail
// (Bestellbestätigung, Versand, Abholbereit, Zahlungserinnerung, ...).
// Verfügbare Platzhalter (einfache {{name}}-Ersetzung):
//   {{content}}        -> Inhalt der jeweiligen Mail (NICHT entfernen!)
//   {{logo_html}}      -> fertiges Logo (Bild oder Shopname, weiß für den Header)
//   {{shop_name}}      -> Name des Shops
//   {{customer_name}}  -> Name des Kunden
//   {{order_number}}   -> Bestellnummer
//   {{subject}}        -> Betreff der Mail
//   {{year}}           -> aktuelles Jahr
//   {{primary_color}}  -> Hauptfarbe des Shops (z.B. #3b82f6)
//   {{secondary_color}}-> Sekundärfarbe des Shops
//   {{logo_url}} {{email_logo_url}} {{footer_text}}
//   {{order_items_html}} -> fertige Artikeltabelle (Variantenbild, Name,
//                           Größe/Farbe, Menge, Preise) – nur in Bestell-Mails gefüllt
//   {{order_totals_html}}-> fertige Summenübersicht (Warenwert, Versand, Rabatt, Gesamt)
//                           – nur in Bestell-Mails gefüllt
//   {{order_progress_html}} -> Fortschrittsanzeige aus dem tatsächlichen Bestellstatus
//                           (Versand/Abholung getrennt, Zahlung separat) – nur in
//                           Bestell-Mails gefüllt, in Kontakt-Mails leer
export const STANDARD_EMAIL_TEMPLATE = `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{subject}}</title>
</head>
<body style="margin:0; padding:0; background:#f4f4f5; font-family:'Helvetica Neue', Helvetica, Arial, sans-serif; color:#0f172a;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5; padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px; width:100%; background:#ffffff; border-radius:12px; overflow:hidden; border:1px solid #e2e8f0;">
          <tr>
            <td style="background:{{primary_color}}; padding:24px; text-align:center;">
              {{logo_html}}
            </td>
          </tr>
          <tr>
            <td style="padding:28px 24px;">
              {{content}}
            </td>
          </tr>
          <tr>
            <td style="background:#0f172a; color:#e5e7eb; padding:18px 24px; font-size:12px; text-align:center; line-height:1.5;">
              <div>&copy; {{year}} {{shop_name}}</div>
              <div style="margin-top:6px; opacity:.85;">{{footer_text}}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;

// ============================================================
// Optionale E-Mail-Teilvorlagen (Dateien im Design-ZIP)
// ============================================================
// Jede Datei ist OPTIONAL und gilt nur für den jeweiligen Shop. Fehlt sie,
// wird für genau diesen Bereich der neutrale Standard verwendet. Die
// Teilvorlagen werden mit den echten Bestelldaten gerendert (Variablen siehe
// README.txt). Alle Angaben sind Beispiele und dürfen frei ersetzt werden.
//
//   email-progress.html     -> Fortschrittsanzeige        ({{order_progress_html}})
//   email-order-items.html  -> Artikelübersicht           ({{order_items_html}})
//   email-order-totals.html -> Summenübersicht            ({{order_totals_html}})
//   email-message.html      -> Nachrichteninhalt          ({{content}})
export const STANDARD_EMAIL_PROGRESS = `<!-- Fortschrittsanzeige (email-progress.html)
     Schleife ueber {{#steps}} mit {{label}}, {{state_label}}, {{icon}},
     {{number}}, {{done}}, {{current}}, {{pending}}.
     Zahlung getrennt ueber {{#is_paid}} / {{payment_status_label}}. -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; margin:16px 0; border:1px solid #e2e8f0; border-radius:10px;">
  <tr>
    {{#steps}}
    <td width="33%" align="center" valign="top" style="padding:16px 6px;">
      <div style="width:30px; height:30px; line-height:30px; margin:0 auto; border-radius:15px; font-weight:800; font-size:13px; color:#ffffff; background:{{#done}}#16a34a{{/done}}{{#current}}#0f172a{{/current}}{{#pending}}#cbd5e1{{/pending}};">{{icon}}</div>
      <div style="font-size:12px; font-weight:700; margin-top:8px; color:#0f172a;">{{label}}</div>
      <div style="font-size:10px; text-transform:uppercase; letter-spacing:0.06em; margin-top:2px; color:#64748b;">{{state_label}}</div>
    </td>
    {{/steps}}
  </tr>
</table>
<div style="font-size:13px; color:#475569; margin-top:-6px;">
  Zahlung: <strong>{{payment_status_label}}</strong>
</div>
`;

export const STANDARD_EMAIL_ORDER_ITEMS = `<!-- Artikeluebersicht (email-order-items.html)
     Schleife ueber {{#items}} mit {{name}}, {{variant}}, {{quantity}},
     {{price_formatted}}, {{line_total_formatted}}, {{#has_image}}{{image}}{{/has_image}}. -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:14px;">
  <tr style="background:#f1f5f9; color:#334155;">
    <th align="left" style="padding:8px;">Artikel</th>
    <th align="right" style="padding:8px; white-space:nowrap; width:56px;">Menge</th>
    <th align="right" style="padding:8px; white-space:nowrap; width:88px;">Einzelpreis</th>
    <th align="right" style="padding:8px; white-space:nowrap; width:88px;">Summe</th>
  </tr>
  {{#items}}
  <tr>
    <td style="padding:8px; border-bottom:1px solid #eee;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td valign="top" style="padding-right:10px;">
          {{#has_image}}<img src="{{image}}" width="48" height="48" alt="{{name}}" style="width:48px; height:48px; object-fit:cover; border-radius:6px; border:1px solid #e2e8f0; display:block;">{{/has_image}}
        </td>
        <td valign="top">
          <div style="font-weight:700;">{{name}}</div>
          {{#has_variant}}<div style="font-size:12px; color:#64748b; margin-top:2px;">{{variant}}</div>{{/has_variant}}
        </td>
      </tr></table>
    </td>
    <td align="right" style="padding:8px; border-bottom:1px solid #eee; white-space:nowrap;">{{quantity}}</td>
    <td align="right" style="padding:8px; border-bottom:1px solid #eee; white-space:nowrap;">{{price_formatted}}</td>
    <td align="right" style="padding:8px; border-bottom:1px solid #eee; white-space:nowrap;">{{line_total_formatted}}</td>
  </tr>
  {{/items}}
</table>
`;

export const STANDARD_EMAIL_ORDER_TOTALS = `<!-- Summenuebersicht (email-order-totals.html)
     Werte: {{items_subtotal_formatted}}, {{shipping_costs_formatted}},
     {{#has_discount}}{{discount_amount_formatted}}{{/has_discount}},
     {{total_amount_formatted}}. -->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:14px; margin-top:12px;">
  <tr><td style="padding:4px 8px 4px 0; color:#64748b;">Warenwert</td><td align="right" style="padding:4px 0;">{{items_subtotal_formatted}}</td></tr>
  <tr><td style="padding:4px 8px 4px 0; color:#64748b;">Versandkosten</td><td align="right" style="padding:4px 0;">{{shipping_costs_formatted}}</td></tr>
  {{#has_discount}}<tr><td style="padding:4px 8px 4px 0; color:#64748b;">Rabatt{{#voucher_code}} ({{voucher_code}}){{/voucher_code}}</td><td align="right" style="padding:4px 0;">-{{discount_amount_formatted}}</td></tr>{{/has_discount}}
  <tr><td style="padding:8px 8px 8px 0; border-top:2px solid #0f172a; font-weight:800; font-size:16px;">Gesamtbetrag</td><td align="right" style="padding:8px 0; border-top:2px solid #0f172a; font-weight:800; font-size:16px;">{{total_amount_formatted}}</td></tr>
</table>
`;

export const STANDARD_EMAIL_MESSAGE = `<!-- Nachrichtenbereich (email-message.html)
     Gestaltet den Inhalt von {{content}} je Mailart.
     Werte: {{message.title}}, {{message.intro}}, {{message.note}},
     {{message.greeting}}, {{mail_label}}, {{order_number}}. -->
<h2 style="margin:0 0 12px; font-size:20px; color:#0f172a;">{{message.title}}</h2>
{{#message.greeting}}<p style="margin:0 0 10px;">Guten Tag {{message.greeting}},</p>{{/message.greeting}}
<p style="margin:0 0 10px;">{{message.intro}}</p>
{{#message.note}}<p style="margin:0 0 10px; color:#475569;">{{message.note}}</p>{{/message.note}}
<p style="margin:0;">Mit freundlichen Gruessen<br>{{shop_name}}</p>
`;

// ============================================================
// Optionale, individuelle Mailtexte je Mailtyp (email-texts.json)
// ============================================================
// Bleibt die Datei unverändert, gilt exakt der neutrale Standard (keine
// Textänderung). Über "mails" lassen sich pro Mailtyp eigene Texte hinterlegen,
// über "labels" Button- und Bereichsbeschriftungen setzen. Siehe README.txt.
export const STANDARD_EMAIL_TEXTS = `{
  "mails": {},
  "labels": {
    "order_button": "Meine Bestellung ansehen",
    "tracking_button": "Sendung verfolgen",
    "items": "Artikel",
    "progress": "Bestellstatus",
    "totals": "Summen"
  }
}
`;

// ============================================================
// Beispiel: Rechnungs-Design für einen Shop
// ============================================================
// Wird als "invoice.json" ins ZIP gelegt. Alle Felder sind OPTIONAL –
// fehlt ein Feld, bleibt der bewährte Standard der Rechnung erhalten.
//   logo_url            -> eigenes Rechnungslogo (URL oder /shop-assets/<shopId>/logo.png)
//   logo_max_width_mm   -> maximale sichtbare Logobreite im Kopf in mm (Standard 70)
//   logo_max_height_mm  -> maximale sichtbare Logohöhe im Kopf in mm (Standard 25)
//   logo_position       -> Position des Logos: "left" (Standard) | "center" | "right"
//   logo_width_mm       -> (veraltet) Breite des Rechnungslogos; wird als maximale
//                          Breite verwendet, wenn logo_max_width_mm fehlt
//   primary_color       -> Akzentfarbe für Überschrift/Tabellenlinie (#rrggbb)
//   muted_color         -> Farbe der Fußzeile (#rrggbb)
//   text_color          -> Standard-Textfarbe (#rrggbb)
//   background_color    -> Seitenhintergrund als Farbe (#rrggbb)
//   background_image    -> Seitenhintergrund als Bild (URL oder Datei aus dem ZIP,
//                          z.B. "assets/rechnung-bg.png"); hat Vorrang vor background_color
//   font_family         -> eingebaute Schrift: "helvetica" | "times" | "courier"
//   font_file           -> eigene TTF-Schrift aus dem ZIP, z.B. "assets/fonts/Inter-Regular.ttf"
//   font_file_bold      -> passende fette TTF (optional; sonst wird font_file für fett genutzt)
//   title_font_family   -> Name der Überschrift-Schrift (Standard: wie font_family bzw. "helvetica")
//   title_font_file     -> Display-Schrift NUR für die Überschrift (TTF aus dem ZIP,
//                          z.B. "assets/fonts/Anton-Regular.ttf"); hat Vorrang vor
//                          title_font_family. Der Rest der Rechnung nutzt weiter font_family.
//   font_size_title     -> Schriftgröße der Überschrift (Standard 16)
//   font_size_footer    -> Schriftgröße der Fußzeile (Standard 6)
//   header_company_name -> Firmenname im Kopf (rechts oben)
//   intro_text          -> Einleitungssatz über der Tabelle
//   payment_note        -> Hinweiszeile über dem Verwendungszweck
//   footer_note         -> Hinweis unter dem Gesamtbetrag
//   footer_website      -> Webseite in der Fußzeile
//   bank_account_holder -> Kontoinhaber im Bankverbindungs-Block der Fußzeile
//                          (erscheint nur, wenn befüllt, unmittelbar über der IBAN)
export const STANDARD_INVOICE_DESIGN = `{
  "logo_url": "",
  "logo_width_mm": 90,
  "logo_max_width_mm": 70,
  "logo_max_height_mm": 25,
  "logo_position": "left",
  "primary_color": "#c00000",
  "muted_color": "#646464",
  "text_color": "#000000",
  "background_color": "",
  "background_image": "",
  "font_family": "helvetica",
  "font_file": "",
  "font_file_bold": "",
  "title_font_family": "",
  "title_font_file": "assets/fonts/Anton-Regular.ttf",
  "font_size_title": 16,
  "font_size_footer": 6,
  "header_company_name": "",
  "intro_text": "Wir erlauben uns, Ihnen folgende Leistungen in Rechnung zu stellen:",
  "payment_note": "Bitte bei Zahlung angeben!",
  "footer_note": "Die Ware bleibt bis zur vollständigen Bezahlung unser Eigentum.",
  "footer_website": "www.maintextildruck.com",
  "bank_account_holder": ""
}
`;

export const STANDARD_TEMPLATE_MANIFEST = `{
  "features": {
    "category_featured_products": {
      "enabled": false,
      "limit": 3,
      "sort": "price_desc",
      "available_only": true
    },
    "home_top_products": {
      "enabled": false,
      "limit": 12
    },
    "block_sold_out_product_details": {
      "enabled": false
    }
  }
}
`;

export const STANDARD_TEMPLATE_README = `Standard-Vorlage für ein Custom-Design-Template
===============================================
Inhalt:
  index.html          -> Einstiegsdatei mit den Seiten-Blöcken <template data-page="...">
  assets/style.css    -> Stylesheet (wird per <link rel="stylesheet"> eingebunden)
  assets/fonts/Anton-Regular.ttf -> Display-Schrift für den Rechnungstitel
  assets/fonts/OFL.txt           -> Lizenz der mitgelieferten Schrift (SIL Open Font License 1.1)
  email.html          -> Vorlage für alle Kunden-Mails (Rahmen um {{content}})
  email-message.html  -> OPTIONAL: Nachrichtenbereich (gestaltet {{content}} je Mailart)
  email-progress.html -> OPTIONAL: Fortschrittsanzeige ({{order_progress_html}})
  email-order-items.html  -> OPTIONAL: Artikelübersicht ({{order_items_html}})
  email-order-totals.html -> OPTIONAL: Summenübersicht ({{order_totals_html}})
  email-texts.json    -> OPTIONAL: individuelle Mailtexte je Mailtyp (siehe unten)
  invoice.json        -> Design-Daten für die Rechnung (Logo, Farben, Schriften, Texte)
  manifest.json        -> OPTIONAL: Feature-Konfiguration dieses Designs (siehe unten)
  README.txt          -> diese Datei

Vorgehen:
  1. Diese Dateien bearbeiten (HTML/CSS, Bilder/Fonts dürfen ergänzt werden).
  2. Alles wieder als ZIP packen (index.html muss im Wurzelverzeichnis liegen).
  3. Im Shop-Dashboard unter "Design" -> "ZIP-Paket hochladen".
  4. Toggle auf "Custom Design aktiv" stellen und speichern.

Seiten-Blöcke (<template data-page="NAME">):
  layout        Rahmen für ALLE Seiten – muss {{content}} enthalten
  home          Startseite
  category      Kategorieseite
  product       Produktseite
  cart          Warenkorb
  checkout      Kasse
  order_success Bestellabschlussseite (OPTIONAL – siehe unten)
  content       Rechts-/Inhaltsseiten (Impressum, Datenschutz, ...)

Platzhalter:
  Einfacher Wert (HTML-sicher):  {{shop_name}}
  Roh-Wert (HTML erlaubt):       {{{content_body}}}
  Schleife:                      {{#products}} ... {{/products}}
  Invertierte Bedingung:         {{^logo_url}} ... {{/logo_url}}
  Standard-Inhalt der Seite:     {{content}}
  Fertiges Widget:               {{widget:products}}

Globale Werte:
  {{shop_name}} {{logo_url}} {{footer_logo_url}} {{shop_url}} {{asset_base}}
  {{primary_color}} {{secondary_color}} {{year}} {{cart_count}}
  {{welcome_text}} {{contact_phone}} {{contact_email}} {{contact_address}} {{opening_hours}}
  {{social_instagram}} {{social_tiktok}} {{social_whatsapp}}

Listen:
  {{#categories}} -> {{name}} {{url}}  (optional zusätzlich {{#featured_products}}, siehe Feature)
  {{#products}}   -> {{name}} {{price}} {{url}} {{image}} {{product_number}} {{available}} {{category_name}}
  {{#cart_items}} -> {{name}} {{price}} {{quantity}} {{image}} {{size}} {{color}}

Verfügbarkeit in Produktlisten ({{#products}}):
  {{available}}      echter Boolean (true/false) aus dem aktuellen Lagerbestand.
                     true  = Produkt bestellbar (Lager > 0 oder keine Bestandsführung)
                     false = ausverkauft (Lager 0)
                     Wird der Lagerbestand später wieder erhöht, ist das Produkt
                     automatisch wieder verfügbar (kein dauerhafter "verkauft"-Status).
  {{sold_out}}       Gegenstück zu {{available}} (true = ausverkauft).
  {{stock_total}}    Gesamtbestand (vom Betreiber gepflegte Gesamtmenge)
  {{stock_sold}}     bereits bestandswirksam verkaufte Stück
  {{stock_reserved}} aktuell reservierte (noch nicht bezahlte) Stück
  {{stock_available}}aktuell verfügbarer Restbestand (Gesamt − Verkauft − Reserviert)
  {{category_name}}  tatsächlicher Name der Produktkategorie (leer, falls keine).
  Beispiel:
    {{#products}}
      {{#available}}<a href="{{url}}">{{name}} – {{price}}</a>{{/available}}
      {{^available}}<span class="sold-out">{{name}} – Ausverkauft</span>{{/available}}
    {{/products}}
  Hinweis: Die Angabe "€" nicht zusätzlich schreiben, wenn {{price}} in Produktlisten
  bereits formatiert vorliegt (siehe unten).

Inhaltsseiten:
  {{content_title}}  Titel der Seite (z.B. "Impressum")
  {{{content_body}}}  Inhalt als HTML

Kunden-Mails (email.html + optionale Teilvorlagen):
  Alle Mails eines Shops werden aus bis zu drei Ebenen zusammengesetzt:
   1. email.html          - der äußere Mailrahmen (Kopf, Logo, Footer).
                            Ohne diese Datei wird der komplette Standardrahmen genutzt.
                            Ist sie vorhanden, wird AUSSCHLIESSLICH {{content}} ersetzt
                            (kein zweites Logo, kein zweiter Footer, keine Dopplung).
   2. Teilvorlagen        - optionale Bausteine für einzelne Bereiche:
                            email-message.html      -> Nachrichtenbereich ({{content}})
                            email-progress.html     -> Fortschritt ({{order_progress_html}})
                            email-order-items.html  -> Artikel    ({{order_items_html}})
                            email-order-totals.html -> Summen     ({{order_totals_html}})
   3. Standard            - fehlt eine Datei, wird der neutrale Standard genutzt.

  Platzhalter der Rahmenvorlage email.html:
    {{content}}         Nachrichteninhalt inkl. der Bereiche, die NICHT über eigene
                        Teilvorlagen oder eigene Platzhalter abgedeckt sind
                        – muss erhalten bleiben!
    {{logo_html}}       fertiges Logo (Bild oder Shopname, weiß für den Header)
    {{shop_name}} {{customer_name}} {{order_number}} {{subject}} {{year}}
    {{primary_color}} {{secondary_color}} {{logo_url}} {{email_logo_url}} {{footer_text}}
    {{order_items_html}}  fertige Artikeltabelle (nur in Bestell-Mails gefüllt)
    {{order_totals_html}} fertige Summenübersicht (nur in Bestell-Mails gefüllt)
    {{order_progress_html}} Fortschrittsanzeige aus dem tatsächlichen Bestellstatus
                          (Versand/Abholung getrennt, Zahlung separat) – nur in
                          Bestell-Mails gefüllt, in Kontakt-Mails leer
  Verwendet die Vorlage einen dieser Platzhalter, wird der gleiche Bereich im
  Standard-Inhalt automatisch weggelassen (keine Dopplung). Fehlt eine Vorlage,
  werden die Mails wie bisher im Standard-Design versendet.

  Vorlagensyntax (gilt in ALLEN Vorlagen):
    Einfacher Wert (HTML-sicher):  {{name}}
    Roh-Wert (HTML erlaubt):       {{{block_html}}}
    Schleife / Bedingung:          {{#items}} ... {{/items}}
    Invertierte Bedingung:         {{^has_image}} ... {{/has_image}}
    Punkt-Notation ist erlaubt:    {{message.title}}
  Nutzereingaben werden automatisch HTML-escaped; <script> wird entfernt.
  Bitte nur E-Mail-kompatibles HTML mit Inline-CSS verwenden.

  Mailtypen (Feld {{mail_type}}, Label {{mail_label}}):
    order_confirmation    Bestellbestätigung
    production_started    Produktionsstart (bzw. Versand-/Abholvorbereitung)
    shipment              Versandbestätigung
    pickup_confirmation   Abholbestätigung (Bestellung eingegangen)
    pickup_ready          Abholbereit
    payment_reminder      Zahlungserinnerung
    payment_confirmation  Zahlungsbestätigung
    order_completed       Bestellabschluss
    order_cancelled       Stornierungsbestätigung
    order_refunded        Rückerstattungsbestätigung
    shop_notification     Betreiber-Benachrichtigung
    contact               Kontaktanfrage
  Über email-message.html lassen sich diese Typen unterschiedlich gestalten; der
  Inhalt steckt in {{message.title}}, {{message.intro}}, {{message.note}},
  {{message.greeting}}. In Kontakt-/Betreiber-Mails sind Fortschritt und Artikel leer.

  Verfügbare Daten (Auswahl):
    Bestellung:  {{order_number}} {{order_invoice_number}} {{order_date}} {{order_datetime}}
                 {{status}} {{status_label}} {{payment_method}} {{payment_status}}
                 {{payment_status_label}} {{is_paid}} {{is_payment_pending}}
    Buttons:     {{order_url}} {{has_order_url}} {{order_button_html}}
                 {{tracking_url}} {{has_tracking}} {{tracking_button_html}} {{has_tracking_button}}
                 (Fertige Inline-CSS-Buttons als Roh-HTML: {{{order_button_html}}})
    Rechnung:    {{invoice_attached}} (true, wenn eine PDF tatsächlich angehängt ist)
    Vorkasse:    {{is_vorkasse}} {{bank_name}} {{bank_iban}} {{bank_bic}}
                 {{has_bank_details}} {{amount_due_formatted}} {{purpose}}
                 {{bank_details_html}} (fertige Bank-Box als Roh-HTML)
    Bereiche:    {{items_label}} {{progress_label}} {{totals_label}}
                 (Bereichsüberschriften; je Design über email-texts.json änderbar)
    Versand:     {{shipping_method}} {{is_pickup}} {{is_shipping}}
                 {{#has_tracking}}{{tracking_number}} {{tracking_url}}{{/has_tracking}}
    Abholung:    {{pickup_code}} {{pickup_compartment}} {{is_pickup_ready}}
    Kunde:       {{customer_name}} {{customer_email}} {{customer_address}}
    Artikel ({{#items}}): {{name}} {{item_number}} {{variant}} {{size}} {{color}}
                 {{quantity}} {{price_formatted}} {{line_total_formatted}}
                 {{#has_image}}{{image}}{{/has_image}}  (image = absolute HTTPS-URL)
    Summen:      {{items_subtotal_formatted}} {{shipping_costs_formatted}}
                 {{#has_discount}}{{discount_amount_formatted}}{{/has_discount}}
                 {{total_amount_formatted}} {{voucher_code}}
    Fortschritt ({{#steps}}): {{label}} {{state_label}} {{icon}} {{number}}
                 {{done}} {{current}} {{pending}}   (je Schritt genau ein Zustand)
                 Zahlung separat: {{payment_status_label}} {{#is_paid}}...{{/is_paid}}

Individuelle Mailtexte (email-texts.json) – OPTIONAL:
  Über eine "email-texts.json" im Wurzelverzeichnis kann JEDES Design eigene
  Texte je Mailtyp hinterlegen (z. B. Du-Ansprache, Hinweise auf vorhandene
  Game-Worn-Trikots statt Neuproduktion). Fehlt die Datei oder ein Eintrag, gilt
  exakt der neutrale Standard – andere Shops bleiben unverändert. Struktur:
    {
      "mails": {
        "order_confirmation": {
          "title": "Vielen Dank für deine Bestellung!",
          "intro": "Wir haben deine Bestellung erhalten. Schon bald gehört ein Stück Löwen-Geschichte dir.",
          "note": ""
        }
      },
      "labels": {
        "order_button": "Meine Bestellung ansehen",
        "tracking_button": "Sendung verfolgen",
        "items": "Deine Artikel",
        "progress": "Bestellstatus",
        "totals": "Übersicht"
      }
    }
  "mails":  Schlüssel = Mailtyp (siehe Liste oben). Pro Typ optional:
              title -> Überschrift der Mail ({{message.title}})
              intro -> Einleitungstext       ({{message.intro}})
              note  -> Zusatzhinweis         ({{message.note}}, "" = kein Hinweis)
  "labels": Beschriftungen für den Bestell-Button, den Tracking-Button und die
            Bereichsüberschriften (Artikel / Fortschritt / Summen).
  Hinweis: Ein Rechnungs-Hinweis im Text wird nur erwähnt, wenn tatsächlich eine
  PDF angehängt ist (sonst wird der Standard-Rechnungshinweis automatisch entfernt).

Rechnung (invoice.json):
  Legt man eine "invoice.json" ins ZIP, wird das Rechnungs-Layout daran angepasst.
  Alle Felder sind optional; fehlt eines, bleibt der Standard:
    logo_url            eigenes Rechnungslogo (URL oder /shop-assets/<shopId>/logo.png)
    logo_max_width_mm   maximale sichtbare Logobreite im Kopf in mm (Standard 70)
    logo_max_height_mm  maximale sichtbare Logohoehe im Kopf in mm (Standard 25)
    logo_position       Position des Logos: "left" (Standard) | "center" | "right"
    logo_width_mm       (veraltet) Breite des Rechnungslogos; dient als maximale
                        Breite, falls logo_max_width_mm fehlt
    primary_color       Akzentfarbe für Überschrift/Tabellenlinie (#rrggbb)
    muted_color         Farbe der Fußzeile (#rrggbb)
    text_color          Standard-Textfarbe (#rrggbb)
    background_color    Seitenhintergrund als Farbe (#rrggbb)
    background_image    Seitenhintergrund als Bild (Datei aus dem ZIP, z.B. assets/rechnung-bg.png)
    font_family         eingebaute Schrift: "helvetica" | "times" | "courier"
    font_file           eigene TTF-Schrift aus dem ZIP (z.B. assets/fonts/Inter-Regular.ttf)
    font_file_bold      passende fette TTF (optional)
    title_font_family   Name der Ueberschrift-Schrift (Standard: wie font_family)
    title_font_file     Display-Schrift NUR fuer die Ueberschrift (TTF aus dem ZIP,
                        z.B. assets/fonts/Anton-Regular.ttf). Der uebrige Rechnungstext
                        bleibt in font_family. Ohne Angabe: normale Rechnungsschrift.
    font_size_title     Schriftgröße der Überschrift (Standard 16)
    font_size_footer    Schriftgröße der Fußzeile (Standard 6)
    header_company_name Firmenname im Kopf (rechts oben)
    intro_text          Einleitungssatz über der Tabelle
    payment_note        Hinweiszeile über dem Verwendungszweck
    footer_note         Hinweis unter dem Gesamtbetrag
    footer_website      Webseite in der Fußzeile
    bank_account_holder Kontoinhaber im Bankverbindungs-Block (nur wenn befüllt)
                        erscheint unmittelbar oberhalb der IBAN, gleiche Schrift
                        wie IBAN/BIC. Beispiel: "Hübner & Scheiber GbR"

Bestellabschlussseite (order_success) – OPTIONAL:
  Nach einer erfolgreichen Bestellung wird der Kunde automatisch auf die
  Bestellabschlussseite geleitet. Gestaltet man den Block
  <template data-page="order_success">, wird AUSSCHLIESSLICH dieser verwendet.
  Fehlt der Block, wird die native Bestellabschlussseite des Shopsystems
  angezeigt (bestehende Designs bleiben dadurch unverändert).

  Der Block wird im bestehenden Layout gerendert (Header/Navigation/Footer aus
  dem layout-Block sowie die Stylesheets gelten weiterhin). {{content}} ist hier
  der native Standard-Inhalt der Seite und kann optional eingebunden werden.

  Verfügbare Variablen (alle stammen aus der gespeicherten Bestellung):
    {{order_number}}          Bestellnummer
    {{invoice_number}}        Rechnungsnummer (falls vorhanden)
    {{order_date}}            Bestelldatum und Uhrzeit (z.B. "14.12.2026, 15:30")
    {{order_status}}          roher Bestellstatus (z.B. "active")
    {{order_status_label}}    übersetzter Bestellstatus (z.B. "In Bearbeitung")
    {{payment_status}}        roher Zahlungsstatus
    {{payment_status_label}}  übersetzter Zahlungsstatus
    {{payment_method}}        gewählte Zahlungsart (z.B. "PayPal", "Vorkasse")
    {{payment_method_label}}  übersetzte Zahlungsart
    {{shipping_method}}       gewählte Versandart ("dhl" / "pickup")
    {{shipping_method_label}} übersetzte Versandart ("Versand (DHL)" / "Abholung")
    {{delivery_time}}         voraussichtliche Lieferzeit (falls vorhanden)
    {{customer_name}}         Name des Kunden
    {{customer_email}}        E-Mail des Kunden
    {{billing_address}}       Rechnungsadresse
    {{shipping_address}}      Lieferadresse
    {{subtotal}}              Warenwert           (formatiert, z.B. "59,90 €")
    {{discount}}              Rabatt/Gutschein    (formatiert)
    {{shipping_cost}}         Versandkosten       (formatiert)
    {{net}}                   Nettobetrag         (formatiert)
    {{tax}}                   enthaltene MwSt.    (formatiert)
    {{total}}                 Gesamtbetrag        (formatiert)
    {{order_status_url}}      Link zum Bestellstatus (Kundenkonto)
    {{shop_url}}              Link zur Shop-Startseite
    {{account_url}}           Link zu "Meine Bestellungen"
    {{purpose}}               Verwendungszweck (Vorkasse)
    {{order_items}}           Liste der Artikel (siehe unten)
    {{item_count}}            Gesamtstückzahl

  Bedingungen (Rendering nur bei passendem Zustand):
    {{#payment_paid}}...{{/payment_paid}}            Zahlung erfolgreich
    {{#payment_pending}}...{{/payment_pending}}      Zahlung ausstehend
    {{#payment_failed}}...{{/payment_failed}}        Zahlung fehlgeschlagen
    {{#payment_cancelled}}...{{/payment_cancelled}}  Zahlung abgebrochen
    {{#is_vorkasse}}...{{/is_vorkasse}}              Zahlungsart Vorkasse
    {{#is_pickup}}...{{/is_pickup}}                  Abholung statt Versand
    {{#has_discount}}...{{/has_discount}}            Rabatt/Gutschein vorhanden
    {{#shipping_address_different}}...{{/shipping_address_different}}
    {{#email_sent}}...{{/email_sent}}                Bestätigungs-Mail versendet
    {{#is_logged_in}}...{{/is_logged_in}}            Kunde ist angemeldet

  Bankdaten (nur bei Vorkasse und noch nicht bezahlt, jeweils einzeln prüfbar):
    {{bank_name}} {{bank_iban}} {{bank_bic}}

  Artikel-Schleife {{#order_items}}:
    {{id}}          Positions-ID
    {{name}}        Produktname
    {{image}}       Produktbild (absolute URL oder /shop-assets/...)
    {{sku}}         Artikelnummer (falls vorhanden)
    {{variant}}     Variante (z.B. "Schwarz · L")
    {{color}}       Farbe
    {{size}}        Größe
    {{quantity}}    Bestellmenge
    {{unit_price}}  Einzelpreis  (formatiert)
    {{total_price}} Gesamtpreis der Position (formatiert)
    {{url}}         Link zum Kundenkonto (Bestellstatus)

  Beispiel:
    <template data-page="order_success">
      <section class="tpl-section tpl-narrow">
        <h1>Vielen Dank für deine Bestellung!</h1>
        <p>Bestellnummer: <strong>{{order_number}}</strong> · {{order_date}}</p>
        <p>Status: {{order_status_label}} · Zahlung: {{payment_status_label}}</p>
        {{#is_vorkasse}}
          <div class="bank">
            {{#bank_iban}}<p>IBAN: {{bank_iban}}</p>{{/bank_iban}}
            <p>Verwendungszweck: {{purpose}}</p>
          </div>
        {{/is_vorkasse}}
        {{#order_items}}
          <div class="item">
            {{#image}}<img src="{{image}}" alt="{{name}}">{{/image}}
            <span>{{name}} – {{quantity}} × {{unit_price}} = {{total_price}}</span>
          </div>
        {{/order_items}}
        <p>Gesamtbetrag: <strong>{{total}}</strong></p>
        <a href="{{shop_url}}">Zurück zum Shop</a>
      </section>
    </template>

  Hinweise:
    - Die Seite basiert auf der gespeicherten Bestellung (nicht auf dem Warenkorb);
      ein Neuladen löst keine neue Bestellung aus.
    - Die Seite ist nur über den individuellen Bestell-Link des Kunden erreichbar
      (nicht erratbares Token); fremde Bestellungen sind nicht abrufbar.
    - Es wird nur dann eine versendete E-Mail bestätigt, wenn sie tatsächlich
      versendet wurde ({{#email_sent}}).

Feature-Konfiguration (manifest.json) – OPTIONAL:
  Über eine "manifest.json" im Wurzelverzeichnis des ZIPs können einzelne
  Custom Designs optionale Zusatzfunktionen aktivieren. Fehlt die Datei oder das
  Feature, ist es deaktiviert und der Shop verhält sich unverändert.

  Aufbau:
    {
      "features": {
        "category_featured_products": {
          "enabled": true,
          "limit": 3,
          "sort": "price_desc",
          "available_only": true
        },
        "home_top_products": {
          "enabled": true,
          "limit": 12
        },
        "block_sold_out_product_details": {
          "enabled": true
        }
      }
    }

  category_featured_products – Produkte je Kategorie im Template:
    enabled         true/false. Nur bei true werden die Daten bereitgestellt.
    limit           Maximale Produkte pro Kategorie (1–12; Standard 3).
    sort            price_desc | price_asc | newest | oldest
    available_only  true = ausverkaufte/nicht bestellbare Produkte ausblenden.

  home_top_products – Produktauswahl der Startseite:
    enabled         true/false. Nur bei true gilt das folgende Verhalten; ohne
                    Aktivierung (oder ohne manifest.json) bleibt die Startseite
                    exakt wie bisher.
    limit           Anzahl der Produkte (1–12; Standard 12).

    Bei enabled = true zeigt die Startseite die (limit) TEUERSTEN VERFÜGBAREN
    Produkte aus ALLEN Kategorien, absteigend nach dem tatsächlichen Preis
    (Verkaufspreis der Zuordnung). Ausverkaufte Produkte werden ausgeblendet –
    wird ein Produkt verkauft (Lager 0), rückt automatisch das nächste
    verfügbare Produkt nach. Es werden KEINE neuen Komponenten oder
    Template-Platzhalter benötigt: Die bestehende Schleife {{#products}} der
    Startseite wird unverändert wiederverwendet.

  block_sold_out_product_details – ausverkaufte Produkte schützen:
    enabled         true/false. Nur bei true gilt das folgende Verhalten; ohne
                    Aktivierung (oder ohne manifest.json) bleibt der Shop exakt
                    wie bisher.

    Bei enabled = true:
      - Ausverkaufte Produkte (Lager 0) bleiben in den Produktübersichten
        (Startseite, Kategorieseite) SICHTBAR.
      - Ausverkaufte Produkte sind NICHT über ihre Produktdetailseite
        erreichbar: Jeder Aufruf (auch alte Direktlinks zu /product/...) wird
        automatisch auf die zugehörige Kategorieseite weitergeleitet.
      - Ausverkaufte Produkte erscheinen NICHT in den dynamischen Kategorie-
        Mega-Menüs ({{#featured_products}}).
      - Wird der Lagerbestand später wieder erhöht (> 0), ist die
        Produktdetailseite automatisch wieder erreichbar und das Produkt
        bestellbar (kein dauerhafter "verkauft"-Status).

    Hinweis: Die Verfügbarkeit wird immer aus dem aktuellen Lagerbestand
    berechnet ({{available}}). Eine frühere Bestellung führt NICHT dazu, dass
    ein Produkt dauerhaft als verkauft gilt. Weitere Details zur Verfügbarkeit
    siehe Abschnitt "Verfügbarkeit in Produktlisten" oben.

  Ist das Feature aktiv, enthält jede Kategorie in {{#categories}} zusätzlich
  die Liste {{#featured_products}} mit den Produkten dieser Kategorie. Die Daten
  stehen auf ALLEN Custom-Design-Seiten zur Verfügung (Startseite, Kategorie,
  Produkt, Warenkorb, Kasse, Inhaltsseiten), da sie aus dem Layout-Kontext stammen.

  Variablen innerhalb {{#featured_products}}:
    {{id}}              Produkt-ID (für {{url}} bzw. eigene Links)
    {{name}}            Produktname
    {{image}}           Hauptproduktbild (Pfad oder URL)
    {{price}}           formatierter Verkaufspreis inkl. Währung (z.B. "1.234,56 €")
    {{price_raw}}       numerischer Preis (z.B. 1234.56) – zum Rechnen/Sortieren
    {{url}}             Link zur Produktdetailseite
    {{available}}       true/false (Verfügbarkeit)
    {{sold_out}}        true/false (ausverkauft)
    {{stock_total}}     Gesamtbestand
    {{stock_sold}}      bereits verkauft
    {{stock_reserved}}  reserviert
    {{stock_available}} aktuell verfügbar
    {{description}}     Kurzbeschreibung (falls vorhanden)
    {{original_price}}  ursprünglicher Preis (falls vorhanden, sonst leer)
    {{has_discount}}    true/false (Rabatt vorhanden)

  Hinweis: Bitte das Währungssymbol NICHT zusätzlich schreiben, da es in
  {{price}} bereits enthalten ist ({{price}} € würde "€" doppelt ausgeben).

Beispiel – dynamisches Kategorie-Mega-Menü (nur mit aktiviertem Feature):
  <style>
    .mm { position: relative; }
    .mm-panel { display: none; position: absolute; top: 100%; left: 0; z-index: 50;
                background: #fff; padding: 20px; display: none; gap: 16px; }
    .mm:hover .mm-panel { display: flex; }
    .mm-product { width: 200px; text-decoration: none; color: inherit; }
    .mm-product img { width: 100%; height: auto; display: block; }
  </style>

  <nav>
    {{#categories}}
      <div class="mm">
        <a href="{{url}}" class="category-link">{{name}}</a>
        <div class="mm-panel">
          <div class="mm-header">
            <h3>{{name}}</h3>
            <a href="{{url}}">Alle ansehen ↗</a>
          </div>
          {{#featured_products}}
            <a href="{{url}}" class="mm-product">
              <img src="{{image}}" alt="{{name}}">
              <strong>{{name}}</strong>
              <span>{{price}}</span>
            </a>
          {{/featured_products}}
          {{^featured_products}}
            <p>Keine Produkte in dieser Kategorie.</p>
          {{/featured_products}}
        </div>
      </div>
    {{/categories}}
  </nav>

  In der äußeren Schleife beziehen sich {{name}}/{{url}} auf die Kategorie,
  in der inneren Schleife auf das jeweilige Produkt. Verschachtelte Schleifen
  dieser Art werden unterstützt.

Wichtig:
  - {{content}} in cart/checkout/product MUSS erhalten bleiben, sonst funktionieren
    Warenkorb, Bestellung und Zahlung nicht.
  - Native Shop-Aktionen (Attribut data-shop-action) bleiben unverändert nutzbar:
    open-cart, close-cart, open-search, logout.
  - Abwärtskompatibel: Ohne manifest.json bzw. ohne aktiviertes Feature verhält
    sich das Design exakt wie bisher (keine zusätzlichen Daten/Abfragen).
  - JavaScript wird NICHT ausgeführt. Bitte kein JS verwenden.
  - Bilder/Fonts im ZIP werden automatisch unter /shop-assets/... ausgeliefert.
    Relative Pfade wie "assets/bild.png" funktionieren direkt.
  - Erlaubte Dateitypen: html, css, svg, png, jpg, jpeg, webp, gif, ico,
    woff, woff2, ttf, otf, eot, json, txt, md.
  - Wenn das Template deaktiviert, leer oder fehlerhaft ist, zeigt der Shop
    automatisch wieder das Standard-Design.
`;
