import { createClient } from "npm:@supabase/supabase-js@2";
const allowed = ["https://www.hinterlaender-hof-laden.com", "https://hinterlaender-hof-laden.com"];
const ORIGIN_ADDRESS = "Dietetalstraße 34, 35236 Breidenbach, Germany";
const corsFor = (origin: string | null) => ({
  "Access-Control-Allow-Origin": allowed.includes(origin || "") ? origin! : "null",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
});
const json = (body: unknown, status = 200, headers: Record<string,string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
const validEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
async function hashIdentifier(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join("");
}
async function geocode(address: string) {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", address);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  const res = await fetch(url, { headers: { "User-Agent": "HinterlaenderHofLaden/1.0 (delivery distance calculation)" } });
  if (!res.ok) throw new Error("Die Lieferadresse konnte nicht geprüft werden.");
  const rows = await res.json();
  if (!rows?.[0]) throw new Error("Die Lieferadresse wurde nicht gefunden. Bitte Straße, PLZ und Ort prüfen.");
  return [Number(rows[0].lon), Number(rows[0].lat)];
}
async function drivingKm(destination: string) {
  const from = await geocode(ORIGIN_ADDRESS);
  await new Promise(resolve => setTimeout(resolve, 1100));
  const to = await geocode(destination);
  const url = `https://router.project-osrm.org/route/v1/driving/${from[0]},${from[1]};${to[0]},${to[1]}?overview=false&alternatives=false&steps=false`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Die Fahrstrecke konnte nicht berechnet werden.");
  const data = await res.json();
  const meters = data?.routes?.[0]?.distance;
  if (data?.code !== "Ok" || !Number.isFinite(meters)) throw new Error("Für diese Adresse konnte keine Fahrstrecke ermittelt werden.");
  return meters / 1000;
}
Deno.serve(async req => {
  const origin = req.headers.get("Origin");
  const cors = corsFor(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST" || !allowed.includes(origin || "")) return json({ error: "Nicht erlaubt" }, 403, cors);
  if (Number(req.headers.get("content-length") || "0") > 16384) return json({ error: "Anfrage zu groß." }, 413, cors);
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const sumupKey = Deno.env.get("SUMUP_API_KEY");
    const merchant = Deno.env.get("SUMUP_MERCHANT_CODE");
    if (!supabaseUrl || !serviceKey || !sumupKey || !merchant) return json({ error: "SumUp oder Datenbank ist nicht vollständig konfiguriert." }, 503, cors);
    const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const clientIp = req.headers.get("cf-connecting-ip")?.trim();
    if (!clientIp) return json({ error: "Sicherheitsprüfung momentan nicht verfügbar. Bitte später erneut versuchen." }, 503, cors);
    const ipHash = await hashIdentifier("hof-order-ip:" + clientIp);
    const { data: ipAllowed, error: ipLimitError } = await db.rpc("consume_hof_order_rate_limit", {
      p_identifier_hash: ipHash, p_limit: 8, p_window_seconds: 900
    });
    if (ipLimitError) throw new Error("Bestellschutz konnte nicht geprüft werden.");
    if (ipAllowed !== true) return json({ error: "Zu viele Bestellversuche. Bitte in 15 Minuten erneut versuchen." }, 429, { ...cors, "Retry-After": "900" });

    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).length > 16384) return json({ error: "Anfrage zu groß." }, 413, cors);
    const body = JSON.parse(rawBody);
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const street = String(body.street || "").trim();
    const postalCode = String(body.postalCode || "").trim();
    const city = String(body.city || "").trim();
    const lines = Array.isArray(body.items) ? body.items : [];
    if (name.length < 2 || name.length > 120 || !validEmail(email) || !lines.length || lines.length > 30) {
      return json({ error: "Bitte Name, gültige E-Mail, vollständige Lieferadresse und Produkte angeben." }, 400, cors);
    }
    const emailHash = await hashIdentifier("hof-order-email:" + email);
    const { data: emailAllowed, error: emailLimitError } = await db.rpc("consume_hof_order_rate_limit", {
      p_identifier_hash: emailHash, p_limit: 3, p_window_seconds: 3600
    });
    if (emailLimitError) throw new Error("Bestellschutz konnte nicht geprüft werden.");
    if (emailAllowed !== true) return json({ error: "Für diese E-Mail-Adresse wurden zu viele Bestellversuche erkannt. Bitte später erneut versuchen." }, 429, { ...cors, "Retry-After": "3600" });

    const requested = new Map<string, number>();
    for (const line of lines) {
      const id = String(line?.id || "");
      const qty = Number(line?.quantity);
      if (!/^[0-9a-f-]{36}$/i.test(id) || !Number.isInteger(qty) || qty < 1 || qty > 100) return json({ error: "Ungültige Produktmenge." }, 400, cors);
      requested.set(id, (requested.get(id) || 0) + qty);
    }
    const { data: products, error: productError } = await db.from("products")
      .select("id,name,slug,price,stock_quantity,active")
      .in("id", [...requested.keys()]);
    if (productError) throw new Error("Produkte konnten nicht geprüft werden.");
    if (!products || products.length !== requested.size) return json({ error: "Ein Produkt ist nicht mehr verfügbar." }, 409, cors);
    const digitalAccess = products.some((p: any) => p.slug === "pedigree-of-pigeons-zugang");
    if (products.some((p: any) => !p.active)) return json({ error: "Ein Produkt ist nicht mehr verfügbar." }, 409, cors);
    if (digitalAccess && (products.length !== 1 || requested.size !== 1 || [...requested.values()][0] !== 1 || Number(products[0].price) !== 10)) {
      return json({ error: "Der digitale Einmalzugang muss einzeln für 10,00 € bestellt werden." }, 400, cors);
    }
    for (const p of products) {
      if (p.slug === "pedigree-of-pigeons-zugang") continue;
      const qty = requested.get(p.id)!;
      if (p.stock_quantity !== null && p.stock_quantity < qty) return json({ error: p.stock_quantity === 0 ? p.name + " ist derzeit nicht auf Lager." : "Der Bestand von " + p.name + " reicht nicht mehr aus." }, 409, cors);
      if (p.stock_quantity === null) return json({ error: "Für " + p.name + " ist noch kein Bestand hinterlegt." }, 409, cors);
    }
    let distance = 0;
    if (!digitalAccess) {
      if (street.length < 4 || postalCode.length < 4 || city.length < 2) return json({ error: "Bitte eine vollständige Lieferadresse angeben." }, 400, cors);
      distance = await drivingKm(`${street}, ${postalCode} ${city}, Germany`);
    }
    const shipping = digitalAccess ? 0 : distance <= 50 ? 3.49 : 15.00;
    const items = products.map((p: any) => {
      const quantity = requested.get(p.id)!;
      const unit = Number(p.price);
      if (!Number.isFinite(unit) || unit <= 0) throw new Error("Ungültiger Produktpreis.");
      return { product_id: p.id, product_name: p.name, unit_price: unit, quantity, line_total: Math.round(unit * quantity * 100) / 100 };
    });
    const subtotal = Math.round(items.reduce((n: number, x: any) => n + x.line_total, 0) * 100) / 100;
    const total = Math.round((subtotal + shipping) * 100) / 100;
    const address = digitalAccess ? { digital_delivery: true, country: "Deutschland" } : { street, postal_code: postalCode, city, country: "Deutschland", driving_distance_km: Math.round(distance * 10) / 10 };
    const { data: order, error: orderError } = await db.from("orders").insert({
      customer_email: email, customer_name: name, shipping_address: address, payment_method: "sumup",
      payment_status: "pending", order_status: "new", subtotal, shipping_cost: shipping, total,
      notes: digitalAccess ? "Digitaler Pedigree of Pigeons Einmalzugang – Einladungscode per E-Mail" : `Fahrstrecke: ${distance.toFixed(1)} km`
    }).select("id,order_number").single();
    if (orderError || !order) throw new Error("Bestellung konnte nicht gespeichert werden.");
    const { error: itemError } = await db.from("order_items").insert(items.map((x: any) => ({ ...x, order_id: order.id })));
    if (itemError) {
      await db.from("orders").delete().eq("id", order.id);
      throw new Error("Bestellpositionen konnten nicht gespeichert werden.");
    }
    const reference = "HH-" + crypto.randomUUID();
    const redirectUrl = `https://www.hinterlaender-hof-laden.com/?order_payment=return&order_id=${order.id}`;
    const sumupResponse = await fetch("https://api.sumup.com/v0.1/checkouts", {
      method: "POST",
      headers: { "Authorization": "Bearer " + sumupKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        checkout_reference: reference, amount: total, currency: "EUR", merchant_code: merchant,
        description: digitalAccess ? `Pedigree of Pigeons Einmalzugang #${order.order_number}` : `Hinterländer Hof Bestellung #${order.order_number}`,
        hosted_checkout: { enabled: true }, redirect_url: redirectUrl, return_url: "https://faphmmhhhqpvmmbilnlk.supabase.co/functions/v1/sumup-hof-order-webhook"
      })
    });
    const checkout = await sumupResponse.json().catch(() => ({}));
    if (!sumupResponse.ok || !checkout.id || !checkout.hosted_checkout_url) {
      await db.from("orders").update({ payment_status: "failed", notes: "SumUp Checkout konnte nicht angelegt werden." }).eq("id", order.id);
      console.error("SumUp checkout creation failed", sumupResponse.status, checkout);
      return json({ error: "Die Kartenzahlung konnte gerade nicht gestartet werden. Bitte später erneut versuchen." }, 502, cors);
    }
    const { error: saveError } = await db.from("orders").update({ sumup_checkout_id: checkout.id, sumup_checkout_reference: reference }).eq("id", order.id);
    if (saveError) throw new Error("Zahlungssitzung konnte nicht gespeichert werden.");
    return json({ url: checkout.hosted_checkout_url, orderNumber: order.order_number, subtotal, shipping, total, distanceKm: digitalAccess ? null : Math.round(distance * 10) / 10, digitalAccess }, 200, cors);
  } catch (error) {
    console.error(error);
    return json({ error: error instanceof Error ? error.message : "Interner Fehler" }, 500, cors);
  }
});