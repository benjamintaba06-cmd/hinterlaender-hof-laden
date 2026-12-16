import { createClient } from "npm:@supabase/supabase-js@2";
const allowed = ["https://www.hinterlaender-hof-laden.com", "https://hinterlaender-hof-laden.com"];
async function hashIdentifier(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join("");
}
Deno.serve(async req => {
  const origin = req.headers.get("Origin");
  const cors = {
    "Access-Control-Allow-Origin": allowed.includes(origin || "") ? origin! : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin"
  };
  const send = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST" || !allowed.includes(origin || "")) return send({ error: "Nicht erlaubt" }, 403);
  if (Number(req.headers.get("content-length") || "0") > 2048) return send({ error: "Anfrage zu groß." }, 413);
  try {
    const url = Deno.env.get("SUPABASE_URL"), service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), api = Deno.env.get("SUMUP_API_KEY");
    if (!url || !service || !api) return send({ error: "Zahlungsprüfung nicht konfiguriert." }, 503);
    const db = createClient(url, service, { auth: { persistSession: false } });
    const clientIp = req.headers.get("cf-connecting-ip")?.trim();
    if (!clientIp) return send({ error: "Sicherheitsprüfung momentan nicht verfügbar." }, 503);
    const ipHash = await hashIdentifier("hof-payment-check-ip:" + clientIp);
    const { data: ipAllowed, error: ipLimitError } = await db.rpc("consume_hof_order_rate_limit", {
      p_identifier_hash: ipHash, p_limit: 30, p_window_seconds: 900
    });
    if (ipLimitError) throw new Error("Zahlungsschutz konnte nicht geprüft werden.");
    if (ipAllowed !== true) return new Response(JSON.stringify({ error: "Zu viele Zahlungsabfragen. Bitte später erneut versuchen." }), { status: 429, headers: { ...cors, "Content-Type": "application/json", "Retry-After": "900" } });

    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).length > 2048) return send({ error: "Anfrage zu groß." }, 413);
    const { order_id } = JSON.parse(rawBody);
    if (typeof order_id !== "string" || !/^[0-9a-f-]{36}$/i.test(order_id)) return send({ error: "Ungültige Bestellnummer." }, 400);
    const orderHash = await hashIdentifier("hof-payment-check-order:" + order_id);
    const { data: orderAllowed, error: orderLimitError } = await db.rpc("consume_hof_order_rate_limit", {
      p_identifier_hash: orderHash, p_limit: 10, p_window_seconds: 3600
    });
    if (orderLimitError) throw new Error("Zahlungsschutz konnte nicht geprüft werden.");
    if (orderAllowed !== true) return new Response(JSON.stringify({ error: "Zu viele Abfragen für diese Bestellung. Bitte später erneut versuchen." }), { status: 429, headers: { ...cors, "Content-Type": "application/json", "Retry-After": "3600" } });
    const { data: order, error } = await db.from("orders").select("id,order_number,payment_status,sumup_checkout_id,total").eq("id", order_id).single();
    if (error || !order || !order.sumup_checkout_id) return send({ error: "Bestellung oder Zahlungsreferenz nicht gefunden." }, 404);
    const triggerDelivery = async () => {
      const deliveryResponse = await fetch(url + "/functions/v1/sumup-hof-order-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + service },
        body: JSON.stringify({ event_type: "CHECKOUT_STATUS_CHANGED", id: order.sumup_checkout_id })
      });
      if (!deliveryResponse.ok) console.error("Invitation delivery trigger failed", deliveryResponse.status);
      return deliveryResponse.ok;
    };
    if (order.payment_status === "paid") {
      const deliveryTriggered = await triggerDelivery();
      return send({ paid: true, orderNumber: order.order_number, deliveryTriggered });
    }
    const response = await fetch("https://api.sumup.com/v0.1/checkouts/" + encodeURIComponent(order.sumup_checkout_id), { headers: { "Authorization": "Bearer " + api } });
    const checkout = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("SumUp checkout verification failed", response.status, checkout);
      return send({ error: "Zahlungsstatus konnte noch nicht abgefragt werden." }, 502);
    }
    if (checkout.status === "FAILED" || checkout.status === "EXPIRED") {
      await db.from("orders").update({ payment_status: "failed", updated_at: new Date().toISOString() }).eq("id", order.id).eq("payment_status", "pending");
      return send({ paid: false, failed: true, orderNumber: order.order_number });
    }
    if (checkout.status !== "PAID") return send({ paid: false, status: checkout.status || "PENDING", orderNumber: order.order_number });
    if (Math.round(Number(checkout.amount) * 100) !== Math.round(Number(order.total) * 100) || checkout.currency !== "EUR") {
      console.error("SumUp amount/currency mismatch", order.id, checkout.amount, checkout.currency);
      return send({ error: "Die Zahlung stimmt nicht mit dem Bestellbetrag überein. Bitte kontaktiere uns." }, 409);
    }
    const { data: finalized, error: finalizeError } = await db.rpc("finalize_hof_order", { p_order_id: order.id, p_checkout_id: order.sumup_checkout_id });
    if (finalizeError || !finalized?.ok) {
      console.error("Order finalization failed", finalizeError, finalized);
      return send({ error: finalized?.error === "stock_changed" ? "Die Zahlung ist eingegangen, aber der Lagerbestand muss manuell geprüft werden. Bitte kontaktiere uns." : "Bestellung konnte nicht abgeschlossen werden." }, 409);
    }
    const deliveryTriggered = await triggerDelivery();
    return send({ paid: true, orderNumber: order.order_number, deliveryTriggered });
  } catch (error) {
    console.error(error);
    return send({ error: error instanceof Error ? error.message : "Interner Fehler" }, 500);
  }
});