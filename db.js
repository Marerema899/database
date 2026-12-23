// Motore di «Database» per il telefono: stesse funzioni del server online, ma dalla pagina stessa.
// Parla con Supabase con l'accesso dell'utente (RLS: ognuno vede solo le sue righe). Nessun segreto qui dentro:
// la chiave è quella «pubblica», fatta per stare nelle pagine web.
(function (g) {
  "use strict";
  const URL_ = "https://pgmuambtsfaeixosnrrq.supabase.co";
  const CHIAVE = "sb_publishable_dBMg0oEZe0jqgZ_myqotCQ_wHT60Evs";
  const F = (...a) => (g.__fetch || g.fetch.bind(g))(...a);
  const mem = new Map();
  const LS = {
    get(k) { try { const x = g.localStorage.getItem(k); if (x != null) return JSON.parse(x); } catch (_) {} return mem.has(k) ? mem.get(k) : null; },
    set(k, v) {
      mem.set(k, v); const t = JSON.stringify(v);
      try { g.localStorage.setItem(k, t); }
      catch (_) { // memoria piena: via le copie di lettura, l'accesso conta di più
        try { Object.keys(g.localStorage).filter(x => x.startsWith("db:") && x !== k).forEach(x => g.localStorage.removeItem(x)); g.localStorage.setItem(k, t); } catch (_) {}
      }
    },
    del(k) { mem.delete(k); try { g.localStorage.removeItem(k); } catch (_) {} },
  };
  const err = (msg, code = "tool_error") => { const e = new Error(msg); e.code = code; return e; };

  /** Una richiesta con un tempo massimo: con poca rete non si resta appesi. */
  async function rete(url, o) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 15000);
    try {
      const r = await F(url, { ...o, signal: c.signal });
      const testo = await r.text();
      if (r.status >= 500 || r.status === 429) throw err("Il server non risponde.", "server_unavailable");
      let j = null; try { j = testo ? JSON.parse(testo) : null; } catch (_) {}
      return { status: r.status, ok: r.ok, j };
    } catch (e) { throw c.signal.aborted ? err("Il server non risponde.", "server_unavailable") : e; }
    finally { clearTimeout(t); }
  }

  // ---- accesso -------------------------------------------------------------------------------
  async function prendiSessione(corpo, tipo) {
    const r = await rete(`${URL_}/auth/v1/token?grant_type=${tipo}`, { method: "POST", headers: { apikey: CHIAVE, "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
    if (!r.ok) throw err(tipo === "password" ? "Email o password non corrette." : "Accesso scaduto.", "needs_reauth");
    const j = r.j;
    LS.set("db:sess", { token: j.access_token, refresh: j.refresh_token, scade: Date.now() + (j.expires_in || 3600) * 1000 });
  }
  const sessione = () => LS.get("db:sess");
  // Un rinnovo per volta, anche se le richieste partono insieme.
  let rinnovo = null;
  const rinnova = () => rinnovo ||= prendiSessione({ refresh_token: sessione()?.refresh }, "refresh_token").finally(() => { rinnovo = null; });
  async function token() {
    let s = sessione(); if (!s) throw err("Serve l'accesso.", "needs_reauth");
    if (Date.now() > s.scade - 60000) { await rinnova(); s = sessione(); }
    return s.token;
  }
  const utente = () => { const s = sessione(); if (!s) throw err("Serve l'accesso.", "needs_reauth"); return JSON.parse(atob(s.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub; };

  // ---- richieste alle tabelle (stesso stile di supabase-js) ------------------------------------
  const enc = v => encodeURIComponent(v === null ? "null" : String(v));
  async function esegui(q, riprova = true) {
    const parti = [];
    if (q.metodo === "GET" || q.ritorno) parti.push("select=" + encodeURIComponent(q.sel));
    parti.push(...q.filtri);
    if (q.ord.length) parti.push("order=" + q.ord.join(","));
    if (q.lim != null) parti.push("limit=" + q.lim);
    if (q.off != null) parti.push("offset=" + q.off);
    if (q.conflitto) parti.push("on_conflict=" + encodeURIComponent(q.conflitto));
    const prefer = [...q.prefer, q.metodo === "GET" ? null : q.ritorno ? "return=representation" : "return=minimal"].filter(Boolean).join(",");
    if (q.metodo !== "GET") copiaVive = null;
    const r = await rete(`${URL_}/rest/v1/${q.nome}?${parti.join("&")}`, {
      method: q.metodo,
      headers: { apikey: CHIAVE, Authorization: "Bearer " + await token(), "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) },
      body: q.corpo != null ? JSON.stringify(q.corpo) : undefined,
    });
    if (q.metodo !== "GET") copiaVive = null;
    if (r.status === 401) { if (!riprova) throw err("Accesso scaduto.", "needs_reauth"); await rinnova(); return esegui(q, false); }
    const j = r.j;
    if (!r.ok) return { data: null, error: { message: (j && j.message) || "errore " + r.status } };
    return { data: j, error: null };
  }
  function tabella(nome) {
    const q = { nome, filtri: [], sel: "*", ord: [], lim: null, off: null, metodo: "GET", corpo: null, ritorno: false, prefer: [], conflitto: null };
    const b = {
      select(c = "*") { q.sel = c; if (q.metodo !== "GET") q.ritorno = true; return b; },
      eq(c, v) { q.filtri.push(`${c}=eq.${enc(v)}`); return b; },
      neq(c, v) { q.filtri.push(`${c}=neq.${enc(v)}`); return b; },
      is(c, v) { q.filtri.push(`${c}=is.${enc(v)}`); return b; },
      not(c, op, v) { q.filtri.push(`${c}=not.${op}.${enc(v)}`); return b; },
      order(c, { ascending = true } = {}) { q.ord.push(`${c}.${ascending ? "asc" : "desc"}`); return b; },
      limit(n) { q.lim = n; return b; },
      range(a, z) { q.off = a; q.lim = z - a + 1; return b; },
      insert(r) { q.metodo = "POST"; q.corpo = r; return b; },
      update(r) { q.metodo = "PATCH"; q.corpo = r; return b; },
      upsert(r, { onConflict } = {}) { q.metodo = "POST"; q.corpo = r; q.prefer.push("resolution=merge-duplicates"); q.conflitto = onConflict || null; return b; },
      then(ok, ko) { return esegui(q).then(ok, ko); },
    };
    return b;
  }
  async function esito(richiesta) {
    const { data, error } = await richiesta;
    if (error) throw err("Database: " + error.message);
    return data;
  }

  // ---- date (sempre quelle di Roma) ---------------------------------------------------------------
  function roma(quando = new Date()) {
    const t = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(quando);
    return { giorno: t.slice(0, 10), ora: t.slice(11, 16) };
  }
  const giornoValido = s => /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
  function leggiGiorno(t) { if (!giornoValido(t)) throw err(`Data non valida: «${t}». Usa AAAA-MM-GG.`); return t; }
  function leggiDataOra(testo) {
    const m = testo.trim().match(/^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/);
    if (!m || !giornoValido(m[1]) || (m[2] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(m[2]))) throw err(`Data e ora non valide: «${testo}».`);
    if (m[3]) return roma(new Date(testo.trim().replace(" ", "T")));
    return { giorno: m[1], ora: m[2] ?? null };
  }
  const piu = (giorno, n) => new Date(Date.parse(giorno) + n * 86400000).toISOString().slice(0, 10);
  const settimana = giorno => (new Date(giorno).getUTCDay() + 6) % 7;

  // ---- dati ---------------------------------------------------------------------------------------
  let UT = "";
  // Una schermata chiede le stesse voci più volte: valgono 3 secondi, e ogni modifica le azzera.
  let copiaVive = null;
  function vive() {
    if (copiaVive && copiaVive.ut === UT && Date.now() - copiaVive.t < 3000) return copiaVive.p;
    const c = copiaVive = { t: Date.now(), ut: UT, p: scarica() };
    c.p.catch(() => { if (copiaVive === c) copiaVive = null; });
    return c.p;
  }
  async function scarica() {
    const tutte = [];
    for (let da = 0; ; da += 1000) {
      const p = await esito(tabella("tasks").select("*").eq("user_id", UT).is("deleted_at", null).order("id").range(da, da + 999));
      tutte.push(...p); if (p.length < 1000) return tutte;
    }
  }
  async function una(id) {
    const r = await esito(tabella("tasks").select("*").eq("user_id", UT).eq("id", id).is("deleted_at", null));
    if (!r.length) throw err("Non trovo nessuna voce con questo id.");
    return r[0];
  }
  async function gruppo(nome) {
    const gs = await esito(tabella("groups").select("id,name").eq("user_id", UT).is("deleted_at", null).order("position"));
    const t = gs.find(x => x.name.toLowerCase() === nome.toLowerCase()) ?? gs[0];
    if (!t) throw err("Non ci sono gruppi: apri prima l'app sul PC.");
    return t.id;
  }
  async function nuova(campi, nomeGruppo) {
    const group_id = campi.group_id || await gruppo(nomeGruppo);
    const prima = await esito(tabella("tasks").select("position").eq("group_id", group_id).order("position").limit(1));
    const adesso = new Date().toISOString();
    const riga = { id: crypto.randomUUID(), user_id: UT, priority: 2, notes: "", position: (prima[0]?.position ?? 1) - 1, created_at: adesso, updated_at: adesso, ...campi, group_id };
    await esito(tabella("tasks").insert(riga));
    return riga;
  }
  function quando(r, da, a) {
    if (!r.planned) return [];
    if (!r.repeat) return r.planned >= da && r.planned <= a ? [r.planned] : [];
    const saltati = new Set((r.skipped ?? "").split(" "));
    const out = [];
    for (let d = r.planned > da ? r.planned : da; d <= a; d = piu(d, 1)) if (r.repeat.includes(String(settimana(d))) && !saltati.has(d)) out.push(d);
    return out;
  }
  function voce(r, tutte, giorno = r.planned) {
    const progetto = r.type === "tempo" ? tutte.find(p => p.id === r.parent_id) : null;
    return { id: r.id, titolo: progetto?.title ?? r.title, giorno, ora: r.at_time, durata_minuti: r.minutes, scadenza: r.due ?? undefined, note: r.notes || undefined, si_ripete: r.type === "promemoria" && r.repeat ? true : undefined };
  }
  const perOra = (x, y) => `${x.giorno} ${x.ora ?? "99"}`.localeCompare(`${y.giorno} ${y.ora ?? "99"}`);
  async function unGiorno(data) {
    const adesso = roma(); const giorno = data ? leggiGiorno(data) : adesso.giorno;
    const tutte = await vive();
    const fatte = await esito(tabella("completions").select("task_id").eq("user_id", UT).eq("day", giorno).is("deleted_at", null));
    const fatta = new Set(fatte.map(c => c.task_id));
    const aperte = tutte.filter(r => !r.completed_at);
    const appuntamenti = tutte.filter(r => r.type === "promemoria" && quando(r, giorno, giorno).length).map(r => voce(r, tutte, giorno));
    const da_fare = aperte.filter(r => ["attivita", "tempo", "progetto"].includes(r.type) && (r.type === "progetto" ? r.due === giorno : (r.planned ?? r.due) === giorno || r.due === giorno)).map(r => voce(r, tutte, giorno));
    const routine = tutte.filter(r => r.type === "quotidiana" && (!r.repeat || r.repeat.includes(String(settimana(giorno))))).map(r => ({ ...voce(r, tutte, giorno), fatta: fatta.has(r.id) }));
    const indietro = giorno !== adesso.giorno ? [] : aperte.filter(r => r.type === "attivita" && ((r.planned && r.planned < giorno) || (r.due && r.due < giorno))).map(r => voce(r, tutte));
    return { giorno, adesso: adesso.ora, appuntamenti: appuntamenti.sort(perOra), da_fare: da_fare.sort(perOra), routine: routine.sort(perOra), rimaste_indietro: indietro };
  }
  async function senzaData() {
    const gs = await esito(tabella("groups").select("id,name").eq("user_id", UT).is("deleted_at", null).order("position"));
    const aperte = (await vive()).filter(r => r.type === "attivita" && !r.completed_at && !r.planned && !r.due).sort((x, y) => y.created_at.localeCompare(x.created_at));
    return gs.map(gr => ({ gruppo: gr.name, voci: aperte.filter(r => r.group_id === gr.id).map(r => ({ id: r.id, titolo: r.title })) })).filter(x => x.voci.length);
  }

  const GIORNI_SETT = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
  const PRIORITA = { alta: 1, normale: 2, bassa: 3 };
  const TIPI = { attivita: "attivita", impegno: "promemoria", quotidiana: "quotidiana", progetto: "progetto", tempo: "tempo", passo: "attivita" };
  const tipoPubblico = t => t === "promemoria" ? "impegno" : t;
  async function gruppiMappa() {
    const gs = await esito(tabella("groups").select("id,name").eq("user_id", UT).is("deleted_at", null).order("position"));
    return new Map(gs.map(x => [x.id, x.name]));
  }
  async function gruppoEsatto(nome) {
    const m = await gruppiMappa();
    for (const [id, n] of m) if (n.toLowerCase() === nome.trim().toLowerCase()) return id;
    throw err(`Il gruppo «${nome}» non esiste. Ci sono: ${[...m.values()].join(", ")}.`);
  }
  async function daCampi(d) {
    const c = {};
    if (d.titolo !== undefined) c.title = d.titolo.trim();
    if (d.gruppo !== undefined) c.group_id = await gruppoEsatto(d.gruppo);
    if (d.giorno !== undefined) c.planned = d.giorno === null ? null : leggiGiorno(d.giorno);
    if (d.ora !== undefined) { if (d.ora !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.ora)) throw err(`Ora non valida: «${d.ora}». Usa OO:MM.`); c.at_time = d.ora; }
    if (d.durata_minuti !== undefined) c.minutes = d.durata_minuti;
    if (d.scadenza !== undefined) c.due = d.scadenza === null ? null : leggiGiorno(d.scadenza);
    if (d.priorita !== undefined) c.priority = PRIORITA[d.priorita];
    if (d.note !== undefined) c.notes = d.note;
    if (d.ripete !== undefined) { c.repeat = d.ripete.length ? GIORNI_SETT.map((gg, i) => d.ripete.includes(gg) ? String(i) : "").join("") : null; c.skipped = null; }
    if (d.blocco !== undefined) c.block = d.blocco === "nessuno" ? null : d.blocco;
    return c;
  }
  function controlla(r) {
    if (r.type === "progetto" && (r.planned || r.at_time)) throw err("Un progetto non sta in un giorno: usa il tipo «tempo» per dedicargli un orario.");
    if (r.at_time && r.type !== "quotidiana" && !(r.planned || r.due)) throw err("C'è l'ora ma manca il giorno.");
    if (r.type === "promemoria" && !r.planned) throw err("Per un impegno serve il giorno.");
    if (r.type === "promemoria" && r.block) throw err("Un impegno non blocca niente: togli il blocco.");
    if (r.block && !r.at_time) throw err("Per bloccare Claude o il PC serve un'ora di inizio.");
    if (r.type === "tempo" && !(r.planned && r.at_time && r.minutes)) throw err("Per dedicare tempo a un progetto servono giorno, ora e durata.");
    if (r.repeat && r.type !== "promemoria") throw err("Si ripete solo un impegno.");
  }
  const minutoDi = o => Number(o.slice(0, 2)) * 60 + Number(o.slice(3));
  function sovrapposte(r, tutte) {
    if (!r.planned || !r.at_time) return [];
    const durata = r.minutes ?? 30;
    return tutte.filter(x => x.id !== r.id && x.at_time && !x.completed_at && quando(x, r.planned, r.planned).length && minutoDi(x.at_time) < minutoDi(r.at_time) + durata && minutoDi(r.at_time) < minutoDi(x.at_time) + (x.minutes ?? 30)).map(x => voce(x, tutte, r.planned));
  }
  // Una routine vale come fatta solo nel giorno in cui la completi (come sul PC).
  const fatta = r => !!r.completed_at && (r.type !== "quotidiana" || roma(new Date(r.completed_at)).giorno === roma().giorno);
  function completa(r, gs) {
    return { id: r.id, titolo: r.title, tipo: tipoPubblico(r.type), gruppo: gs.get(r.group_id), giorno: r.planned, ora: r.at_time, durata_minuti: r.minutes, scadenza: r.due,
      priorita: r.priority === 1 ? "alta" : r.priority === 3 ? "bassa" : "normale", note: r.notes ?? "", ripete: r.repeat ? [...r.repeat].map(n => GIORNI_SETT[Number(n)]) : [],
      saltati: (r.skipped ?? "").split(" ").filter(Boolean), blocco: r.block ?? "nessuno", completata: fatta(r), progetto_id: r.parent_id };
  }

  // ---- gli «strumenti» che usa la pagina -----------------------------------------------------------------------
  async function lavoroInCorso() {
    const aperte = await esito(tabella("sessions").select("task_id,started_at").eq("user_id", UT).is("ended_at", null).order("started_at", { ascending: false }).limit(1));
    if (!aperte.length) return null;
    const t = await esito(tabella("tasks").select("id,title").eq("user_id", UT).eq("id", aperte[0].task_id).is("deleted_at", null));
    return t.length ? { id: t[0].id, titolo: t[0].title, da: aperte[0].started_at } : null;
  }
  async function riepilogo() {
    const gi = await unGiorno();
    const minuti = o => Number(o.slice(0, 2)) * 60 + Number(o.slice(3)), ora = minuti(gi.adesso);
    const breve = (v, tipo) => ({ id: v.id, titolo: v.titolo, ora: v.ora ?? null, tipo, fatta: v.fatta ?? false });
    const oggi = [...gi.appuntamenti.map(v => ({ v, tipo: "appuntamento" })), ...gi.da_fare.map(v => ({ v, tipo: "da_fare" })), ...gi.routine.map(v => ({ v, tipo: "routine" }))].sort((x, y) => perOra(x.v, y.v));
    const inCorso = oggi.find(({ v, tipo }) => tipo !== "routine" && v.ora && minuti(v.ora) <= ora && ora < minuti(v.ora) + (v.durata_minuti ?? 30));
    const prossimo = oggi.find(({ v }) => v.ora && !v.fatta && minuti(v.ora) > ora);
    const lavoro = await lavoroInCorso();
    return { versione: 1, giorno: gi.giorno, adesso: gi.adesso,
      in_corso: lavoro ? { id: lavoro.id, titolo: lavoro.titolo, ora: null, tipo: "lavoro", fatta: false } : inCorso ? breve(inCorso.v, inCorso.tipo) : null,
      prossimo: prossimo ? breve(prossimo.v, prossimo.tipo) : null, oggi: oggi.map(({ v, tipo }) => breve(v, tipo)),
      in_ritardo: gi.rimaste_indietro.length, da_fare_senza_data: (await senzaData()).reduce((n, x) => n + x.voci.length, 0) };
  }
  const S = {
    riepilogo_widget: () => riepilogo(),
    leggi_impegni_oggi: ({ data } = {}) => unGiorno(data),
    async leggi_appuntamenti({ da, a }) {
      leggiGiorno(da); leggiGiorno(a);
      if (a < da || a > piu(da, 370)) throw err("L'intervallo deve essere in ordine e di un anno al massimo.");
      const tutte = await vive();
      return tutte.filter(r => r.type === "promemoria").flatMap(r => quando(r, da, a).map(d => voce(r, tutte, d))).sort(perOra);
    },
    leggi_da_fare: () => senzaData(),
    async leggi_voce({ id }) {
      const r = await una(id);
      const [gs, figli, punti] = await Promise.all([
        gruppiMappa(),
        esito(tabella("tasks").select("*").eq("user_id", UT).eq("parent_id", id).is("deleted_at", null).order("position")),
        esito(tabella("progress").select("at,text").eq("user_id", UT).eq("task_id", id).order("at", { ascending: false }).limit(5)),
      ]);
      return { ...completa(r, gs),
        passi: figli.filter(x => x.type !== "tempo").map(x => ({ id: x.id, titolo: x.title, fatto: !!x.completed_at })),
        tempo_dedicato: figli.filter(x => x.type === "tempo" && !x.completed_at).map(x => ({ id: x.id, giorno: x.planned, ora: x.at_time, durata_minuti: x.minutes })),
        ultime_annotazioni: punti.map(p => ({ quando: p.at, testo: p.text })) };
    },
    async leggi_progetti() {
      const tutte = await vive(), gs = await gruppiMappa();
      return tutte.filter(r => r.type === "progetto" && !r.completed_at).sort((x, y) => y.created_at.localeCompare(x.created_at)).map(p => {
        const passi = tutte.filter(x => x.parent_id === p.id && x.type !== "tempo"), tempo = tutte.filter(x => x.parent_id === p.id && x.type === "tempo");
        return { id: p.id, titolo: p.title, gruppo: gs.get(p.group_id), scadenza: p.due ?? undefined, passi: passi.length, passi_fatti: passi.filter(x => x.completed_at).length, ore_dedicate: Math.round(tempo.reduce((m, x) => m + (x.minutes ?? 0), 0) / 6) / 10 };
      });
    },
    async leggi_gruppi() {
      const tutte = await vive(), gs = await gruppiMappa();
      return [...gs].map(([id, nome]) => ({ id, nome, aperte: tutte.filter(r => r.group_id === id && !r.completed_at && r.type !== "tempo").length }));
    },
    async cerca({ testo }) {
      const parole = testo.toLowerCase().split(/\s+/), gs = await gruppiMappa();
      return (await vive()).filter(r => r.type !== "tempo" && parole.every(p => `${r.title} ${r.notes ?? ""}`.toLowerCase().includes(p))).slice(0, 30)
        .map(r => ({ id: r.id, titolo: r.title, tipo: tipoPubblico(r.type), gruppo: gs.get(r.group_id), giorno: r.planned, ora: r.at_time, completata: fatta(r) }));
    },
    async segna_completato({ id }) {
      const r = await una(id);
      if (r.type === "promemoria") throw err("È un appuntamento: non si spunta. Se serve, eliminalo.");
      const adesso = new Date().toISOString();
      await esito(tabella("sessions").update({ ended_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("task_id", r.type === "tempo" ? r.parent_id ?? id : id).is("ended_at", null));
      await esito(tabella("tasks").update({ deleted_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("parent_id", id).eq("type", "tempo").is("completed_at", null).is("deleted_at", null));
      await esito(tabella("tasks").update({ completed_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("id", id));
      await esito(tabella("completions").upsert({ task_id: id, day: roma().giorno, user_id: UT, updated_at: adesso, deleted_at: null }, { onConflict: "task_id,day" }));
      return { completato: r.title };
    },
    async rimetti_da_fare({ id }) {
      const r = await una(id); const adesso = new Date().toISOString();
      await esito(tabella("tasks").update({ completed_at: null, updated_at: adesso }).eq("user_id", UT).eq("id", id));
      await esito(tabella("completions").update({ deleted_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("task_id", id).eq("day", roma().giorno));
      return { riaperta: r.title };
    },
    async elimina({ id }) {
      const r = await una(id); const adesso = new Date().toISOString(), ids = t => (t || []).map(x => x.id);
      await esito(tabella("sessions").update({ ended_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("task_id", id).is("ended_at", null));
      const passi = ids(await esito(tabella("tasks").update({ parent_id: null, updated_at: adesso }).eq("user_id", UT).eq("parent_id", id).neq("type", "tempo").select("id")));
      const tempo = ids(await esito(tabella("tasks").update({ deleted_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("parent_id", id).eq("type", "tempo").is("completed_at", null).is("deleted_at", null).select("id")));
      const note = ids(await esito(tabella("notes").update({ task_id: null, updated_at: adesso }).eq("user_id", UT).eq("task_id", id).select("id")));
      await esito(tabella("tasks").update({ deleted_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("id", id));
      return { eliminato: r.title, id, prima: { passi, tempo, note } };
    },
    async ripristina_da_archivio({ id, prima }) {
      const adesso = new Date().toISOString();
      const t = await esito(tabella("tasks").update({ deleted_at: null, updated_at: adesso }).eq("user_id", UT).eq("id", id).not("deleted_at", "is", null).select("title"));
      if (!t.length) throw err("Non c'è niente da ripristinare con questo id (le voci già archiviate si rimettono dal PC).");
      for (const x of prima?.tempo ?? []) await esito(tabella("tasks").update({ deleted_at: null, updated_at: adesso }).eq("user_id", UT).eq("id", x));
      for (const x of prima?.passi ?? []) await esito(tabella("tasks").update({ parent_id: id, updated_at: adesso }).eq("user_id", UT).eq("id", x));
      for (const x of prima?.note ?? []) await esito(tabella("notes").update({ task_id: id, updated_at: adesso }).eq("user_id", UT).eq("id", x));
      return { ripristinato: t[0].title };
    },
    async crea_voce(d) {
      const tipo = d.tipo ?? "attivita";
      const campi = await daCampi(d);
      const padre = d.progetto ? await una(d.progetto) : null;
      if (padre && padre.type !== "progetto") throw err("«progetto» deve essere l'id di un progetto.");
      if ((tipo === "tempo" || tipo === "passo") && !padre) throw err("Serve «progetto»: l'id del progetto.");
      if (tipo === "impegno" && d.ripete?.length && !campi.planned) campi.planned = roma().giorno;
      const riga = { ...campi, type: TIPI[tipo], parent_id: padre?.id ?? null };
      if (tipo === "tempo") { riga.title = padre.title; riga.group_id = padre.group_id; }
      if (!riga.group_id && padre) riga.group_id = padre.group_id;
      controlla(riga);
      const tutte = await vive();
      const creata = await nuova(riga, tipo === "impegno" ? "impegni" : "Da fare");
      for (const p of [...(d.passi ?? [])].reverse()) await nuova({ title: p.trim(), type: "attivita", parent_id: creata.id, group_id: creata.group_id }, "Da fare");
      const sopra = sovrapposte(creata, tutte);
      return { creata: { id: creata.id, titolo: creata.title, tipo, giorno: creata.planned, ora: creata.at_time }, si_sovrappone_a: sopra.length ? sopra : undefined };
    },
    async modifica_voce({ id, ...d }) {
      const r = await una(id), c = await daCampi(d);
      if (!Object.keys(c).length) throw err("Non hai indicato niente da cambiare.");
      const finale = { ...r, ...c }; controlla(finale);
      await esito(tabella("tasks").update({ ...c, updated_at: new Date().toISOString() }).eq("user_id", UT).eq("id", id));
      const sopra = sovrapposte(finale, await vive());
      return { modificata: finale.title, id, si_sovrappone_a: sopra.length ? sopra : undefined };
    },
    async salta_giorno({ id, giorno, salta }) {
      const r = await una(id);
      if (!r.repeat) throw err("Questa voce non si ripete.");
      const gg = leggiGiorno(giorno), set = new Set((r.skipped ?? "").split(" ").filter(Boolean));
      if (salta === false) set.delete(gg); else set.add(gg);
      await esito(tabella("tasks").update({ skipped: [...set].sort().join(" ") || null, updated_at: new Date().toISOString() }).eq("user_id", UT).eq("id", id));
      return { id, giorno: gg, saltato: salta !== false };
    },
    async lavoro({ id, azione }) {
      const adesso = new Date().toISOString(); let titolo = "", bersaglio = "";
      if (azione === "avvia") { if (!id) throw err("Serve l'id di ciò che inizi."); const r = await una(id); bersaglio = r.type === "tempo" ? r.parent_id ?? id : id; titolo = r.title; }
      await esito(tabella("sessions").update({ ended_at: adesso, updated_at: adesso }).eq("user_id", UT).is("ended_at", null));
      if (azione === "avvia") { await esito(tabella("sessions").insert({ id: crypto.randomUUID(), user_id: UT, task_id: bersaglio, started_at: adesso, updated_at: adesso })); return { in_corso: titolo }; }
      return { in_pausa: true };
    },
    async annota_punto({ id, testo }) {
      await una(id); const adesso = new Date().toISOString();
      await esito(tabella("progress").insert({ id: crypto.randomUUID(), user_id: UT, task_id: id, at: adesso, text: testo.trim(), updated_at: adesso }));
      return { annotato: true };
    },
    async crea_gruppo({ nome }) {
      const es = await esito(tabella("groups").select("position,name").eq("user_id", UT).is("deleted_at", null));
      if (es.some(x => x.name.toLowerCase() === nome.trim().toLowerCase())) throw err("Esiste già un gruppo con questo nome.");
      const id = crypto.randomUUID();
      await esito(tabella("groups").insert({ id, user_id: UT, name: nome.trim(), position: Math.max(0, ...es.map(x => x.position)) + 1, updated_at: new Date().toISOString() }));
      return { creato: nome.trim(), id };
    },
    async rinomina_gruppo({ id, nome }) {
      const t = await esito(tabella("groups").update({ name: nome.trim(), updated_at: new Date().toISOString() }).eq("user_id", UT).eq("id", id).is("deleted_at", null).select("id"));
      if (!t.length) throw err("Non trovo questo gruppo.");
      return { rinominato: nome.trim() };
    },
    async leggi_note({ cerca } = {}) {
      const parole = (cerca ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const note = await esito(tabella("notes").select("id,text,updated_at,task_id").eq("user_id", UT).is("deleted_at", null).order("updated_at", { ascending: false }));
      return note.filter(n => parole.every(p => n.text.toLowerCase().includes(p))).map(n => ({ id: n.id, testo: n.text, aggiornata: n.updated_at, collegata_a: n.task_id ?? undefined }));
    },
    async salva_nota({ testo, id, collega_a }) {
      const adesso = new Date().toISOString();
      if (collega_a) await una(collega_a);
      if (id) {
        const t = await esito(tabella("notes").update({ text: testo, updated_at: adesso, ...(collega_a ? { task_id: collega_a } : {}) }).eq("user_id", UT).eq("id", id).is("deleted_at", null).select("id"));
        if (!t.length) throw err("Non trovo questa nota.");
        return { nota: id };
      }
      const nid = crypto.randomUUID();
      await esito(tabella("notes").insert({ id: nid, user_id: UT, text: testo, created_at: adesso, updated_at: adesso, task_id: collega_a ?? null }));
      return { nota: nid };
    },
    async elimina_nota({ id }) {
      const adesso = new Date().toISOString();
      const t = await esito(tabella("notes").update({ deleted_at: adesso, updated_at: adesso }).eq("user_id", UT).eq("id", id).is("deleted_at", null).select("id"));
      if (!t.length) throw err("Non trovo questa nota.");
      return { eliminata: id };
    },
    async ripristina_nota({ id }) {
      await esito(tabella("notes").update({ deleted_at: null, updated_at: new Date().toISOString() }).eq("user_id", UT).eq("id", id));
      return { ripristinata: id };
    },
    async leggi_report({ id } = {}) {
      const q = tabella("reports").select(id ? "id,title,text,created_at" : "id,title,created_at").eq("user_id", UT).is("deleted_at", null);
      const righe = await esito(id ? q.eq("id", id) : q.order("created_at", { ascending: false }));
      return righe.map(r => ({ id: r.id, titolo: r.title, creato: r.created_at, testo: r.text }));
    },
  };

  async function chiama(nome, input = {}) {
    if (!S[nome]) throw err("Funzione sconosciuta: " + nome);
    UT = utente();
    return S[nome](input);
  }

  g.DB = { chiama, entra: (email, password) => prendiSessione({ email, password }, "password"), esci: () => LS.del("db:sess"), connesso: () => !!sessione(), roma, piu, S };
})(typeof window !== "undefined" ? window : globalThis);
