// ── admin-stats ───────────────────────────────────────────────────────────────
// Edge Function privada que devuelve estadísticas en vivo del juego para la página
// admin (/stats). Corre con el SERVICE ROLE (bypassa RLS) y exige un usuario+clave
// admin que se validan acá; el secreto NUNCA llega al navegador.
//
// Secrets requeridos (supabase secrets set ...):
//   ADMIN_USER, ADMIN_PASS
// Auto-provistos por la plataforma: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ADMIN_USER           = Deno.env.get('ADMIN_USER') || '';
const ADMIN_PASS           = Deno.env.get('ADMIN_PASS') || '';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};

// Rangos soportados por el selector del dashboard. 'all' usa la fecha real del
// primer registro/evento en vez de un número fijo de días.
const RANGE_DAYS: Record<string, number | null> = {
  '1d': 1, '7d': 7, '30d': 30, '90d': 90, '365d': 365, 'all': null,
};

function hourKey(d: Date): string { return d.toISOString().slice(0, 13); } // YYYY-MM-DDTHH
function dayKey(d: Date): string  { return d.toISOString().slice(0, 10); } // YYYY-MM-DD
function monthKey(d: Date): string{ return d.toISOString().slice(0, 7); }  // YYYY-MM

// Elige la granularidad del gráfico de actividad según el ancho de la ventana:
// 1 día -> por hora, hasta ~4 meses -> por día, más que eso -> por mes. Evita
// graficar 365 puntos diarios ilegibles cuando se pide "TODO" o "365D".
function chooseGranularity(spanMs: number): 'hour' | 'day' | 'month' {
  if (spanMs <= 2 * 86400000) return 'hour';
  if (spanMs <= 120 * 86400000) return 'day';
  return 'month';
}

function buildLabels(granularity: 'hour' | 'day' | 'month', startMs: number, nowMs: number): string[] {
  const out: string[] = [];
  if (granularity === 'hour') {
    for (let i = 23; i >= 0; i--) out.push(hourKey(new Date(nowMs - i * 3600000)));
    return out;
  }
  if (granularity === 'day') {
    const days = Math.max(1, Math.ceil((nowMs - startMs) / 86400000));
    for (let i = days - 1; i >= 0; i--) out.push(dayKey(new Date(nowMs - i * 86400000)));
    return out;
  }
  // month
  const start = new Date(startMs); start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
  const cursor = new Date(start);
  const end = new Date(nowMs);
  let guard = 0;
  while (cursor.getUTCFullYear() < end.getUTCFullYear() ||
         (cursor.getUTCFullYear() === end.getUTCFullYear() && cursor.getUTCMonth() <= end.getUTCMonth())) {
    out.push(monthKey(cursor));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    if (++guard > 240) break; // tope de seguridad (20 años)
  }
  return out;
}

function keyFor(granularity: 'hour' | 'day' | 'month', iso: string): string {
  if (granularity === 'hour') return iso.slice(0, 13);
  if (granularity === 'day') return iso.slice(0, 10);
  return iso.slice(0, 7);
}

function bucketByKey(rows: { created_at: string }[], labels: string[], granularity: 'hour' | 'day' | 'month'): number[] {
  const map: Record<string, number> = {};
  for (const r of rows) {
    const k = keyFor(granularity, r.created_at);
    map[k] = (map[k] || 0) + 1;
  }
  return labels.map((l) => map[l] || 0);
}

// PostgREST devuelve como máximo `max_rows` filas por consulta (1000 por defecto en
// Supabase) aunque se pida .limit(50000): las consultas grandes se recortaban en
// silencio y las estadísticas de períodos largos salían subcontadas. Esto recorre
// la consulta por páginas (ordenada por id, único) hasta traer todo.
async function paged(builder: any, pageSize = 1000, maxRows = 60000): Promise<{ data: any[] | null; error: any }> {
  const out: any[] = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await builder.range(from, from + pageSize - 1);
    if (error) return { data: out.length ? out : null, error };
    if (data) out.push(...data);
    if (!data || data.length < pageSize) break;
  }
  return { data: out, error: null };
}

// Latest guest_name per visitor. Queried in chunks: thousands of ids in a single
// .in() filter overflow the URL and PostgREST answers 520 (names went missing).
async function guestNames(sb: any, ids: string[]): Promise<Record<string, string>> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 150) chunks.push(ids.slice(i, i + 150));
  const out: Record<string, string> = {};
  for (let i = 0; i < chunks.length; i += 6) {
    const res = await Promise.all(chunks.slice(i, i + 6).map((c) =>
      sb.from('guest_presence').select('visitor_id, guest_name, last_active')
        .in('visitor_id', c).not('guest_name', 'is', null)
        .order('last_active', { ascending: false })));
    for (const { data } of res as any[]) {
      for (const g of data || []) if (g.guest_name && !out[g.visitor_id]) out[g.visitor_id] = g.guest_name;
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  try {
    const body = await req.json().catch(() => ({}));
    const { user, pass, range: rawRange, action, visitor_id: actionVisitorId, target_username,
            message_body, target_kind } = body || {};
    const range = (typeof rawRange === 'string' && rawRange in RANGE_DAYS) ? rawRange : '30d';

    if (!ADMIN_USER || !ADMIN_PASS) {
      return new Response(JSON.stringify({ error: 'server_not_configured' }), { status: 500, headers: CORS });
    }
    if (user !== ADMIN_USER || pass !== ADMIN_PASS) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: CORS });
    }

    const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // ── Acción manual: aprobar el traspaso de un invitado a una cuenta ────
    // Mismo criterio de seguridad que claim_anonymous_events() (solo filas
    // con user_id is null, nunca reasigna algo que ya pertenece a otra
    // cuenta) — pero disparado a mano desde el panel en vez de por login,
    // para los casos que la vinculación automática no agarra (visitor_id
    // distinto porque jugó de invitado en OTRO dispositivo del que después
    // usó para crear la cuenta, por ejemplo).
    if (action === 'link_guest') {
      if (!actionVisitorId || !target_username) {
        return new Response(JSON.stringify({ error: 'missing_params' }), { status: 400, headers: CORS });
      }
      const { data: targetProfile, error: profileErr } = await sb
        .from('profiles').select('id').eq('username', target_username).single();
      if (profileErr || !targetProfile) {
        return new Response(JSON.stringify({ error: 'account_not_found' }), { status: 404, headers: CORS });
      }
      const { count: n1 } = await sb.from('analytics_events')
        .update({ user_id: targetProfile.id }, { count: 'exact' })
        .eq('visitor_id', actionVisitorId).is('user_id', null);
      const { count: n2 } = await sb.from('currency_ledger')
        .update({ user_id: targetProfile.id }, { count: 'exact' })
        .eq('visitor_id', actionVisitorId).is('user_id', null);
      return new Response(JSON.stringify({ ok: true, linked_events: (n1 || 0) + (n2 || 0) }), { headers: CORS });
    }

    // ── Acción manual: marcar/desmarcar una cuenta como "verificada" ──────
    // El admin confirma a ojo que el patrón de juego es legítimo (ej. alguien
    // rápido de verdad, no un bot) — desde ese momento integrityFlags deja de
    // alertar sobre ESA cuenta, sin importar qué tan fuera de rango siga
    // pareciendo el score. No borra el historial ni cambia nada del juego,
    // solo silencia la heurística para este username puntual.
    if (action === 'verify_account' || action === 'unverify_account') {
      if (!target_username) {
        return new Response(JSON.stringify({ error: 'missing_params' }), { status: 400, headers: CORS });
      }
      const { data: targetProfile, error: profileErr } = await sb
        .from('profiles').select('id').eq('username', target_username).single();
      if (profileErr || !targetProfile) {
        return new Response(JSON.stringify({ error: 'account_not_found' }), { status: 404, headers: CORS });
      }
      if (action === 'verify_account') {
        const { error: upErr } = await sb.from('verified_accounts')
          .upsert({ user_id: targetProfile.id, verified_at: new Date().toISOString() }, { onConflict: 'user_id' });
        if (upErr) return new Response(JSON.stringify({ error: String(upErr.message || upErr) }), { status: 500, headers: CORS });
      } else {
        const { error: delErr } = await sb.from('verified_accounts').delete().eq('user_id', targetProfile.id);
        if (delErr) return new Response(JSON.stringify({ error: String(delErr.message || delErr) }), { status: 500, headers: CORS });
      }
      return new Response(JSON.stringify({ ok: true }), { headers: CORS });
    }

    // ── Acción manual: mandar un mensaje del creador (pop-up en el menú) ──
    // Escribe en guest_messages con el service role (bypassa RLS, que no deja
    // INSERT a nadie). Destino segun target_kind: 'account' (a una cuenta por
    // username), 'guest' (a un dispositivo por visitor_id) o 'all' (broadcast,
    // ambos nulos). Ver js/guestmsg.js para como lo recibe el jugador.
    if (action === 'send_message') {
      const text = (typeof message_body === 'string' ? message_body : '').trim();
      if (!text) return new Response(JSON.stringify({ error: 'missing_body' }), { status: 400, headers: CORS });
      if (text.length > 1000) return new Response(JSON.stringify({ error: 'body_too_long' }), { status: 400, headers: CORS });
      const row: { body: string; user_id?: string; visitor_id?: string } = { body: text };
      if (target_kind === 'all') {
        // user_id y visitor_id quedan nulos
      } else if (target_kind === 'guest') {
        if (!actionVisitorId) return new Response(JSON.stringify({ error: 'missing_params' }), { status: 400, headers: CORS });
        row.visitor_id = actionVisitorId;
      } else if (target_kind === 'account') {
        if (!target_username) return new Response(JSON.stringify({ error: 'missing_params' }), { status: 400, headers: CORS });
        const { data: p, error: pErr } = await sb.from('profiles').select('id').eq('username', target_username).single();
        if (pErr || !p) return new Response(JSON.stringify({ error: 'account_not_found' }), { status: 404, headers: CORS });
        row.user_id = p.id;
      } else {
        return new Response(JSON.stringify({ error: 'bad_target_kind' }), { status: 400, headers: CORS });
      }
      const { data: ins, error: insErr } = await sb.from('guest_messages').insert(row).select('id').single();
      if (insErr) return new Response(JSON.stringify({ error: String(insErr.message || insErr) }), { status: 500, headers: CORS });
      return new Response(JSON.stringify({ ok: true, id: ins?.id }), { headers: CORS });
    }

    // ── Lista de mensajes enviados + estado de lectura (para el panel) ────
    if (action === 'list_messages') {
      const { data: msgs } = await sb.from('guest_messages')
        .select('id, body, visitor_id, user_id, created_at, read_at')
        .order('created_at', { ascending: false }).limit(100);
      const rows = msgs || [];
      const uids = [...new Set(rows.map((m: any) => m.user_id).filter(Boolean))];
      const nameByUid: Record<string, string> = {};
      if (uids.length) {
        const { data: ps } = await sb.from('profiles').select('id, username').in('id', uids);
        for (const p of ps || []) nameByUid[p.id] = p.username;
      }
      const vids = [...new Set(rows.map((m: any) => m.visitor_id).filter(Boolean))];
      const gnByVid: Record<string, string> = {};
      if (vids.length) {
        const { data: gp } = await sb.from('guest_presence')
          .select('visitor_id, guest_name, last_active').in('visitor_id', vids)
          .order('last_active', { ascending: false });
        for (const g of gp || []) if (g.guest_name && !gnByVid[g.visitor_id]) gnByVid[g.visitor_id] = g.guest_name;
      }
      // Lecturas individuales (sobre todo para los broadcast: quien la vio).
      const msgIds = rows.map((m: any) => m.id);
      const readsByMsg: Record<number, { name: string; at: string }[]> = {};
      if (msgIds.length) {
        const { data: rd } = await sb.from('guest_message_reads')
          .select('message_id, reader_key, reader_name, read_at')
          .in('message_id', msgIds)
          .order('read_at', { ascending: true });
        for (const r of rd || []) {
          (readsByMsg[r.message_id] ||= []).push({
            name: r.reader_name || (String(r.reader_key || '').startsWith('u:') ? 'Cuenta' : 'Invitado'),
            at: r.read_at,
          });
        }
      }
      const messages = rows.map((m: any) => ({
        id: m.id, body: m.body, created_at: m.created_at, read_at: m.read_at,
        reads: readsByMsg[m.id] || [],
        target: m.user_id
          ? { kind: 'account', label: nameByUid[m.user_id] || m.user_id }
          : m.visitor_id
            ? { kind: 'guest', label: gnByVid[m.visitor_id] || m.visitor_id, visitor_id: m.visitor_id }
            : { kind: 'all', label: 'Todos los invitados' },
      }));
      return new Response(JSON.stringify({ ok: true, messages }), { headers: CORS });
    }

    // ── Cuentas existentes + a quién tienen de amigos (Juego → Social) ───
    if (action === 'list_accounts_friends') {
      const { data: profs } = await paged(sb.from('profiles')
        .select('id, username, created_at, last_active, last_platform, crazygames_user_id')
        .order('created_at', { ascending: false }));
      const { data: fr } = await paged(sb.from('friendships')
        .select('id, user_a, user_b, status, initiated_by, created_at').order('created_at', { ascending: true }));
      const nameById: Record<string, string> = {};
      for (const p of profs || []) nameById[p.id] = p.username;
      const byUser: Record<string, { accepted: any[]; pending: any[]; blocks: string[]; blockedBy: string[] }> = {};
      const slot = (id: string) => (byUser[id] ||= { accepted: [], pending: [], blocks: [], blockedBy: [] });
      for (const f of fr || []) {
        const nA = nameById[f.user_a], nB = nameById[f.user_b];
        if (f.status === 'accepted') {
          slot(f.user_a).accepted.push({ name: nB || '?', since: f.created_at });
          slot(f.user_b).accepted.push({ name: nA || '?', since: f.created_at });
        } else if (f.status === 'pending') {
          slot(f.user_a).pending.push({ name: nB || '?' });
          slot(f.user_b).pending.push({ name: nA || '?' });
        } else if (f.status === 'blocked') {
          // initiated_by = quien bloqueó (ver blockUser en js/sb.js)
          const blocker = f.initiated_by === f.user_b ? f.user_b : f.user_a;
          const blocked = blocker === f.user_a ? f.user_b : f.user_a;
          slot(blocker).blocks.push(nameById[blocked] || '?');
          slot(blocked).blockedBy.push(nameById[blocker] || '?');
        }
      }
      const accounts = (profs || []).map((p: any) => {
        const u = byUser[p.id] || { accepted: [], pending: [], blocks: [], blockedBy: [] };
        return {
          username: p.username, created_at: p.created_at, last_active: p.last_active,
          platform: p.crazygames_user_id ? 'crazygames' : (p.last_platform || 'web'),
          friends: u.accepted.map((x: any) => x.name).sort((a: string, b: string) => a.localeCompare(b)),
          pending: u.pending.length, blocks: u.blocks, blockedBy: u.blockedBy,
        };
      });
      return new Response(JSON.stringify({ ok: true, accounts }), { headers: CORS });
    }

    // ── Player feedback (ventana "Tu opinión" del menú) ──────────────────
    // Lee public.player_feedback (sin policies: solo accesible con service role).
    if (action === 'list_feedback') {
      const { data: fb } = await sb.from('player_feedback')
        .select('id, created_at, user_id, visitor_id, category, message, lang, platform')
        .order('created_at', { ascending: false }).limit(300);
      const rows = fb || [];
      const uids = [...new Set(rows.map((m: any) => m.user_id).filter(Boolean))];
      const nameByUid: Record<string, string> = {};
      if (uids.length) {
        const { data: ps } = await sb.from('profiles').select('id, username').in('id', uids);
        for (const p of ps || []) nameByUid[p.id] = p.username;
      }
      const feedback = rows.map((m: any) => ({
        id: m.id, created_at: m.created_at, category: m.category, message: m.message,
        lang: m.lang, platform: m.platform, visitor_id: m.visitor_id,
        who: m.user_id ? (nameByUid[m.user_id] || m.user_id) : null,
      }));
      return new Response(JSON.stringify({ ok: true, feedback }), { headers: CORS });
    }
    if (action === 'delete_feedback') {
      const id = Number((body || {}).feedback_id);
      if (!id) return new Response(JSON.stringify({ error: 'missing_params' }), { status: 400, headers: CORS });
      const { error: dErr } = await sb.from('player_feedback').delete().eq('id', id);
      if (dErr) return new Response(JSON.stringify({ error: String(dErr.message || dErr) }), { status: 500, headers: CORS });
      return new Response(JSON.stringify({ ok: true }), { headers: CORS });
    }

    // ── Category panel (CrazyGames-style portal metrics, but live) ────────────
    // Everything is derived from analytics_events over the last 40 days, per
    // platform. "Session" = a run of events from the
    // same visitor with no gap over 30 min; its length is estimated from the first
    // to the last event, so it undercounts a little (nothing logs a "leave" event).
    // category_reset starts a new measurement window now; category_unreset
    // removes the latest one. Both answer with the recomputed panel.
    if (action === 'category_reset') {
      const { error } = await sb.from('cg_stats_resets').insert({});
      if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: CORS });
    }
    if (action === 'category_unreset') {
      const { data: last } = await sb.from('cg_stats_resets').select('id').order('id', { ascending: false }).limit(1);
      if (last?.length) {
        const { error } = await sb.from('cg_stats_resets').delete().eq('id', last[0].id);
        if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: CORS });
      }
    }

    if (action === 'category' || action === 'category_reset' || action === 'category_unreset') {
      const t0 = Date.now();
      const DAY = 86400000, GAP = 30 * 60000;
      // Fail loudly: silently ignoring this would show pre-reset data as current.
      const { data: resets, error: resetErr } = await sb.from('cg_stats_resets')
        .select('reset_at').order('id', { ascending: false }).limit(1);
      if (resetErr) return new Response(JSON.stringify({ error: resetErr.message }), { status: 500, headers: CORS });
      const resetAt: string | null = resets?.[0]?.reset_at ?? null;
      const sinceISO = new Date(Math.max(t0 - 40 * DAY, resetAt ? Date.parse(resetAt) : 0)).toISOString();
      const { data: evs } = await paged(sb.from('analytics_events')
        .select('created_at, type, visitor_id, user_id, platform, duration_ms, device')
        .in('type', ['visit', 'game', 'campaign', 'versus', 'globequiz'])
        .gte('created_at', sinceISO).order('id', { ascending: true }));
      const rows = (evs || []).map((r: any) => ({
        t: new Date(r.created_at).getTime(), type: r.type,
        who: r.visitor_id || r.user_id || null, plat: r.platform || 'web', dur: r.duration_ms || 0, dev: r.device === 'mobile' ? 'mobile' : 'pc',
      })).filter((r) => r.who);
      const isPlay = (ty: string) => ty !== 'visit';
      const dayKey = (ms: number) => Math.floor(ms / DAY);
      const todayK = dayKey(t0);

      // Measured playtime, one row per game page visit (see report_play).
      const { data: ps, error: psErr } = await paged(sb.from('play_sessions')
        .select('started_at, platform, device, play_ms')
        .gte('started_at', sinceISO).order('started_at', { ascending: true }).order('id', { ascending: true }), 1000, 100000);
      if (psErr) return new Response(JSON.stringify({ error: String(psErr.message || psErr) }), { status: 500, headers: CORS });
      const visitsPlayed = (ps || []).map((r: any) => ({
        t: new Date(r.started_at).getTime(), plat: r.platform, dev: r.device === 'mobile' ? 'mobile' : 'pc', ms: r.play_ms || 0,
      }));

      const compute = (list: typeof rows, plays_: typeof visitsPlayed) => {
        // CrazyGames definitions: conversion = share of page visits that reach
        // 1 minute of play; playtime = average over visits that played at all.
        const measured = (ms: number) => {
          const v = plays_.filter((x) => x.t >= t0 - ms), played = v.filter((x) => x.ms > 0);
          return {
            conv: v.length ? +(v.filter((x) => x.ms >= 60000).length / v.length * 100).toFixed(2) : null,
            avgPlaySec: played.length ? Math.round(played.reduce((a, x) => a + x.ms, 0) / played.length / 1000) : null,
          };
        };
        const byWho = new Map<string, typeof rows>();
        for (const r of list) { const a = byWho.get(r.who!); if (a) a.push(r); else byWho.set(r.who!, [r]); }
        const win = (ms: number) => {
          const from = t0 - ms; const vis = new Set<string>(), players = new Set<string>();
          let plays = 0, starts = 0;
          for (const r of list) if (r.t >= from) {
            vis.add(r.who!); if (r.type !== 'visit') { players.add(r.who!); if (r.type !== 'game') plays++; else starts++; }
          }
          return { visitors: vis.size, players: players.size, plays, starts, ...measured(ms), bounce: vis.size ? Math.round((1 - players.size / vis.size) * 100) : 0 };
        };
        // sessions
        const sess: { start: number; len: number; plays: number; who: string }[] = [];
        let firstSeen = new Map<string, number>();
        for (const [who, arr] of byWho) {
          arr.sort((a, b) => a.t - b.t); firstSeen.set(who, arr[0].t);
          let s = arr[0].t, last = arr[0].t, p = isPlay(arr[0].type) ? 1 : 0;
          for (let i = 1; i < arr.length; i++) {
            if (arr[i].t - last > GAP) { sess.push({ start: s, len: last - s, plays: p, who }); s = arr[i].t; p = 0; }
            last = arr[i].t; if (isPlay(arr[i].type)) p++;
          }
          sess.push({ start: s, len: last - s, plays: p, who });
        }
        const sessIn = (ms: number) => {
          const ss = sess.filter((x) => x.start >= t0 - ms);
          const timed = ss.filter((x) => x.len > 0);
          return {
            sessions: ss.length,
            avgSessionSec: timed.length ? Math.round(timed.reduce((a, x) => a + x.len, 0) / timed.length / 1000) : 0,
            avgEventsPerSession: ss.length ? +(ss.reduce((a, x) => a + x.plays, 0) / ss.length).toFixed(2) : 0,
            sessionsPerVisitor: new Set(ss.map((x) => x.who)).size ? +(ss.length / new Set(ss.map((x) => x.who)).size).toFixed(2) : 0,
          };
        };
        // new vs returning in last 24h / 7d (first seen within the 40d window; older ones count as returning)
        const newRet = (ms: number) => {
          let n = 0, r = 0; const from = t0 - ms;
          for (const [who, arr] of byWho) {
            if (!arr.some((e) => e.t >= from)) continue;
            if (firstSeen.get(who)! >= from) n++; else r++;
          }
          return { newVisitors: n, returning: r };
        };
        // D1 / D7 / D30 retention by first-seen day cohort (only cohorts old enough)
        const ret = (d: number) => {
          let size = 0, back = 0;
          for (const [who, arr] of byWho) {
            const k0 = dayKey(firstSeen.get(who)!);
            if (todayK - k0 < d) continue;
            size++;
            if (arr.some((e) => dayKey(e.t) === k0 + d)) back++;
          }
          return { size, back, pct: size ? +(back / size * 100).toFixed(2) : null };
        };
        // live: visitors per 5-min bucket for the last hour + windows
        const live: number[] = Array(12).fill(0);
        const sets: Set<string>[] = Array.from({ length: 12 }, () => new Set());
        for (const r of list) { const ago = t0 - r.t; if (ago >= 0 && ago < 3600000) sets[11 - Math.floor(ago / 300000)].add(r.who!); }
        sets.forEach((s, i) => live[i] = s.size);
        const inLast = (ms: number) => new Set(list.filter((r) => r.t >= t0 - ms).map((r) => r.who)).size;
        // 14-day daily series (visitors, players, plays)
        const series: { day: number; visitors: number; players: number; plays: number }[] = [];
        for (let i = 13; i >= 0; i--) {
          const k = todayK - i; const v = new Set<string>(), p = new Set<string>(); let pl = 0;
          for (const r of list) if (dayKey(r.t) === k) { v.add(r.who!); if (r.type !== 'visit') { p.add(r.who!); if (r.type !== 'game') pl++; } }
          series.push({ day: k * DAY, visitors: v.size, players: p.size, plays: pl });
        }
        const gq = list.filter((r) => r.type === 'globequiz' && r.dur > 0);
        return {
          d1: win(DAY), d3: win(3 * DAY), d7: win(7 * DAY), d30: win(30 * DAY),
          s1: sessIn(DAY), s7: sessIn(7 * DAY), s30: sessIn(30 * DAY),
          nr1: newRet(DAY), nr7: newRet(7 * DAY),
          ret1: ret(1), ret7: ret(7), ret30: ret(30),
          live: { last5: inLast(5 * 60000), last30: inLast(30 * 60000), last60: inLast(3600000), buckets: live },
          series,
          avgGlobequizSec: gq.length ? Math.round(gq.reduce((a, r) => a + r.dur, 0) / gq.length / 1000) : 0,
        };
      };

      // CrazyGames only: the site's own traffic would skew every number.
      const cg = rows.filter((r) => r.plat === 'crazygames');
      const cgp = visitsPlayed.filter((r) => r.plat === 'crazygames');
      const by = (dev: string) => compute(cg.filter((r) => r.dev === dev), cgp.filter((r) => r.dev === dev));
      const data = { all: compute(cg, cgp), pc: by('pc'), mobile: by('mobile') };
      return new Response(JSON.stringify({ ok: true, generated_at: new Date().toISOString(), reset_at: resetAt, data }), { headers: CORS });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const onlineISO = new Date(nowMs - 5 * 60 * 1000).toISOString();
    const dauISO    = new Date(nowMs - 1 * 86400000).toISOString();
    const wauISO    = new Date(nowMs - 7 * 86400000).toISOString();
    const mauISO    = new Date(nowMs - 30 * 86400000).toISOString();

    const cnt = async (q: any): Promise<number> => {
      const { count } = await q;
      return count || 0;
    };

    // ── Ventana seleccionada ──────────────────────────────────────────────────
    // Para 'all' se busca la fecha real del primer registro/evento; para el resto
    // es simplemente "ahora - N días".
    let windowStartMs: number;
    const days = RANGE_DAYS[range];
    if (days != null) {
      windowStartMs = nowMs - days * 86400000;
    } else {
      const [firstProfile, firstEvent] = await Promise.all([
        sb.from('profiles').select('created_at').order('created_at', { ascending: true }).limit(1),
        sb.from('analytics_events').select('created_at').order('created_at', { ascending: true }).limit(1),
      ]);
      const candidates = [firstProfile.data?.[0]?.created_at, firstEvent.data?.[0]?.created_at]
        .filter(Boolean).map((s: string) => new Date(s).getTime());
      windowStartMs = candidates.length ? Math.min(...candidates) : nowMs - 30 * 86400000;
    }
    const windowISO = new Date(windowStartMs).toISOString();
    const granularity = chooseGranularity(nowMs - windowStartMs);
    const labels = buildLabels(granularity, windowStartMs, nowMs);

    // ── Todas las consultas independientes de esta ventana se lanzan juntas en un
    // solo Promise.all: antes iban en tandas secuenciales (totales → dau/wau/mau →
    // filas crudas → leaderboards → cuentas → países → cohortes), y cada tanda
    // sumaba su propio round-trip de red, haciendo el dashboard sensiblemente
    // lento en cualquier rango. Ninguna de estas depende del resultado de otra,
    // así que corren todas en paralelo.
    const [
      totalUsers, onlineNow, playingNow,
      totalCampaigns, totalVisits, versusTotal, totalGlobequiz,
      dau, wau, mau,
      profilesRes, gamesRes, visitsRes, campaignsRes, globequizRes,
      lbFlags, lbShapes, lbCities, lbMonuments, lbTotal, lbVersus,
      allProfilesRes, countryEventsRes, allEventsRes,
      founderEligibleRes, founderClaimedRes,
      versusFunnelRes, friendshipsRes, onlineUsersRes,
      currencyLedgerRes, xpConfigRes,
      allCampaignsForXpRes, allGlobequizForXpRes, allCurrencyLedgerRes,
      visitorUserBridgeRes,
      onlineGuestsRes, guestPresenceHistoryRes,
      verifiedAccountsRes,
      versusMatchesRes,
    ] = await Promise.all([
      cnt(sb.from('profiles').select('*', { count: 'exact', head: true })),
      cnt(sb.from('profiles').select('*', { count: 'exact', head: true }).gte('last_active', onlineISO)),
      cnt(sb.from('profiles').select('*', { count: 'exact', head: true }).eq('is_playing', true).gte('last_active', onlineISO)),
      // "Partidas" = Gira Mundial COMPLETA (los 4 modos, evento 'campaign' logueado
      // recién al terminar el último) + partidas versus terminadas + GlobeQuiz
      // ganado ('globequiz', standalone, no es parte de la Gira Mundial). NO se
      // cuenta por modo: jugar los 4 modos de una campaña son eventos 'game'
      // individuales (para el desglose "Partidas por modo"), pero solo 1
      // 'campaign' si se termina, y 0 si el jugador abandona antes de los 4 modos.
      cnt(sb.from('analytics_events').select('*', { count: 'exact', head: true }).eq('type', 'campaign')),
      cnt(sb.from('analytics_events').select('*', { count: 'exact', head: true }).eq('type', 'visit')),
      cnt(sb.from('analytics_events').select('*', { count: 'exact', head: true }).eq('type', 'versus')),
      cnt(sb.from('analytics_events').select('*', { count: 'exact', head: true }).eq('type', 'globequiz')),
      cnt(sb.from('profiles').select('*', { count: 'exact', head: true }).gte('last_active', dauISO)),
      cnt(sb.from('profiles').select('*', { count: 'exact', head: true }).gte('last_active', wauISO)),
      cnt(sb.from('profiles').select('*', { count: 'exact', head: true }).gte('last_active', mauISO)),
      paged(sb.from('profiles')
        .select('id, username, created_at, last_active, play_count, hs_total, vs_wins, vs_losses, is_supporter')
        .gte('created_at', windowISO).order('id', { ascending: true })),
      paged(sb.from('analytics_events').select('created_at, type, mode, score, user_id, visitor_id, country_code, session_type, guest_name, device, platform')
        .in('type', ['game', 'versus']).gte('created_at', windowISO).order('id', { ascending: true })),
      paged(sb.from('analytics_events').select('created_at, visitor_id, country_code, user_id, guest_name, device, source, platform')
        .eq('type', 'visit').gte('created_at', windowISO).order('id', { ascending: true })),
      paged(sb.from('analytics_events').select('created_at, score, user_id, visitor_id, country_code, guest_name, device, platform')
        .eq('type', 'campaign').gte('created_at', windowISO).order('id', { ascending: true })),
      paged(sb.from('analytics_events').select('created_at, score, user_id, visitor_id, country_code, duration_ms, streak, guest_name, device, platform')
        .eq('type', 'globequiz').gte('created_at', windowISO).order('id', { ascending: true })),
      sb.from('profiles').select('username, hs_flags, country_code').order('hs_flags', { ascending: false }).limit(25),
      sb.from('profiles').select('username, hs_shapes, country_code').order('hs_shapes', { ascending: false }).limit(25),
      sb.from('profiles').select('username, hs_cities, country_code').order('hs_cities', { ascending: false }).limit(25),
      sb.from('profiles').select('username, hs_monuments, country_code').order('hs_monuments', { ascending: false }).limit(25),
      sb.from('profiles').select('username, hs_total, country_code').order('hs_total', { ascending: false }).limit(25),
      sb.from('profiles').select('username, vs_wins, vs_losses, country_code').order('vs_wins', { ascending: false }).limit(25),
      paged(sb.from('profiles')
        .select('id, username, created_at, last_active, play_count, hs_total, hs_flags, hs_shapes, hs_cities, hs_monuments, vs_wins, vs_losses, is_supporter, country_code, crazygames_user_id')
        .order('last_active', { ascending: false, nullsFirst: false })
        .order('id', { ascending: true }), 1000, 20000),
      paged(sb.from('analytics_events')
        .select('user_id, country_code, created_at')
        .not('user_id', 'is', null)
        .not('country_code', 'is', null)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })),
      paged(sb.from('analytics_events')
        .select('created_at, user_id, type, session_type')
        .in('type', ['game', 'versus', 'versus_join'])
        .not('user_id', 'is', null)
        .order('id', { ascending: true })),
      // ── Fundador (primeros 100 RECLAMOS, no primeras 100 cuentas) ──────────
      // elegibles = is_founder=true todavía sin reclamar (pueden confirmar el
      // popup y equiparse); claimed = ya confirmaron (founder_popup_seen=true,
      // ver claim_founder_pack). Al llegar a 100 claimed, is_founder se revoca
      // sola del lado del server para quien no llegó a reclamar.
      sb.from('profiles')
        .select('username, created_at')
        .eq('is_founder', true).eq('founder_popup_seen', false)
        .order('created_at', { ascending: true }),
      sb.from('profiles')
        .select('username, founder_claimed_at')
        .eq('founder_popup_seen', true)
        .order('founder_claimed_at', { ascending: true }),
      // ── Funnel de invitaciones VS (ver logVersusFunnel en js/analytics.js) ──
      // session_type acá guarda el outcome (sent/accepted/declined/expired/
      // abandoned), no el tipo de sesión de partida individual como en 'game'.
      paged(sb.from('analytics_events')
        .select('created_at, session_type, mode, user_id')
        .eq('type', 'versus_funnel').gte('created_at', windowISO).order('id', { ascending: true })),
      // ── Amistades: para detectar spam de solicitudes y medir conectividad ──
      sb.from('friendships')
        .select('user_a, user_b, status, initiated_by, created_at'),
      // ── Quién está conectado/jugando AHORA MISMO ─────────────────────────
      // Lista real (no solo el conteo de onlineNow/playingNow arriba) para
      // que el panel pueda mostrar nombres, no solo un número — antes no
      // había forma de saber QUIÉN está online desde /stats.
      // Trae también todo lo necesario para el detalle de cuenta que se abre
      // al hacer click en un nombre en "Conectados ahora" (ver acctProfileCell
      // / openAccountProfile en stats/index.html) — así no hace falta una
      // consulta aparte por cada click.
      sb.from('profiles')
        .select('id, username, is_playing, playing_mode, last_active, device, last_platform, ' +
          'country_code, is_supporter, is_founder, created_at, hidden_from_rankings, ' +
          'hs_flags, hs_shapes, hs_cities, hs_monuments, hs_total, ' +
          'avg_sum_flags, avg_sum_shapes, avg_sum_cities, avg_sum_monuments, ' +
          'play_count, play_count_flags, play_count_shapes, play_count_cities, play_count_monuments, ' +
          'vs_wins, vs_losses, gq_streak_count, campaigns_completed')
        .gte('last_active', onlineISO)
        .order('is_playing', { ascending: false })
        .order('last_active', { ascending: false })
        .limit(200),
      // ── Economía (XP/monedas) — sistema todavía en diseño (ver
      // xp_system_config), pero el tracking crudo ya corre en vivo desde
      // js/analytics.js (logCampaignCurrency/logGlobequizCurrency).
      paged(sb.from('currency_ledger')
        .select('user_id, coins, xp, reason, ref_value, created_at')
        .gte('created_at', windowISO).order('id', { ascending: true })),
      sb.from('xp_system_config').select('rule_key, rule_value, description, status').order('id', { ascending: true }),
      // ── Cálculo EN VIVO (no una foto fija) de lo que cada cuenta debería
      // tener según el historial real de partidas — TODO el historial, sin
      // recortar por rango, porque un total acumulado no tiene sentido
      // "por período". Se recalcula en cada carga del panel.
      paged(sb.from('analytics_events').select('score, user_id').eq('type', 'campaign').not('user_id', 'is', null).order('id', { ascending: true })),
      paged(sb.from('analytics_events').select('streak, user_id').eq('type', 'globequiz').not('user_id', 'is', null).order('id', { ascending: true })),
      // Todo lo que currency_ledger tiene acumulado ALGUNA VEZ para cada
      // cuenta (no solo el rango elegido) — para poder comparar contra el
      // esperado y detectar inserts manipulados (alguien pegándose monedas
      // desde la consola del navegador, ya que el insert es anon sin
      // validación de monto del lado del server).
      // reason/ref_value/created_at hacen falta para el detalle del historial
      // completo por cuenta (ver allLedgerHistoryByUser más abajo) — antes solo
      // traía user_id/coins/xp y el historial salía con "Invalid Date"/"otro".
      paged(sb.from('currency_ledger').select('user_id, coins, xp, reason, ref_value, created_at').order('id', { ascending: true })),
      // ── Puente visitor_id → cuenta: el visitor_id NO cambia al crear
      // cuenta (sigue viajando en cada evento, ver js/analytics.js), así
      // que si el mismo visitor_id de un invitado aparece en algún evento
      // CON user_id puesto, es prueba casi certera de que es la misma
      // persona/dispositivo — mucho más fuerte que adivinar por nombre.
      // Todo el historial, sin recortar por rango.
      paged(sb.from('analytics_events')
        .select('visitor_id, user_id')
        .not('visitor_id', 'is', null)
        .not('user_id', 'is', null)
        .order('id', { ascending: true })),
      // ── Invitados conectados AHORA (ver guest_presence, js/analytics.js
      // guestHeartbeat) — sin esto, "Quién está conectado ahora" solo podía
      // ver profiles.last_active, que no existe para nadie sin cuenta.
      // Append-only (no upsert, ver comentario en guestHeartbeat): puede
      // haber varias filas por invitado dentro de esta ventana de 5min (un
      // latido cada ~15-25s) — se reduce a la más reciente por visitor_id
      // más abajo, por eso el límite es generoso.
      sb.from('guest_presence')
        .select('visitor_id, last_active, is_playing, playing_mode, guest_name, device, platform')
        .gte('last_active', onlineISO)
        .order('last_active', { ascending: false })
        .limit(5000),
      // ── Historial de nombres de invitado (TODA la ventana, no solo online)
      // — el nombre que alguien escribe en el splash recién queda guardado en
      // analytics_events con el próximo evento de PARTIDA (game/campaign); el
      // heartbeat de guest_presence (cada ~15-25s mientras navega) lo captura
      // fresco mucho antes, así que la pestaña "Invitados" ya no se queda
      // pegada en "Sin nombre puesto" hasta que la persona termine de jugar.
      paged(sb.from('guest_presence')
        .select('visitor_id, last_active, guest_name, country_code')
        .gte('last_active', windowISO).order('id', { ascending: true })),
      // ── Cuentas marcadas "verificadas" a mano (ver acción verify_account
      // más arriba) — integrityFlags las salta más abajo aunque su patrón de
      // juego siga viéndose estadísticamente raro.
      sb.from('verified_accounts').select('user_id, verified_at'),
      // ── Historial real de cada versus (ver versus_matches / record_versus_result)
      // — 1 fila por JUGADOR por partida; las filas con el mismo match_key son
      // la misma partida (1v1 = 2 filas, grupo = tantas como participantes).
      // Todo el historial, no solo la ventana elegida, para que el detalle de
      // una cuenta ("cuando clickees Versus") no dependa del rango del dashboard.
      paged(sb.from('versus_matches')
        .select('match_key, kind, mode, user_id, score, is_winner, coins, xp, created_at')
        .order('id', { ascending: false }), 1000, 20000),
    ]);

    const regRows      = profilesRes.data || [];
    // El modo Práctica NO cuenta como partida en ningún lado del panel: no tiene
    // ranking ni recompensas y su score no representa una partida real. Se filtra
    // acá, en el origen, así queda fuera de "Partidas por modo", del historial
    // por cuenta, del detalle de actividad, de integridad y de todo lo demás.
    const gameRows      = (gamesRes.data || []).filter((r: any) => !(r.type === 'game' && r.session_type === 'practice'));
    const visitRows     = visitsRes.data    || [];
    const campaignRows  = campaignsRes.data  || [];
    const globequizRows = globequizRes.data  || [];
    const singleRows    = gameRows.filter((r: any) => r.type === 'game');
    const versusRows    = gameRows.filter((r: any) => r.type === 'versus');
    // "Partidas" reales del período: Giras Mundiales completas + versus terminados
    // + GlobeQuiz ganado (standalone, no es parte de la Gira Mundial de 4 modos).
    const finishedRows  = [...campaignRows, ...versusRows, ...globequizRows];

    // Series por bucket (hora/día/mes según granularidad)
    const seriesRegs     = bucketByKey(regRows, labels, granularity);
    const seriesGames    = bucketByKey(finishedRows, labels, granularity);
    const seriesVersus   = bucketByKey(versusRows, labels, granularity);
    const visMap: Record<string, Set<string>> = {};
    for (const r of visitRows) {
      const k = keyFor(granularity, r.created_at as string);
      (visMap[k] = visMap[k] || new Set()).add(r.visitor_id || '?');
    }
    const seriesVisitors = labels.map((l) => (visMap[l] ? visMap[l].size : 0));

    // Partidas single-player por modo (dentro de la ventana)
    const byMode: Record<string, number> = { flags: 0, shapes: 0, cities: 0, monuments: 0 };
    for (const r of singleRows) {
      const m = (r.mode as string) || 'otro';
      byMode[m] = (byMode[m] || 0) + 1;
    }
    byMode.globequiz = globequizRows.length;

    // Versus por modo (dentro de la ventana)
    const versusByMode: Record<string, number> = { flags: 0, shapes: 0, cities: 0, monuments: 0 };
    for (const r of versusRows) {
      const m = (r.mode as string) || 'otro';
      versusByMode[m] = (versusByMode[m] || 0) + 1;
    }

    // Heatmap de actividad por hora del día (UTC): Giras Mundiales completas + versus
    const hourly = new Array(24).fill(0);
    for (const r of finishedRows) {
      const h = new Date(r.created_at as string).getUTCHours();
      hourly[h]++;
    }

    // Top países (visitantes únicos en la ventana)
    const countryVisitors: Record<string, Set<string>> = {};
    for (const r of visitRows) {
      const cc = (r.country_code as string) || 'XX';
      (countryVisitors[cc] = countryVisitors[cc] || new Set()).add(r.visitor_id || '?');
    }
    const topCountries = Object.entries(countryVisitors)
      .map(([code, set]) => ({ code, count: set.size }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);

    // ── Conversión por fuente de tráfico (ej. ?src=yt en el anuncio de
    // YouTube, ver getSource() en js/analytics.js) — visitantes únicos por
    // fuente vs. cuántos de esos visitor_id aparecen después en algún evento
    // de partida jugada, dentro de la misma ventana.
    const playedVisitorIds = new Set<string>([
      ...gameRows.map((r: any) => r.visitor_id),
      ...campaignRows.map((r: any) => r.visitor_id),
      ...globequizRows.map((r: any) => r.visitor_id),
    ].filter(Boolean));
    const sourceVisitors: Record<string, Set<string>> = {};
    for (const r of visitRows as any[]) {
      const src = r.source || '(sin fuente)';
      (sourceVisitors[src] = sourceVisitors[src] || new Set()).add(r.visitor_id || '?');
    }
    const topSources = Object.entries(sourceVisitors)
      .map(([source, set]) => {
        const played = [...set].filter((vid) => playedVisitorIds.has(vid)).length;
        return { source, visitors: set.size, played, rate: set.size > 0 ? Math.round((played / set.size) * 100) : 0 };
      })
      .sort((a, b) => b.visitors - a.visitors);

    // ── Breakdown by platform (web / crazygames / gd, see detectPlatform in
    // js/analytics.js). Events from before the `platform` column existed are
    // NULL and count as 'web' — the portal builds weren't live yet.
    // Accounts use profiles.crazygames_user_id (set by crazygames-auth): it
    // marks where the account was CREATED, not where it plays now.
    const platOf = (r: any): string => r.platform || 'web';
    const platformStats: Record<string, {
      visitors: Set<string>; players: Set<string>; visits: number;
      games: number; campaigns: number; versus: number; globequiz: number;
    }> = {};
    const plat = (k: string) => platformStats[k] ||= {
      visitors: new Set(), players: new Set(), visits: 0, games: 0, campaigns: 0, versus: 0, globequiz: 0,
    };
    for (const r of visitRows as any[]) { const p = plat(platOf(r)); p.visits++; p.visitors.add(r.visitor_id || '?'); }
    for (const r of singleRows as any[])    { const p = plat(platOf(r)); p.games++;     p.players.add(r.user_id || r.visitor_id || '?'); }
    for (const r of versusRows as any[])    { const p = plat(platOf(r)); p.versus++;    p.players.add(r.user_id || r.visitor_id || '?'); }
    for (const r of campaignRows as any[])  { const p = plat(platOf(r)); p.campaigns++; p.players.add(r.user_id || r.visitor_id || '?'); }
    for (const r of globequizRows as any[]) { const p = plat(platOf(r)); p.globequiz++; p.players.add(r.user_id || r.visitor_id || '?'); }
    const cgAccountsAll = (allProfilesRes.data || []).filter((p: any) => p.crazygames_user_id);
    const cgAccountsInRange = cgAccountsAll.filter((p: any) => p.created_at >= windowISO).length;
    const platforms = Object.entries(platformStats)
      .map(([platform, p]) => ({
        platform,
        visitors: p.visitors.size, players: p.players.size, visits: p.visits,
        games: p.campaigns + p.versus + p.globequiz, // same definition as period.games
        modeGames: p.games, campaigns: p.campaigns, versus: p.versus, globequiz: p.globequiz,
        newAccounts: platform === 'crazygames' ? cgAccountsInRange
          : platform === 'web' ? regRows.length - cgAccountsInRange : 0,
      }))
      .sort((a, b) => b.visitors - a.visitors);
    const platformAccounts = { crazygamesTotal: cgAccountsAll.length };

    // ── Funnel: visitantes únicos -> registros -> jugaron al menos 1 partida ──
    const uniqueVisitors = new Set(visitRows.map((r: any) => r.visitor_id || '?')).size;
    const registrations = regRows.length;
    const activePlayerIds = new Set(singleRows.map((r: any) => r.user_id).filter(Boolean));
    const activePlayers = activePlayerIds.size;

    // ── Retención "día 1" dentro de la ventana: de las cuentas creadas en el
    // rango, qué % volvió a estar activo en un día calendario posterior al de
    // su registro (aproximación simple con los datos disponibles: no hay log
    // de sesiones, solo last_active puntual).
    let returnedCohort = 0;
    for (const r of regRows) {
      if (!r.last_active) continue;
      if (dayKey(new Date(r.last_active)) > dayKey(new Date(r.created_at))) returnedCohort++;
    }
    const returnRate = registrations > 0 ? Math.round((returnedCohort / registrations) * 100) : 0;

    // ── Cuentas + historial de partidas (dentro de la ventana) ────────────────
    // Trae todas las cuentas (no solo las creadas en la ventana) para poder ver
    // el historial de partidas de cualquier usuario en el período elegido.
    const allProfiles = allProfilesRes.data || [];

    // ── All-time activity per account, from the raw events ────────────────
    // profiles.play_count only grows when a FULL Gira Mundial is saved
    // (add_game_score, js/results.js), so anyone who played standalone modes,
    // left a Gira half-way or only plays GloboReto showed "0 games / never
    // played" while their game list wasn't empty. Completed games use the
    // same definition as the dashboard totals (campaign + versus + GloboReto);
    // modes = individual mode games (practice excluded).
    const activityByUser: Record<string, { campaigns: number; versus: number; globequiz: number; modes: number }> = {};
    const act = (id: string) => activityByUser[id] ||= { campaigns: 0, versus: 0, globequiz: 0, modes: 0 };
    for (const e of (allEventsRes.data || []) as any[]) {
      if (!e.user_id) continue;
      if (e.type === 'versus' || e.type === 'versus_join') act(e.user_id).versus++;
      else if (e.type === 'game' && e.session_type !== 'practice') act(e.user_id).modes++;
    }
    for (const e of (allCampaignsForXpRes.data || []) as any[]) if (e.user_id) act(e.user_id).campaigns++;
    for (const e of (allGlobequizForXpRes.data || []) as any[]) if (e.user_id) act(e.user_id).globequiz++;
    const completedOf = (id: string) => {
      const a = activityByUser[id];
      return a ? a.campaigns + a.versus + a.globequiz : 0;
    };
    const playedAny = (id: string) => {
      const a = activityByUser[id];
      return !!a && (a.campaigns + a.versus + a.globequiz + a.modes) > 0;
    };
    const gamesByUser: Record<string, any[]> = {};
    for (const r of gameRows as any[]) {
      if (!r.user_id) continue;
      // Se incluye cada modo jugado; el front lo etiqueta como "Gira Mundial"
      // (session_type 'campaign') o "Suelto" (standalone / null en eventos
      // viejos). La práctica ya se filtró de gameRows más arriba.
      (gamesByUser[r.user_id] = gamesByUser[r.user_id] || []).push({
        type: r.type, mode: r.mode, score: r.score, created_at: r.created_at,
        session_type: r.session_type || null,
      });
    }
    // Giras Mundiales completas y GlobeQuiz ganado también en el historial
    // por cuenta (antes solo entraban las jugadas sueltas por modo/versus).
    for (const r of campaignRows as any[]) {
      if (!r.user_id) continue;
      (gamesByUser[r.user_id] = gamesByUser[r.user_id] || []).push({
        type: 'campaign', mode: null, score: r.score, created_at: r.created_at,
      });
    }
    for (const r of globequizRows as any[]) {
      if (!r.user_id) continue;
      (gamesByUser[r.user_id] = gamesByUser[r.user_id] || []).push({
        type: 'globequiz', mode: null, score: r.score, created_at: r.created_at,
        duration_ms: r.duration_ms ?? null, streak: r.streak ?? null,
      });
    }

    // ── País de creación de cuenta (aproximado) ───────────────────────────────
    // `profiles` no guarda país propio: se toma el país del evento MÁS ANTIGUO
    // con ese user_id (cualquier tipo: visit/game/versus), que en la práctica es
    // la primera visita logueada, es decir muy cerca del momento de registro.
    const countryByUser: Record<string, string> = {};
    for (const r of (countryEventsRes.data || []) as any[]) {
      if (!countryByUser[r.user_id]) countryByUser[r.user_id] = r.country_code; // primera aparición = la más vieja (orden asc)
    }

    // ── Eventos individuales de la ventana (para el panel "partidas de este día") ──
    // Se manda la lista cruda (no solo el conteo agregado) para poder abrir el
    // detalle al hacer clic en un punto del gráfico de actividad: hora exacta,
    // jugador (o "cuenta no registrada" si jugó sin loguearse) y país.
    const usernameById: Record<string, string> = {};
    for (const p of allProfiles as any[]) usernameById[p.id] = p.username;
    const events = [
      ...(gameRows as any[]).map((r) => ({
        created_at: r.created_at, type: r.type, mode: r.mode, score: r.score,
        // 'campaign' (Gira Mundial) | 'practice' | 'standalone' | null (partidas
        // viejas de antes de que existiera esta columna, o eventos 'versus' que
        // no la necesitan porque ya se distinguen por type).
        session_type: r.session_type || null,
        username: r.user_id ? (usernameById[r.user_id] || null) : null,
        guest_name: r.user_id ? null : (r.guest_name || null),
        country_code: r.country_code || null,
        device: r.device || null, platform: r.platform || 'web',
        duration_ms: null, streak: null,
      })),
      // Giras Mundiales completas y partidas de GlobeQuiz ganadas — antes solo
      // contaban para los totales/gráficos (finishedRows), no aparecían acá.
      // duration_ms/streak solo existen para globequiz (null en campaign).
      ...(campaignRows as any[]).map((r) => ({
        created_at: r.created_at, type: 'campaign', mode: null, score: r.score,
        session_type: 'campaign',
        username: r.user_id ? (usernameById[r.user_id] || null) : null,
        guest_name: r.user_id ? null : (r.guest_name || null),
        country_code: r.country_code || null,
        device: r.device || null, platform: r.platform || 'web',
        duration_ms: null, streak: null,
      })),
      ...(globequizRows as any[]).map((r) => ({
        created_at: r.created_at, type: 'globequiz', mode: null, score: r.score,
        session_type: 'standalone',
        username: r.user_id ? (usernameById[r.user_id] || null) : null,
        guest_name: r.user_id ? null : (r.guest_name || null),
        country_code: r.country_code || null,
        device: r.device || null, platform: r.platform || 'web',
        duration_ms: r.duration_ms ?? null, streak: r.streak ?? null,
      })),
    ];
    // Visitas individuales de la ventana (para el mismo panel de detalle: quién
    // entró a la página ese día, esté o no logueado).
    const visits = (visitRows as any[]).map((r) => ({
      created_at: r.created_at,
      username: r.user_id ? (usernameById[r.user_id] || null) : null,
      guest_name: r.user_id ? null : (r.guest_name || null),
      country_code: r.country_code || null,
      device: r.device || null, platform: r.platform || 'web',
    }));
    // Registros (cuentas creadas) de la ventana, para el mismo panel de detalle.
    const registrationsList = (regRows as any[]).map((r) => ({
      created_at: r.created_at, username: r.username,
    }));

    const accounts = allProfiles.map((p: any) => {
      const games = (gamesByUser[p.id] || []).sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
      return {
        id: p.id, username: p.username, created_at: p.created_at, last_active: p.last_active,
        play_count: p.play_count || 0, hs_total: p.hs_total || 0,
        vs_wins: p.vs_wins || 0, vs_losses: p.vs_losses || 0, is_supporter: !!p.is_supporter,
        // Account created through the CrazyGames auto-login (see crazygames-auth).
        is_crazygames: !!p.crazygames_user_id,
        // `profiles.country_code` es la fuente confiable (se backfillea una sola vez
        // al loguear, ver _ensureCountryCode en monuments.js); countryByUser (evento
        // más viejo con país en analytics_events) es solo fallback para cuentas que
        // por lo que sea todavía no lo tienen seteado ahí.
        country_code: p.country_code || countryByUser[p.id] || null,
        games_in_range: games.length, games,
        completed_games: completedOf(p.id),
        activity: activityByUser[p.id] || { campaigns: 0, versus: 0, globequiz: 0, modes: 0 },
        played_any: playedAny(p.id),
      };
    });

    // ── Usuarios activos por bucket (dentro del rango) ────────────────────────
    // Distinto de "partidas por bucket": acá interesa gente ÚNICA, no volumen de
    // eventos, para poder ver si la base de usuarios activos crece o se achica.
    const activeUserMap: Record<string, Set<string>> = {};
    for (const r of gameRows as any[]) {
      if (!r.user_id) continue;
      const k = keyFor(granularity, r.created_at as string);
      (activeUserMap[k] = activeUserMap[k] || new Set()).add(r.user_id);
    }
    const seriesActiveUsers = labels.map((l) => (activeUserMap[l] ? activeUserMap[l].size : 0));

    // ── Retención por cohorte de registro (semana a semana, ALL-TIME) ─────────
    // Independiente del rango elegido: usa todo el historial de eventos/cuentas
    // porque la pregunta ("¿la gente que se registra vuelve semana a semana?")
    // no tiene sentido recortada a los últimos N días. Con last_active solo (un
    // único timestamp) no se puede saber si alguien estuvo activo en la semana 2
    // específicamente, así que se reconstruye desde los eventos crudos.
    const WEEK_MS = 7 * 86400000;
    const MAX_COHORT_WEEKS = 6; // columnas W0..W6
    const allEvents = allEventsRes.data || [];
    const signupById: Record<string, number> = {};
    for (const p of allProfiles) signupById[p.id] = new Date(p.created_at).getTime();
    const activeWeeksByUser: Record<string, Set<number>> = {};
    for (const e of allEvents as any[]) {
      const signup = signupById[e.user_id];
      if (signup == null) continue;
      const offset = Math.floor((new Date(e.created_at as string).getTime() - signup) / WEEK_MS);
      if (offset < 0) continue;
      (activeWeeksByUser[e.user_id] = activeWeeksByUser[e.user_id] || new Set()).add(offset);
    }
    const cohortMap: Record<string, string[]> = {};
    for (const p of allProfiles as any[]) {
      const wkStartMs = Math.floor(new Date(p.created_at).getTime() / WEEK_MS) * WEEK_MS;
      const key = dayKey(new Date(wkStartMs));
      (cohortMap[key] = cohortMap[key] || []).push(p.id);
    }
    const cohortKeys = Object.keys(cohortMap).sort().reverse().slice(0, 8); // 8 cohortes más recientes
    const cohortRetention = cohortKeys.map((key) => {
      const ids = cohortMap[key];
      const cohortStartMs = new Date(key).getTime();
      const weeks: (number | null)[] = [];
      for (let w = 0; w <= MAX_COHORT_WEEKS; w++) {
        if (nowMs < cohortStartMs + w * WEEK_MS) { weeks.push(null); continue; } // semana aún no ocurrió
        const activeCount = ids.filter((id) => activeWeeksByUser[id]?.has(w)).length;
        weeks.push(ids.length > 0 ? Math.round((activeCount / ids.length) * 100) : 0);
      }
      return { cohort: key, size: ids.length, weeks };
    });

    // ── Profundidad de enganche: ¿la gente vuelve después de la 1ra partida? ──
    const playBuckets = { one: 0, few: 0, mid: 0, many: 0 };
    for (const p of allProfiles as any[]) {
      if (!playedAny(p.id)) continue;
      // Buckets by completed games; someone with only loose modes counts as 1.
      const pc = Math.max(1, completedOf(p.id));
      if (pc === 1) playBuckets.one++;
      else if (pc <= 5) playBuckets.few++;
      else if (pc <= 15) playBuckets.mid++;
      else playBuckets.many++;
    }

    // ── Cuentas en riesgo / perdidas: jugaron alguna vez pero no volvieron ────
    const atRisk = (allProfiles as any[])
      .filter((p) => playedAny(p.id) && p.last_active)
      .map((p) => ({
        username: p.username, play_count: completedOf(p.id), hs_total: p.hs_total || 0,
        last_active: p.last_active,
        days_inactive: Math.floor((nowMs - new Date(p.last_active).getTime()) / 86400000),
      }))
      .filter((p) => p.days_inactive >= 7)
      .sort((a, b) => b.days_inactive - a.days_inactive)
      .slice(0, 15);

    // ── Integridad: detectar juego ilegítimo (automatizado o puntaje fuera
    // de rango) cada vez que alguien juega. Se recalcula en cada carga del
    // panel, sobre la ventana de tiempo elegida (mismo período que el resto
    // del dashboard), y sobre TODOS los eventos crudos — así que cubre solo
    // con volver a cargar la página. Heurísticas, no certezas — cada flag
    // trae el motivo para revisar a ojo, no es un ban automático.
    //
    // Incluye partidas de INVITADOS (sin cuenta, identificados por
    // visitor_id): analytics_events guarda visitor_id en cada evento desde
    // antes de crear cuenta, y claim_anonymous_events() les pone user_id
    // recién al vincular. Como este cálculo relee los eventos crudos en
    // cada carga (no una foto vieja), en cuanto alguien reclama sus
    // partidas de invitado, esas partidas empiezan a aparecer acá con su
    // username real sin tocar nada de este código.
    function meanStd(values: number[]): { mean: number; std: number } {
      if (!values.length) return { mean: 0, std: 0 };
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      const variance = values.reduce((a, b) => a + (b - mean) * (b - mean), 0) / values.length;
      return { mean, std: Math.sqrt(variance) };
    }
    // Identidad de un evento: cuenta real si tiene user_id, si no un alias
    // corto de visitor_id ("Invitado abc123…"); null solo si no hay ninguno
    // de los dos (no debería pasar, pero por las dudas no se flaguea).
    function identityOf(r: { user_id?: string | null; visitor_id?: string | null }): string | null {
      if (r.user_id) return usernameById[r.user_id] || r.user_id;
      if (r.visitor_id) return `Invitado (${r.visitor_id.slice(0, 14)}…)`;
      return null;
    }
    function groupKey(r: { user_id?: string | null; visitor_id?: string | null }): string | null {
      return r.user_id || r.visitor_id || null;
    }
    const MIN_SAMPLE = 8; // no confiar en el z-score con muy pocos datos
    const integrityFlags: { username: string; type: string; mode: string | null; score: number | null; reason: string; created_at: string; severity: 'warn' | 'crit' }[] = [];
    const verifiedUserIds = new Set((verifiedAccountsRes.data || []).map((r: any) => r.user_id));
    function isVerified(r: { user_id?: string | null }): boolean {
      return !!(r.user_id && verifiedUserIds.has(r.user_id));
    }

    // A) Score de un modo suelto muy por encima del promedio de ESE modo
    // (posible trampa client-side, ej. editar el score antes de mandarlo).
    const scoresByMode: Record<string, number[]> = {};
    for (const r of singleRows as any[]) {
      if (r.score == null) continue;
      (scoresByMode[r.mode || 'otro'] = scoresByMode[r.mode || 'otro'] || []).push(r.score);
    }
    const modeStats: Record<string, { mean: number; std: number }> = {};
    for (const [mode, arr] of Object.entries(scoresByMode)) modeStats[mode] = meanStd(arr);
    for (const r of singleRows as any[]) {
      const identity = identityOf(r);
      if (r.score == null || !identity || isVerified(r)) continue;
      const mode = r.mode || 'otro';
      const st = modeStats[mode];
      if (!st || st.std === 0 || scoresByMode[mode].length < MIN_SAMPLE) continue;
      const z = (r.score - st.mean) / st.std;
      if (z > 4) {
        integrityFlags.push({
          username: identity, type: 'game', mode,
          score: r.score,
          reason: `Score de ${mode} muy por encima del promedio (z=${z.toFixed(1)}, promedio ${Math.round(st.mean)})`,
          created_at: r.created_at, severity: z > 6 ? 'crit' : 'warn',
        });
      }
    }

    // B) Score de Gira Mundial muy por encima del promedio.
    const campaignScores = (campaignRows as any[]).map((r) => r.score).filter((s: any) => s != null);
    const campaignStats = meanStd(campaignScores);
    if (campaignScores.length >= MIN_SAMPLE && campaignStats.std > 0) {
      for (const r of campaignRows as any[]) {
        const identity = identityOf(r);
        if (r.score == null || !identity || isVerified(r)) continue;
        const z = (r.score - campaignStats.mean) / campaignStats.std;
        if (z > 4) {
          integrityFlags.push({
            username: identity, type: 'campaign', mode: null,
            score: r.score,
            reason: `Score de Gira Mundial muy por encima del promedio (z=${z.toFixed(1)}, promedio ${Math.round(campaignStats.mean)})`,
            created_at: r.created_at, severity: z > 6 ? 'crit' : 'warn',
          });
        }
      }
    }

    // C) GlobeQuiz resuelto demasiado rápido o con demasiados intentos por
    // segundo para ser un humano tipeando/clickeando.
    for (const r of globequizRows as any[]) {
      const identity = identityOf(r);
      if (!identity || r.duration_ms == null || isVerified(r)) continue;
      const attempts = r.score || 1;
      const seconds = r.duration_ms / 1000;
      if (r.duration_ms < 3000) {
        integrityFlags.push({
          username: identity, type: 'globequiz', mode: null,
          score: attempts,
          reason: `Ganó GlobeQuiz en ${seconds.toFixed(1)}s — demasiado rápido para un humano`,
          created_at: r.created_at, severity: 'crit',
        });
      } else if (attempts / seconds > 2) {
        integrityFlags.push({
          username: identity, type: 'globequiz', mode: null,
          score: attempts,
          reason: `${attempts} intentos en ${seconds.toFixed(1)}s (${(attempts / seconds).toFixed(1)}/seg) — ritmo no humano`,
          created_at: r.created_at, severity: 'warn',
        });
      }
    }

    // D) Misma cuenta (o mismo invitado) completando Giras Mundiales con
    // menos de 3 minutos de diferencia — una Gira Mundial real implica
    // jugar 4 modos completos, no se puede repetir tan seguido jugando de
    // verdad.
    const campaignsByKeyForBot: Record<string, any[]> = {};
    for (const r of campaignRows as any[]) {
      const key = groupKey(r);
      if (!key || isVerified(r)) continue;
      (campaignsByKeyForBot[key] = campaignsByKeyForBot[key] || []).push(r);
    }
    for (const rows of Object.values(campaignsByKeyForBot)) {
      const sorted = (rows as any[]).sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
      for (let i = 1; i < sorted.length; i++) {
        const gapMs = new Date(sorted[i].created_at).getTime() - new Date(sorted[i - 1].created_at).getTime();
        if (gapMs < 3 * 60000) {
          integrityFlags.push({
            username: identityOf(sorted[i]) || '—', type: 'campaign', mode: null,
            score: sorted[i].score,
            reason: `Completó 2 Giras Mundiales con solo ${Math.round(gapMs / 1000)}s de diferencia — ritmo no humano`,
            created_at: sorted[i].created_at, severity: 'crit',
          });
        }
      }
    }

    integrityFlags.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    // Lista chica para el panel "Cuentas verificadas" (des-verificar desde ahí).
    const verifiedAccounts = ((verifiedAccountsRes.data || []) as any[])
      .map((r: any) => ({ username: usernameById[r.user_id] || r.user_id, verified_at: r.verified_at }))
      .sort((a: any, b: any) => new Date(b.verified_at).getTime() - new Date(a.verified_at).getTime());

    // ── Invitados: gente jugando SIN cuenta, para tener registro/alerta de
    // ellos aunque nunca se registren. Junta todo lo que dejan (visitas,
    // Giras Mundiales, modos sueltos) agrupado por visitor_id — el mismo ID
    // que usa claim_anonymous_events() para vincularlos si algún día crean
    // cuenta. "Monedas/XP que se llevaría" usa la misma fórmula que
    // js/analytics.js, para saber cuánto tiene acumulado ese invitado
    // aunque currency_ledger todavía no le haya asignado nada (sigue con
    // user_id null hasta que reclame).
    const guestMap: Record<string, {
      visitor_id: string; country_code: string | null; guest_name: string | null;
      first_seen: string; last_seen: string;
      visits: number; campaigns: number; games: number; globequiz: number;
      campaignCoins: number; campaignXp: number;
      history: { type: string; mode: string | null; score: number | null; created_at: string }[];
    }> = {};
    function touchGuest(visitorId: string, createdAt: string, countryCode: string | null, guestNameVal?: string | null) {
      const g = guestMap[visitorId] = guestMap[visitorId] || {
        visitor_id: visitorId, country_code: countryCode, guest_name: null,
        first_seen: createdAt, last_seen: createdAt,
        visits: 0, campaigns: 0, games: 0, globequiz: 0, campaignCoins: 0, campaignXp: 0, history: [],
      };
      if (countryCode && !g.country_code) g.country_code = countryCode;
      // Se queda con el nombre más reciente que se haya puesto (pudo
      // cambiarlo entre partidas), no el primero.
      if (guestNameVal && createdAt >= g.last_seen) g.guest_name = guestNameVal;
      if (createdAt < g.first_seen) g.first_seen = createdAt;
      if (createdAt > g.last_seen) g.last_seen = createdAt;
      return g;
    }
    for (const r of visitRows as any[]) {
      if (r.user_id || !r.visitor_id) continue;
      touchGuest(r.visitor_id, r.created_at, r.country_code, r.guest_name).visits++;
    }
    for (const r of singleRows as any[]) {
      if (r.user_id || !r.visitor_id) continue;
      const g = touchGuest(r.visitor_id, r.created_at, r.country_code, r.guest_name);
      g.games++;
      g.history.push({ type: 'game', mode: r.mode || null, score: r.score ?? null, created_at: r.created_at });
    }
    for (const r of campaignRows as any[]) {
      if (r.user_id || !r.visitor_id) continue;
      const steps = Math.floor((r.score || 0) / 250);
      const g = touchGuest(r.visitor_id, r.created_at, r.country_code, r.guest_name);
      g.campaigns++;
      g.campaignCoins += 10 + steps;
      g.campaignXp += 50 + steps * 3;
      g.history.push({ type: 'campaign', mode: null, score: r.score ?? null, created_at: r.created_at });
    }
    // GloboReto (GlobeQuiz standalone) — faltaba este loop por completo: un
    // invitado que SOLO jugó GloboReto (sin visitar/campaña/heartbeat de
    // presencia registrados) nunca entraba a guestMap y no aparecía en el
    // panel de Invitados. Misma fórmula que logGlobequizCurrency en
    // js/analytics.js (base 10 monedas / 20 xp, x1.15 cada 10 días de racha,
    // tope en 10 aplicaciones) para que la estimación "si se registra" sea
    // consistente con lo que realmente otorgaría el server.
    for (const r of globequizRows as any[]) {
      if (r.user_id || !r.visitor_id) continue;
      const mult = Math.pow(1.15, Math.min(Math.floor((r.streak || 0) / 10), 10));
      const g = touchGuest(r.visitor_id, r.created_at, r.country_code, r.guest_name);
      g.globequiz++;
      g.campaignCoins += 10 * mult;
      g.campaignXp += 20 * mult;
      g.history.push({ type: 'globequiz', mode: 'globequiz', score: r.score ?? null, created_at: r.created_at });
    }
    // Nombre en vivo (ver query de guest_presence más arriba): no suma a
    // visits/games/campaigns (no es un evento de esos), solo actualiza
    // nombre/país/last_seen si es más reciente que lo que ya había —
    // touchGuest ya resuelve "cuál es más nuevo" por timestamp sin importar
    // el orden en que se procesen estos loops.
    for (const r of (guestPresenceHistoryRes.data || []) as any[]) {
      if (!r.visitor_id) continue;
      touchGuest(r.visitor_id, r.last_active, r.country_code, r.guest_name);
    }
    const flaggedGuestIds = new Set(
      integrityFlags
        .map((f) => /^Invitado \(([^)]+)…\)$/.exec(f.username)?.[1])
        .filter(Boolean),
    );

    // ── Análisis de posibles conexiones con cuentas existentes ─────────────
    // Combina varias señales débiles (ninguna sola alcanza) en un puntaje de
    // confianza 0-99, y devuelve hasta 3 candidatos por invitado. Nunca se
    // aplica solo — es insumo para que el admin decida con el botón
    // "Vincular" (acción link_guest más arriba en este archivo).
    // CPU budget: Edge Functions are killed after ~2s of CPU, and this runs
    // guests x accounts. Keep one reusable DP row, skip pairs whose length gap
    // already rules out a match, and compare each distinct guest name once.
    let dpRow = new Int32Array(64);
    function levenshtein(a: string, b: string): number {
      const m = a.length, n = b.length;
      if (dpRow.length <= n) dpRow = new Int32Array(n + 1);
      for (let j = 0; j <= n; j++) dpRow[j] = j;
      for (let i = 1; i <= m; i++) {
        let diag = dpRow[0];
        dpRow[0] = i;
        const ca = a.charCodeAt(i - 1);
        for (let j = 1; j <= n; j++) {
          const up = dpRow[j];
          let best = diag;
          if (ca !== b.charCodeAt(j - 1)) {
            if (up < best) best = up;
            if (dpRow[j - 1] < best) best = dpRow[j - 1];
            best += 1;
          }
          dpRow[j] = best;
          diag = up;
        }
      }
      return dpRow[n];
    }
    const lowerNames = (allProfiles as any[])
      .map((p) => ({ username: p.username as string, un: (p.username || '').toLowerCase() as string }))
      .filter((p) => p.un);
    type NameMatch = { username: string; confidence: number; reason: string };
    const nameMatchCache = new Map<string, NameMatch[]>();
    function nameMatches(gn: string): NameMatch[] {
      let out = nameMatchCache.get(gn);
      if (out) return out;
      out = [];
      for (const { username, un } of lowerNames) {
        if (un === gn) { out.push({ username, confidence: 65, reason: 'Nombre idéntico' }); continue; }
        const maxLen = Math.max(gn.length, un.length);
        // distance >= length gap, so similarity can't reach 0.7
        if (1 - Math.abs(gn.length - un.length) / maxLen < 0.7) continue;
        const sim = 1 - levenshtein(gn, un) / maxLen;
        if (sim >= 0.7) out.push({ username, confidence: Math.round(sim * 40), reason: `Nombre parecido (${Math.round(sim * 100)}%)` });
      }
      nameMatchCache.set(gn, out);
      return out;
    }
    // Low-activity accounts grouped by country, with the signup date parsed once.
    const newAccountsByCountry = new Map<string, { username: string; createdMs: number }[]>();
    for (const p of allProfiles as any[]) {
      const cc = p.country_code || countryByUser[p.id];
      if (!cc || (p.play_count || 0) > 2) continue;
      let list = newAccountsByCountry.get(cc);
      if (!list) newAccountsByCountry.set(cc, list = []);
      list.push({ username: p.username, createdMs: new Date(p.created_at).getTime() });
    }
    // visitor_id -> user_id más frecuente con el que apareció ese mismo
    // visitor_id en algún evento YA logueado (el visitor_id no cambia al
    // crear cuenta). Si un visitor_id aparece con más de un user_id
    // distinto (dispositivo compartido entre cuentas) se toma el más
    // frecuente, pero es un caso raro.
    const visitorToUserCounts: Record<string, Record<string, number>> = {};
    for (const r of (visitorUserBridgeRes.data || []) as any[]) {
      const byUid = visitorToUserCounts[r.visitor_id] = visitorToUserCounts[r.visitor_id] || {};
      byUid[r.user_id] = (byUid[r.user_id] || 0) + 1;
    }
    const visitorToUser: Record<string, string> = {};
    for (const [vid, counts] of Object.entries(visitorToUserCounts)) {
      let bestUid = '', bestCount = 0;
      for (const [uid, c] of Object.entries(counts)) if (c > bestCount) { bestUid = uid; bestCount = c; }
      if (bestUid) visitorToUser[vid] = bestUid;
    }

    type Candidate = { username: string; confidence: number; reasons: string[] };
    function candidatesForGuest(g: { visitor_id: string; guest_name: string | null; country_code: string | null; last_seen: string }): Candidate[] {
      const byUsername: Record<string, Candidate> = {};
      function add(username: string, confidence: number, reason: string) {
        const c = byUsername[username] = byUsername[username] || { username, confidence: 0, reasons: [] };
        c.confidence = Math.min(99, c.confidence + confidence);
        c.reasons.push(reason);
      }
      // Señal más fuerte de todas: el propio visitor_id ya jugó logueado en
      // alguna cuenta en otro momento — no depende de que haya puesto
      // nombre ni de nada más, es casi certeza.
      const bridgedUid = visitorToUser[g.visitor_id];
      if (bridgedUid && usernameById[bridgedUid]) {
        add(usernameById[bridgedUid], 90, 'Este mismo dispositivo ya jugó logueado en esta cuenta');
      }
      if (g.guest_name) {
        const gn = g.guest_name.trim().toLowerCase();
        if (gn) for (const m of nameMatches(gn)) add(m.username, m.confidence, m.reason);
      }
      if (g.country_code) {
        const lastSeenMs = new Date(g.last_seen).getTime();
        for (const p of newAccountsByCountry.get(g.country_code) || []) {
          const gapMs = p.createdMs - lastSeenMs;
          // Se registró poco DESPUÉS de la última vez que este invitado
          // jugó, y todavía casi no jugó con la cuenta — compatible con
          // "este invitado se registró y siguió jugando ya logueado".
          if (gapMs >= 0 && gapMs <= 6 * 3600000) {
            add(p.username, 30, 'Se creó una cuenta poco después, mismo país');
          }
        }
      }
      return Object.values(byUsername).sort((a, b) => b.confidence - a.confidence).slice(0, 3);
    }

    const guests = Object.values(guestMap)
      .map((g) => ({
        ...g,
        history: g.history.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
        flagged: [...flaggedGuestIds].some((prefix) => prefix && g.visitor_id.startsWith(prefix)),
        candidates: candidatesForGuest(g),
        online: g.last_seen >= onlineISO,
      }))
      .sort((a, b) => new Date(b.last_seen).getTime() - new Date(a.last_seen).getTime());

    // ── Funnel de invitaciones VS: dónde se pierde la gente entre "invitó" y
    // "terminó la partida" (ver logVersusFunnel, js/analytics.js). 'finished'
    // no viene de acá: se reusa el conteo de versusRows (evento 'versus' ya
    // existente, logueado por el host en finish()).
    const funnelCounts = { sent: 0, accepted: 0, accept_failed: 0, declined: 0, expired: 0, abandoned: 0 };
    for (const r of (versusFunnelRes.data || []) as any[]) {
      const k = r.session_type as string;
      if (k && k in funnelCounts) (funnelCounts as any)[k]++;
    }
    const versusFunnel = { ...funnelCounts, finished: versusRows.length };

    // ── Historial real de cada versus (ver versus_matches / record_versus_result
    // más arriba) — agrupa las filas por match_key: cada grupo ES una partida,
    // con sus jugadores (nombre, puntaje, si ganó, coins/xp que se llevó) tal
    // como pasó, no una aproximación. Ordenado por fecha, más reciente primero.
    const versusMatchGroups: Record<string, any[]> = {};
    for (const r of (versusMatchesRes.data || []) as any[]) {
      (versusMatchGroups[r.match_key] = versusMatchGroups[r.match_key] || []).push(r);
    }
    const versusMatches = Object.entries(versusMatchGroups)
      .map(([matchKey, rows]) => {
        const sorted = rows.slice().sort((a, b) => (b.is_winner ? 1 : 0) - (a.is_winner ? 1 : 0) || b.score - a.score);
        return {
          match_key: matchKey,
          kind: rows[0].kind,
          mode: rows[0].mode,
          created_at: rows.map((r) => r.created_at).sort()[0], // la más vieja de las filas del grupo
          players: sorted.map((r) => ({
            username: usernameById[r.user_id] || null,
            score: r.score, is_winner: r.is_winner, coins: r.coins, xp: r.xp,
          })),
        };
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 500);

    // ── Amistades: pendientes vs aceptadas + quién manda solicitudes en masa ──
    // (detecta el patrón "una cuenta le pide amistad a toda la tabla de una",
    // que infla 'pending' sin ser actividad social real).
    const friendshipRows = (friendshipsRes.data || []) as any[];
    const friendCounts: Record<string, number> = { pending: 0, accepted: 0, blocked: 0 };
    const requestsBySender: Record<string, number> = {};
    for (const f of friendshipRows) {
      friendCounts[f.status] = (friendCounts[f.status] || 0) + 1;
      if (f.status === 'pending' && f.initiated_by) {
        requestsBySender[f.initiated_by] = (requestsBySender[f.initiated_by] || 0) + 1;
      }
    }
    const topSenders = Object.entries(requestsBySender)
      .map(([uid, count]) => ({ username: usernameById[uid] || uid, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    const social = {
      pending: friendCounts.pending || 0,
      accepted: friendCounts.accepted || 0,
      blocked: friendCounts.blocked || 0,
      topPendingSenders: topSenders,
    };
    // Amigos aceptados por cuenta (id -> conteo) — usado en el detalle de
    // cuenta de "Conectados ahora" (ver mergedOnlineUsers más abajo).
    const acceptedFriendCountById: Record<string, number> = {};
    for (const f of friendshipRows) {
      if (f.status !== 'accepted') continue;
      acceptedFriendCountById[f.user_a] = (acceptedFriendCountById[f.user_a] || 0) + 1;
      acceptedFriendCountById[f.user_b] = (acceptedFriendCountById[f.user_b] || 0) + 1;
    }

    // ── Estadísticas extra (rankings, versus, social) ────────────────────────
    // Todo sale de datos que ya se cargaron (perfiles + amistades): no suma
    // consultas nuevas.
    // Si algo de esto falla, el resto del panel sigue funcionando (extra = {error}).
    let extraOut: any = null;
    try {
    const profs = allProfiles as any[];
    const pct = (arr: number[], q: number) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(q * arr.length))] : 0);
    const scored = profs.filter((p) => (p.hs_total || 0) > 0);
    const scoredTotals = scored.map((p) => p.hs_total as number).sort((a, b) => a - b);
    const scoreBuckets: [number, number, string][] = [[0, 5000, '0 – 5 mil'], [5000, 10000, '5 – 10 mil'], [10000, 20000, '10 – 20 mil'], [20000, 40000, '20 – 40 mil'], [40000, Infinity, '40 mil o más']];
    const bestByMode: Record<string, { username: string; score: number } | null> = {};
    for (const [mode, col] of [['flags', 'hs_flags'], ['shapes', 'hs_shapes'], ['cities', 'hs_cities'], ['monuments', 'hs_monuments']] as [string, string][]) {
      let best: any = null;
      for (const p of profs) if ((p[col] || 0) > (best ? best[col] : 0)) best = p;
      bestByMode[mode] = best ? { username: best.username, score: best[col] } : null;
    }
    const byCountryScore: Record<string, { n: number; sum: number }> = {};
    for (const p of scored) {
      if (!p.country_code) continue;
      const c = (byCountryScore[p.country_code] = byCountryScore[p.country_code] || { n: 0, sum: 0 });
      c.n++; c.sum += p.hs_total;
    }
    const rankingsExtra = {
      players: scored.length,
      avg: scored.length ? Math.round(scoredTotals.reduce((a, b) => a + b, 0) / scored.length) : 0,
      median: pct(scoredTotals, 0.5),
      p90: pct(scoredTotals, 0.9),
      best: scoredTotals.length ? scoredTotals[scoredTotals.length - 1] : 0,
      distribution: scoreBuckets.map(([lo, hi, label]) => ({ label, count: scored.filter((p) => p.hs_total >= lo && p.hs_total < hi).length })),
      bestByMode,
      byCountry: Object.entries(byCountryScore)
        .map(([country, v]) => ({ country, players: v.n, avg: Math.round(v.sum / v.n) }))
        .sort((a, b) => b.players - a.players).slice(0, 8),
    };

    const vsPlayers = profs.filter((p) => (p.vs_wins || 0) + (p.vs_losses || 0) > 0);
    const vsWinsSum = vsPlayers.reduce((a, p) => a + (p.vs_wins || 0), 0);
    const vsGamesSum = vsPlayers.reduce((a, p) => a + (p.vs_wins || 0) + (p.vs_losses || 0), 0);
    const vsRow = (p: any) => ({ username: p.username, wins: p.vs_wins || 0, losses: p.vs_losses || 0, country: p.country_code || null });
    const versusExtra = {
      players: vsPlayers.length,
      matches: vsWinsSum,
      avgGames: vsPlayers.length ? Math.round((vsGamesSum / vsPlayers.length) * 10) / 10 : 0,
      topWinRate: vsPlayers.filter((p) => (p.vs_wins || 0) + (p.vs_losses || 0) >= 5)
        .map((p) => ({ ...vsRow(p), rate: Math.round(((p.vs_wins || 0) / ((p.vs_wins || 0) + (p.vs_losses || 0))) * 100) }))
        .sort((a, b) => b.rate - a.rate || b.wins - a.wins).slice(0, 10),
      mostActive: vsPlayers.map((p) => ({ ...vsRow(p), games: (p.vs_wins || 0) + (p.vs_losses || 0) }))
        .sort((a, b) => b.games - a.games).slice(0, 10),
    };

    const acceptedRows = friendshipRows.filter((f) => f.status === 'accepted');
    const friendCountByUser: Record<string, number> = {};
    for (const f of acceptedRows) {
      friendCountByUser[f.user_a] = (friendCountByUser[f.user_a] || 0) + 1;
      friendCountByUser[f.user_b] = (friendCountByUser[f.user_b] || 0) + 1;
    }
    const withFriends = Object.keys(friendCountByUser).length;
    const newFriendRows = acceptedRows.filter((f) => f.created_at && f.created_at >= windowISO);
    const socialExtra = {
      accountsWithFriends: withFriends,
      pctWithFriends: profs.length ? Math.round((withFriends / profs.length) * 100) : 0,
      avgFriends: withFriends ? Math.round(((acceptedRows.length * 2) / withFriends) * 10) / 10 : 0,
      acceptanceRate: (friendCounts.accepted + friendCounts.pending) ? Math.round((friendCounts.accepted / (friendCounts.accepted + friendCounts.pending)) * 100) : 0,
      newInPeriod: newFriendRows.length,
      newSeries: bucketByKey(newFriendRows, labels, granularity),
      topConnected: Object.entries(friendCountByUser)
        .map(([uid, n]) => ({ username: usernameById[uid] || uid, friends: n }))
        .sort((a, b) => b.friends - a.friends).slice(0, 10),
    };
    extraOut = { rankings: rankingsExtra, versus: versusExtra, social: socialExtra };
    } catch (e) { extraOut = { error: String(e) }; }

    // ── Economía (XP/monedas): sistema todavía sin lanzar (ver
    // xp_system_config), esto es solo el historial crudo acumulado hasta
    // ahora para poder ver cómo viene creciendo antes de armar la UI real.
    const currencyRows = (currencyLedgerRes.data || []) as any[];
    const currencyByReason: Record<string, { count: number; coins: number; xp: number }> = {};
    const currencyByUser: Record<string, { coins: number; xp: number }> = {};
    // Per-account ledger detail (date, reason/mode, coins, xp) — feeds the
    // expandable row under "Top acumulado por cuenta" so an admin can see
    // WHERE each account's total came from, not just the sum.
    const currencyHistoryByUser: Record<string, { reason: string; coins: number; xp: number; ref_value: number | null; created_at: string }[]> = {};
    let currencyTotalCoins = 0, currencyTotalXp = 0;
    for (const r of currencyRows) {
      const reason = r.reason || 'otro';
      const bucket = currencyByReason[reason] = currencyByReason[reason] || { count: 0, coins: 0, xp: 0 };
      bucket.count++; bucket.coins += r.coins || 0; bucket.xp += r.xp || 0;
      currencyTotalCoins += r.coins || 0; currencyTotalXp += r.xp || 0;
      if (r.user_id) {
        const u = currencyByUser[r.user_id] = currencyByUser[r.user_id] || { coins: 0, xp: 0 };
        u.coins += r.coins || 0; u.xp += r.xp || 0;
        (currencyHistoryByUser[r.user_id] = currencyHistoryByUser[r.user_id] || []).push({
          reason, coins: r.coins || 0, xp: r.xp || 0, ref_value: r.ref_value ?? null, created_at: r.created_at,
        });
      }
    }
    const currencyTopEarners = Object.entries(currencyByUser)
      .map(([uid, v]) => ({
        username: usernameById[uid] || uid, coins: v.coins, xp: v.xp,
        history: (currencyHistoryByUser[uid] || [])
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
          .slice(0, 50),
      }))
      .sort((a, b) => b.coins - a.coins)
      .slice(0, 15);
    // Tope duro de nivel (ver levelFromXp más abajo) — se manda acá para que
    // el panel lo muestre como referencia fija, en vez de tenerlo hardcodeado
    // por separado en dos lugares que podrían desincronizarse.
    const LEVEL_CAP = 100;

    // ── Retroactivo EN VIVO + detección de manipulación ───────────────────
    // Mismas fórmulas que js/analytics.js (coinsFromScore/xpFromScore para
    // Gira Mundial, base+multiplicador de racha para GlobeQuiz) pero
    // recalculadas acá server-side sobre TODO el historial de
    // analytics_events, que el cliente solo puede insertar (nunca leer ni
    // editar) — a diferencia de currency_ledger, cuyo insert es anon sin
    // validar el monto, así que alguien podría abrir la consola del
    // navegador y insertarse coins/xp inventados ahí. Comparando el
    // "esperado" (este cálculo) contra lo que currency_ledger tiene
    // realmente acumulado, cualquier exceso es sospechoso.
    function levelFromXp(xp: number): number {
      return Math.min(Math.floor((25 + Math.sqrt(625 + 100 * xp)) / 50), LEVEL_CAP);
    }
    function levelUpBonusCoins(level: number): number {
      let total = 0;
      for (let lvl = 2; lvl <= level; lvl++) {
        if (lvl === 100) total += 10000;
        else if (lvl % 10 === 0) total += Math.round((20 + Math.pow(lvl - 1, 1.6) * 2) * 1.25);
        else total += Math.round(20 + Math.pow(lvl - 1, 1.6) * 2);
      }
      return total;
    }
    // ── Daily login bonus (table daily_bonus_claims): every account's claims, recalculated on each
    // panel refresh so the Admin > "Bono diario" page is live. The coins also count in the expected
    // balance below (they are real balance for the player but never touch currency_ledger).
    const { data: dbData } = await paged(sb.from('daily_bonus_claims')
      .select('user_id, visitor_id, claim_date, day_number, coins, created_at')
      .order('created_at', { ascending: false }));
    const dbRows = (dbData || []) as any[];
    // guests (no account yet): show their name from guest_presence, keyed by visitor id
    const dbGuestIds = [...new Set(dbRows.filter((r) => !r.user_id && r.visitor_id).map((r) => r.visitor_id as string))];
    const dbGuestNames = await guestNames(sb, dbGuestIds);
    const todayUTC = new Date().toISOString().slice(0, 10);
    const yestUTC = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const dbByUser: Record<string, any[]> = {};
    for (const r of dbRows) { const k = r.user_id || ('v:' + r.visitor_id); (dbByUser[k] = dbByUser[k] || []).push(r); }
    const dbAccounts = Object.entries(dbByUser).map(([uid, list]) => {
      list.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));   // newest first
      const last = list[0];
      const isGuest = uid.startsWith('v:');
      const vid = isGuest ? uid.slice(2) : '';
      return {
        username: isGuest ? ('👤 ' + (dbGuestNames[vid] || 'Invitado') + ' · ' + vid.slice(-6)) : (usernameById[uid] || uid),
        isGuest,
        lastDate: last.claim_date, lastAt: last.created_at, day: last.day_number,
        claimedToday: last.claim_date === todayUTC,
        streakAlive: last.claim_date === todayUTC || last.claim_date === yestUTC,
        claims: list.length,
        totalCoins: list.reduce((a, r) => a + (r.coins || 0), 0),
        history: list.slice(0, 60).map((r) => ({ date: r.claim_date, day: r.day_number, coins: r.coins, at: r.created_at })),
      };
    }).sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
    const dbByDay: { date: string; claims: number; coins: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      const rows = dbRows.filter((r) => r.claim_date === d);
      dbByDay.push({ date: d, claims: rows.length, coins: rows.reduce((a, r) => a + (r.coins || 0), 0) });
    }
    const dailyBonus = {
      today: todayUTC,
      rewards: [10, 15, 20, 30, 40, 50, 75],
      claimsToday: dbRows.filter((r) => r.claim_date === todayUTC).length,
      coinsToday: dbRows.filter((r) => r.claim_date === todayUTC).reduce((a, r) => a + (r.coins || 0), 0),
      activeStreaks: dbAccounts.filter((a) => a.streakAlive).length,
      accounts: dbAccounts.length,
      totalClaims: dbRows.length,
      totalCoins: dbRows.reduce((a, r) => a + (r.coins || 0), 0),
      byDay: dbByDay,
      list: dbAccounts,
    };
    const expectedByUser: Record<string, { coins: number; xp: number }> = {};
    for (const r of (allCampaignsForXpRes.data || []) as any[]) {
      const steps = Math.floor((r.score || 0) / 250);
      const u = expectedByUser[r.user_id] = expectedByUser[r.user_id] || { coins: 0, xp: 0 };
      u.coins += 10 + steps; u.xp += 50 + steps * 3;
    }
    for (const r of (allGlobequizForXpRes.data || []) as any[]) {
      const mult = Math.pow(1.15, Math.min(Math.floor((r.streak || 0) / 10), 10));
      const u = expectedByUser[r.user_id] = expectedByUser[r.user_id] || { coins: 0, xp: 0 };
      u.coins += Math.round(10 * mult); u.xp += Math.round(20 * mult);
    }
    // Versus (win 20c/10xp, loss 5c/2xp, capped 10/day) is granted SERVER-side
    // by grant_versus_currency (SECURITY DEFINER) — the ledger rows are
    // trustworthy, so "expected" for versus IS what the ledger holds; add it
    // here so xpRetroactive doesn't flag it as a suspicious excess.
    for (const r of (allCurrencyLedgerRes.data || []) as any[]) {
      if (!r.user_id || (r.reason !== 'versus_win' && r.reason !== 'versus_loss')) continue;
      const u = expectedByUser[r.user_id] = expectedByUser[r.user_id] || { coins: 0, xp: 0 };
      u.coins += r.coins || 0; u.xp += r.xp || 0;
    }
    const actualLedgerByUser: Record<string, { coins: number; xp: number }> = {};
    // Historial COMPLETO (no recortado por rango, como el resto de este
    // cálculo retroactivo) por cuenta — alimenta el detalle que se ve al
    // hacer click en la alerta de "sin explicar" en el panel.
    const allLedgerHistoryByUser: Record<string, { reason: string; coins: number; xp: number; ref_value: number | null; created_at: string }[]> = {};
    for (const r of (allCurrencyLedgerRes.data || []) as any[]) {
      if (!r.user_id) continue;
      const u = actualLedgerByUser[r.user_id] = actualLedgerByUser[r.user_id] || { coins: 0, xp: 0 };
      u.coins += r.coins || 0; u.xp += r.xp || 0;
      (allLedgerHistoryByUser[r.user_id] = allLedgerHistoryByUser[r.user_id] || []).push({
        reason: r.reason || 'otro', coins: r.coins || 0, xp: r.xp || 0, ref_value: r.ref_value ?? null, created_at: r.created_at,
      });
    }
    for (const r of dbRows) {
      if (!r.user_id) continue;   // guest claims aren't part of any account's balance (until they register)
      const u = expectedByUser[r.user_id] = expectedByUser[r.user_id] || { coins: 0, xp: 0 };
      u.coins += r.coins || 0;
    }
    const xpRetroactive = Object.entries(expectedByUser)
      .map(([uid, exp]) => {
        const level = levelFromXp(exp.xp);
        const levelBonus = levelUpBonusCoins(level);
        const actual = actualLedgerByUser[uid] || { coins: 0, xp: 0 };
        // El sistema todavía no paga premios de nivel en vivo (no hay UI de
        // niveles), así que lo único que currency_ledger debería tener
        // acumulado es la parte "gameplay" — cualquier cosa por encima de
        // eso (con un margen chico por redondeos) es sospechosa.
        const suspiciousCoins = Math.max(0, actual.coins - exp.coins);
        // Una cuenta VERIFICADA a mano (ver verify_account) nunca vuelve a
        // mostrarse como sospechosa acá, aunque suspiciousCoins siga siendo
        // >5 por algún desfasaje de redondeo — el admin ya la revisó.
        const verified = verifiedUserIds.has(uid);
        return {
          username: usernameById[uid] || uid,
          totalXp: exp.xp, level,
          gameplayCoins: exp.coins, levelBonusCoins: levelBonus, totalCoins: exp.coins + levelBonus,
          ledgerActualCoins: actual.coins, ledgerActualXp: actual.xp,
          suspicious: suspiciousCoins > 5 && !verified, // margen chico por redondeo entre eventos
          suspiciousCoins, verified,
          history: (allLedgerHistoryByUser[uid] || [])
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
            .slice(0, 80),
        };
      })
      .sort((a, b) => b.totalXp - a.totalXp);

    // ── Monedas/XP por versus (otorgado server-side, tope 10/día) ─────────
    const vcRows = currencyRows.filter((r: any) => r.reason === 'versus_win' || r.reason === 'versus_loss');
    const vcPerUserDay: Record<string, number> = {};
    for (const r of vcRows) {
      if (!r.user_id) continue;
      const k = r.user_id + '|' + (r.created_at as string).slice(0, 10);
      vcPerUserDay[k] = (vcPerUserDay[k] || 0) + 1;
    }
    const versusCurrency = {
      grants:    vcRows.length,
      wins:      vcRows.filter((r: any) => r.reason === 'versus_win').length,
      losses:    vcRows.filter((r: any) => r.reason === 'versus_loss').length,
      coins:     vcRows.reduce((s: number, r: any) => s + (r.coins || 0), 0),
      xp:        vcRows.reduce((s: number, r: any) => s + (r.xp || 0), 0),
      series:    bucketByKey(vcRows, labels, granularity),
      // (usuario, día) que llegaron al tope de 10 en el período
      capHitUserDays: Object.values(vcPerUserDay).filter((n) => n >= 10).length,
    };

    const economy = {
      totalCoins: currencyTotalCoins,
      totalXp: currencyTotalXp,
      eventCount: currencyRows.length,
      levelCap: LEVEL_CAP,
      byReason: currencyByReason,
      versusCurrency,
      topEarners: currencyTopEarners,
      config: (xpConfigRes.data || []).map((r: any) => ({
        key: r.rule_key, value: r.rule_value, description: r.description, status: r.status,
      })),
      // Cálculo EN VIVO (se recalcula en cada carga, no una foto guardada):
      // qué tendría cada cuenta según su historial real de partidas +
      // comparación contra lo que currency_ledger tiene realmente acumulado,
      // para detectar manipulación (inserts que no matchean la fórmula).
      retroactive: xpRetroactive,
    };

    // ── Insights narrativos (todos all-time, sirven para el resumen ejecutivo) ─
    const everPlayed = (allProfiles as any[]).filter((p) => playedAny(p.id)).length;
    const neverPlayedCount = allProfiles.length - everPlayed;
    const insights = {
      totalUsersAllTime: allProfiles.length,
      everPlayed,
      neverPlayedCount,
      neverPlayedPct: allProfiles.length ? Math.round((neverPlayedCount / allProfiles.length) * 100) : 0,
      oneAndDone: playBuckets.one,
      oneAndDonePct: everPlayed ? Math.round((playBuckets.one / everPlayed) * 100) : 0,
      atRiskCount: atRisk.length,
    };

    // ── Invitados conectados ahora (ver guest_presence más arriba) — se
    // mezclan con las cuentas para que "En línea ahora"/"Jugando ahora" los
    // cuente también, no solo profiles. `username: null` + `guest_name`
    // distingue una fila de invitado del lado del front (ver renderOnlineUsers,
    // stats/index.html).
    // Reduce a 1 fila por visitor_id (la más reciente) — ya vienen ordenadas
    // last_active desc, así que la primera aparición de cada visitor_id es
    // la que gana.
    const onlineGuestByVisitor: Record<string, any> = {};
    for (const g of (onlineGuestsRes.data || []) as any[]) {
      if (!onlineGuestByVisitor[g.visitor_id]) onlineGuestByVisitor[g.visitor_id] = g;
    }
    const onlineGuestRows = Object.values(onlineGuestByVisitor) as any[];
    const onlineGuestsCount  = onlineGuestRows.length;
    const playingGuestsCount = onlineGuestRows.filter((g) => g.is_playing).length;
    const mergedOnlineUsers = [
      ...(onlineUsersRes.data || []).map((p: any) => ({
        username: p.username, guest_name: null, is_playing: !!p.is_playing,
        playing_mode: p.playing_mode || null, last_active: p.last_active, device: p.device || null,
        platform: p.last_platform || 'web',
        // Detalle de cuenta (ver openAccountProfile en stats/index.html):
        // todo lo que el panel de perfil in-game también muestra.
        profile: {
          id: p.id, country_code: p.country_code || null,
          is_supporter: !!p.is_supporter, is_founder: !!p.is_founder,
          created_at: p.created_at, hidden_from_rankings: !!p.hidden_from_rankings,
          hs: { flags: p.hs_flags || 0, shapes: p.hs_shapes || 0, cities: p.hs_cities || 0, monuments: p.hs_monuments || 0, total: p.hs_total || 0 },
          avg: {
            flags:     p.avg_sum_flags     && (p.play_count_flags     || p.play_count) ? Math.round(p.avg_sum_flags     / (p.play_count_flags     || p.play_count)) : 0,
            shapes:    p.avg_sum_shapes    && (p.play_count_shapes    || p.play_count) ? Math.round(p.avg_sum_shapes    / (p.play_count_shapes    || p.play_count)) : 0,
            cities:    p.avg_sum_cities    && (p.play_count_cities    || p.play_count) ? Math.round(p.avg_sum_cities    / (p.play_count_cities    || p.play_count)) : 0,
            monuments: p.avg_sum_monuments && (p.play_count_monuments || p.play_count) ? Math.round(p.avg_sum_monuments / (p.play_count_monuments || p.play_count)) : 0,
          },
          plays: { flags: p.play_count_flags || 0, shapes: p.play_count_shapes || 0, cities: p.play_count_cities || 0, monuments: p.play_count_monuments || 0 },
          play_count: p.play_count || 0,
          vs_wins: p.vs_wins || 0, vs_losses: p.vs_losses || 0,
          gq_streak_count: p.gq_streak_count || 0,
          campaigns_completed: p.campaigns_completed || 0,
          friends: acceptedFriendCountById[p.id] || 0,
        },
      })),
      ...onlineGuestRows.map((g: any) => ({
        username: null, guest_name: g.guest_name || null, is_playing: !!g.is_playing,
        playing_mode: g.playing_mode || null, last_active: g.last_active, device: g.device || null,
        platform: g.platform || 'web',
      })),
    ].sort((a, b) => {
      if (!!a.is_playing !== !!b.is_playing) return a.is_playing ? -1 : 1;
      return new Date(b.last_active).getTime() - new Date(a.last_active).getTime();
    });

    // ── GloboReto: todo lo exclusivo del modo. score = intentos, duration_ms =
    // tiempo total hasta acertar (no se guarda el tiempo de cada intento por
    // separado, así que el promedio por intento es duración / intentos).
    const nyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
    const todayNY = nyFmt.format(now);
    const yesterdayNY = nyFmt.format(new Date(now.getTime() - 86400000));
    const { data: streakProfiles } = await sb.from('profiles')
      .select('username, country_code, gq_streak_count, gq_streak_last_date, gq_today_time_ms')
      .gt('gq_streak_count', 0).gte('gq_streak_last_date', yesterdayNY)
      .order('gq_streak_count', { ascending: false }).limit(200);
    const gqActiveStreaks = (streakProfiles || []).map((p: any) => ({
      username: p.username, country: p.country_code || null, streak: p.gq_streak_count,
      last_date: p.gq_streak_last_date, playedToday: p.gq_streak_last_date === todayNY,
      todaySeconds: p.gq_today_time_ms != null ? Math.round(p.gq_today_time_ms / 100) / 10 : null,
    }));
    // Rachas perdidas pero todavía recuperables: last_date < ayer (ya se
    // perdió) y today <= last_date + 3 (ventana de 48h después del día
    // fallado, ver get_gq_streak_status en 20260920190000_gq_streak_restore.sql),
    // con al menos 1 de los 3 recuperos del mes NY sin usar.
    const monthNY = todayNY.slice(0, 7);
    const restoreCutoffNY = nyFmt.format(new Date(now.getTime() - 3 * 86400000));
    const { data: lostStreakProfiles } = await sb.from('profiles')
      .select('username, country_code, gq_streak_count, gq_streak_last_date, gq_restores_month, gq_restores_used')
      .gt('gq_streak_count', 0).lt('gq_streak_last_date', yesterdayNY).gte('gq_streak_last_date', restoreCutoffNY)
      .order('gq_streak_last_date', { ascending: false }).limit(200);
    const gqRestorableStreaks = (lostStreakProfiles || [])
      .map((p: any) => {
        const used = p.gq_restores_month === monthNY ? (p.gq_restores_used || 0) : 0;
        const deadline = new Date(new Date(p.gq_streak_last_date + 'T00:00:00Z').getTime() + 3 * 86400000)
          .toISOString().slice(0, 10);
        return {
          username: p.username, country: p.country_code || null, streak: p.gq_streak_count,
          last_date: p.gq_streak_last_date, restoresLeft: Math.max(3 - used, 0), deadline,
        };
      })
      .filter((r: any) => r.restoresLeft > 0);
    const gqDay: Record<string, { accounts: Set<string>; guests: Set<string>; games: number }> = {};
    const gqPlayers = new Set<string>();
    const gqSecs: number[] = [];
    let gqAttempts = 0, gqAttemptsN = 0;
    for (const r of globequizRows as any[]) {
      const day = nyFmt.format(new Date(r.created_at));
      const d = gqDay[day] ||= { accounts: new Set(), guests: new Set(), games: 0 };
      d.games++;
      if (r.user_id) d.accounts.add(r.user_id); else d.guests.add(r.visitor_id || '?');
      gqPlayers.add(r.user_id || r.visitor_id || '?');
      if (typeof r.score === 'number') { gqAttempts += r.score; gqAttemptsN++; }
      if (typeof r.duration_ms === 'number') gqSecs.push(r.duration_ms / 1000);
    }
    gqSecs.sort((a, b) => a - b);
    const gqDays = Object.keys(gqDay).sort();
    const globequiz = {
      total: globequizRows.length,
      players: gqPlayers.size,
      avgAttempts: gqAttemptsN ? Math.round(gqAttempts / gqAttemptsN * 10) / 10 : null,
      avgSeconds: gqSecs.length ? Math.round(gqSecs.reduce((a, b) => a + b, 0) / gqSecs.length * 10) / 10 : null,
      medianSeconds: gqSecs.length ? Math.round(gqSecs[Math.floor(gqSecs.length / 2)] * 10) / 10 : null,
      activeStreaks: gqActiveStreaks,
      restorableStreaks: gqRestorableStreaks,
      daily: {
        labels: gqDays,
        accounts: gqDays.map((k) => gqDay[k].accounts.size),
        guests: gqDays.map((k) => gqDay[k].guests.size),
        games: gqDays.map((k) => gqDay[k].games),
      },
      recent: (globequizRows as any[]).slice(-150).reverse().map((r) => ({
        created_at: r.created_at,
        username: r.user_id ? (usernameById[r.user_id] || null) : null,
        guest_name: r.guest_name || null,
        country: r.country_code || null,
        attempts: r.score ?? null,
        seconds: r.duration_ms != null ? Math.round(r.duration_ms / 100) / 10 : null,
        perAttempt: r.duration_ms != null && r.score ? Math.round(r.duration_ms / r.score / 100) / 10 : null,
        streak: r.streak ?? null,
        platform: r.platform || 'web',
      })),
    };

    return new Response(JSON.stringify({
      ok: true,
      generated_at: now.toISOString(),
      globequiz,
      range,
      totals: {
        totalUsers, onlineNow: onlineNow + onlineGuestsCount, playingNow: playingNow + playingGuestsCount,
        totalGames: totalCampaigns + versusTotal + totalGlobequiz, totalVisits, versusTotal,
      },
      onlineUsers: mergedOnlineUsers,
      period: {
        newUsers: registrations, games: finishedRows.length,
        visits: uniqueVisitors, versus: versusRows.length,
      },
      retention: { dau, wau, mau, returnedCohort, cohortSize: registrations, returnRate },
      funnel: { visitors: uniqueVisitors, registrations, activePlayers },
      series: {
        labels, granularity,
        registrations: seriesRegs, games: seriesGames, visitors: seriesVisitors, versus: seriesVersus,
        activeUsers: seriesActiveUsers,
      },
      hourly,
      events,
      visits,
      registrationsList,
      gamesByMode: byMode,
      versusByMode,
      versusByKind: { group: versusRows.filter((r: any) => r.session_type === 'group').length, oneVsOne: versusRows.filter((r: any) => r.session_type !== 'group').length },
      versusFunnel,
      versusMatches,
      social,
      extra: extraOut,
      economy,
      dailyBonus,
      integrityFlags,
      verifiedAccounts,
      guests,
      topCountries,
      topSources,
      platforms,
      platformAccounts,
      cohortRetention,
      playBuckets,
      atRisk,
      insights,
      leaderboards: {
        total:     (lbTotal.data     || []).map((p: any) => ({ username: p.username, score: p.hs_total     || 0, country: p.country_code || null })),
        flags:     (lbFlags.data     || []).map((p: any) => ({ username: p.username, score: p.hs_flags     || 0, country: p.country_code || null })),
        shapes:    (lbShapes.data    || []).map((p: any) => ({ username: p.username, score: p.hs_shapes    || 0, country: p.country_code || null })),
        cities:    (lbCities.data    || []).map((p: any) => ({ username: p.username, score: p.hs_cities    || 0, country: p.country_code || null })),
        monuments: (lbMonuments.data || []).map((p: any) => ({ username: p.username, score: p.hs_monuments || 0, country: p.country_code || null })),
        versus:    (lbVersus.data    || []).map((p: any) => ({ username: p.username, wins: p.vs_wins || 0, losses: p.vs_losses || 0, country: p.country_code || null })),
      },
      accounts,
      founder: {
        eligible: (founderEligibleRes.data || []).map((p: any) => ({ username: p.username, created_at: p.created_at })),
        claimed: (founderClaimedRes.data || []).map((p: any) => ({ username: p.username, claimed_at: p.founder_claimed_at })),
        claimedCount: (founderClaimedRes.data || []).length,
        cap: 100,
      },
    }), { headers: CORS });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: CORS });
  }
});
