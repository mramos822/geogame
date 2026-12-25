// ── get-country ──────────────────────────────────────────────────────────────
// Resuelve el país del visitante por IP, del lado del servidor.
//
// Por qué existe: antes el navegador pegaba directo a ipinfo.io desde el
// cliente (ver _getCountryCodeForSignup en js/sb.js y getCountryCode en
// js/analytics.js). Cualquier bloqueador de trackers (uBlock Origin, la
// protección de Firefox/Zen Browser, etc.) corta ese fetch sin avisar, y
// country_code queda en null para siempre — no hay reintento después del
// signup. Acá el pedido a ipinfo.io lo hace el propio servidor (Deno),
// nunca el navegador del usuario, así que ningún bloqueador del cliente
// puede afectarlo.
//
// La IP real del visitante llega en el header x-forwarded-for, que pone la
// red edge de Supabase (no algo que mande el cliente, no falsificable desde
// el navegador).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const xff = req.headers.get('x-forwarded-for') || '';
    const ip = xff.split(',')[0].trim();

    if (!ip) {
      return new Response(JSON.stringify({ country: null }), { headers: CORS });
    }

    const url = 'https://ipinfo.io/' + encodeURIComponent(ip) + '/json';
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return new Response(JSON.stringify({ country: null }), { headers: CORS });
    const d = await r.json().catch(() => null);
    const country = (d && typeof d.country === 'string' && d.country) ? d.country : null;

    return new Response(JSON.stringify({ country }), { headers: CORS });
  } catch (e) {
    return new Response(JSON.stringify({ country: null, error: String(e) }), { headers: CORS });
  }
});
