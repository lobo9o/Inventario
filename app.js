// Inventario magazzino.
// Telefoni: scansionano il codice (barcode o scritta) e inviano codice + quantità.
// PC: vede le righe arrivare in tempo reale, corregge codice e ubicazione, stampa le etichette 100x60 (una per pezzo).
(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const txtCodice = $("txtCodice"), txtQta = $("txtQta"), lblLetto = $("lblLetto"), lblStato = $("lblStato"), conn = $("conn");

  // ---------- Impostazioni (salvate su ogni dispositivo) ----------

  const sembraPc = window.matchMedia("(pointer: fine)").matches && window.innerWidth >= 900;
  const PREDEFINITE = {
    postazione: sembraPc ? "pc" : "telefono", operatore: "", colore: true, cifreTesto: 6,
    qtaBarcode: true, riapri: true, soloMie: true, daStampare: false, dpi: 203, rotazione: 0
  };
  let imp = Object.assign({}, PREDEFINITE, leggiLocale("impostazioni", {}));
  if (/[#&?]pc\b/.test(location.href)) imp.postazione = "pc";

  function leggiLocale(chiave, def) {
    try { const v = localStorage.getItem("inv_" + chiave); return v ? JSON.parse(v) : def; } catch (e) { return def; }
  }
  function scriviLocale(chiave, v) {
    try { localStorage.setItem("inv_" + chiave, JSON.stringify(v)); } catch (e) { }
  }
  function salvaImpostazioni() { scriviLocale("impostazioni", imp); }

  const legami = { chkColore: "colore", chkQtaBarcode: "qtaBarcode", chkRiapri: "riapri", chkSoloMie: "soloMie", chkDaStampare: "daStampare" };
  for (const [id, k] of Object.entries(legami)) {
    $(id).checked = imp[k];
    $(id).addEventListener("change", () => { imp[k] = $(id).checked; salvaImpostazioni(); disegna(); });
  }
  $("btnImpostazioni").onclick = () => {
    $("selPostazione").value = imp.postazione;
    $("txtOperatore").value = imp.operatore;
    $("numCifreTesto").value = imp.cifreTesto;
    $("selDpi").value = String(imp.dpi);
    $("selRotazione").value = String(imp.rotazione);
    $("dlgImpostazioni").showModal();
  };
  $("dlgImpostazioni").addEventListener("close", () => {
    imp.postazione = $("selPostazione").value;
    imp.operatore = $("txtOperatore").value.trim();
    imp.cifreTesto = Math.max(1, Math.min(20, parseInt($("numCifreTesto").value, 10) || 6));
    imp.dpi = parseInt($("selDpi").value, 10) || 203;
    imp.rotazione = parseInt($("selRotazione").value, 10) || 0;
    salvaImpostazioni();
    applicaPostazione();
  });

  function applicaPostazione() {
    const pc = imp.postazione === "pc";
    $("vistaPc").hidden = !pc;
    $("vistaTelefono").hidden = pc;
    $("lblModo").textContent = pc ? "· PC" : (imp.operatore ? "· " + imp.operatore : "");
    disegna();
  }

  // ---------- Regole sul codice ----------
  // Il gestionale usa il punto: UC1202.BI (anche dentro il barcode stampato sull'etichetta).

  // Barcode delle nostre etichette: "UC1202BI" -> "UC1202.BI" (punto prima del colore, ultime 2 lettere).
  function normalizzaBarcode(s) {
    s = (s || "").trim().toUpperCase().replace(/[_\s]+/g, ".");
    if (imp.colore && s.indexOf(".") < 0 && s.length > 2 && /\p{L}\p{L}$/u.test(s))
      s = s.slice(0, -2) + "." + s.slice(-2);
    return s;
  }

  // Codice cliente letto dalla scritta: primi N caratteri, punto, poi la sigla finale (che si corregge a mano sul PC).
  function normalizzaTesto(s) {
    s = (s || "").toUpperCase().replace(/[\s_.\-\/]+/g, "");
    const n = imp.cifreTesto;
    return s.length > n ? s.slice(0, n) + "." + s.slice(n) : s;
  }

  function mostraLetto(codice, origine) {
    let vis = "", sospetto = false;
    for (const c of codice) {
      const n = c.charCodeAt(0);
      if (c === " ") { vis += "␣"; sospetto = true; }
      else if (n < 32 || n > 126) { vis += "[" + n + "]"; sospetto = true; }
      else vis += c;
    }
    lblLetto.textContent = (origine === "testo" ? "Letto dalla scritta: " : "Letto dal barcode: ") + vis +
      (sospetto ? "  ATTENZIONE: spazi o caratteri speciali!" : "");
    lblLetto.className = "letto " + (sospetto ? "sospetto" : "ok");
  }

  function provaQuantita(t) {
    t = String(t == null ? "" : t).trim().replace(",", ".");
    if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
    return parseFloat(t);
  }
  const formatQta = q => Number(q).toLocaleString("it-IT", { maximumFractionDigits: 3 });
  const ora = iso => new Date(iso).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });

  function errore(msg) {
    for (const l of [lblStato, $("lblStatoPc")]) { l.textContent = msg; l.className = "stato errore"; }
    if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
    suona(220, 0.25);
  }
  function stato(msg) {
    for (const l of [lblStato, $("lblStatoPc")]) { l.textContent = msg; l.className = "stato ok"; }
  }

  let audio;
  function suona(freq, durata) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = freq; g.gain.value = 0.15;
      o.connect(g); g.connect(audio.destination);
      o.start(); o.stop(audio.currentTime + durata);
    } catch (e) { }
  }

  // ---------- Telefono: codice + quantità + invia ----------

  let origineCodice = "manuale";
  txtCodice.addEventListener("input", () => { origineCodice = "manuale"; lblLetto.textContent = ""; });
  txtCodice.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); txtCodice.blur(); } });

  // Tastierino a schermo: niente tastiera del telefono che copre metà schermo.
  $("tastierino").addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    let v = txtQta.value;
    if (b.dataset.k === "canc") v = v.slice(0, -1);
    else if (b.textContent === ",") { if (v && v.indexOf(",") < 0) v += ","; }
    else if (v.length < 7) v = (v === "0" ? "" : v) + b.textContent;
    txtQta.value = v;
  });
  $("btnScansiona").onclick = () => apriScanner();
  $("btnInvia").onclick = invia;

  function invia() {
    let articolo = txtCodice.value.trim().toUpperCase();
    if (origineCodice === "manuale") articolo = normalizzaBarcode(articolo);
    const q = provaQuantita(txtQta.value);
    if (!articolo) { errore("Scansiona prima il codice."); return; }
    if (!(q > 0)) { errore("Inserisci la quantità."); return; }

    accoda({
      id: crypto.randomUUID(), created_at: new Date().toISOString(),
      articolo, quantita: q, ubicazione: "", deposito: "", operatore: imp.operatore, origine: origineCodice, stampate: 0
    });
    stato("Inviato: " + articolo + " × " + formatQta(q));
    suona(880, 0.08);
    txtCodice.value = ""; txtQta.value = ""; lblLetto.textContent = ""; origineCodice = "manuale";
    if (imp.riapri) apriScanner();
  }

  // ---------- Dati condivisi (Supabase) con coda locale se manca la rete ----------

  const cfg = window.CONFIG || {};
  const configurato = cfg.SUPABASE_URL && !/XXXX/.test(cfg.SUPABASE_URL) && cfg.SUPABASE_ANON_KEY && !/INCOLLA/.test(cfg.SUPABASE_ANON_KEY);
  const db = configurato ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

  const righe = new Map();                       // id -> riga confermata dal server
  let inAttesa = leggiLocale("coda", []);        // righe non ancora inviate
  const nuove = new Set();                       // righe appena arrivate, da evidenziare

  function accoda(riga) {
    inAttesa.push(riga);
    scriviLocale("coda", inAttesa);
    disegna();
    inviaCoda();
  }

  let invioInCorso = false;
  async function inviaCoda() {
    if (!db || invioInCorso || inAttesa.length === 0) return;
    invioInCorso = true;
    try {
      const lotto = inAttesa.slice();
      // id generato sul telefono: se l'invio viene ripetuto non si creano doppioni.
      const { error } = await db.from("righe").upsert(lotto, { onConflict: "id", ignoreDuplicates: true });
      if (error) throw error;
      for (const r of lotto) if (!righe.has(r.id)) righe.set(r.id, r);
      const inviati = new Set(lotto.map(r => r.id));
      inAttesa = inAttesa.filter(r => !inviati.has(r.id));
      scriviLocale("coda", inAttesa);
      segnaConnessione(true);
    } catch (e) {
      segnaConnessione(false, e);
      if (/origine|stampate/.test(e.message || "")) errore("Database da aggiornare: esegui supabase.sql in Supabase (colonne origine/stampate).");
      console.warn("Invio rimandato:", e);
    } finally {
      invioInCorso = false;
      disegna();
    }
  }
  setInterval(inviaCoda, 10000);
  window.addEventListener("online", () => { inviaCoda(); ricarica(); });

  // Due cose distinte: il database risponde (le righe si salvano) e il canale in tempo reale (si vedono subito quelle degli altri).
  let dbOk = null, liveOk = false, ultimoErrore = "";
  function segnaConnessione(ok, err) {
    dbOk = ok;
    if (err) ultimoErrore = "Database: " + (err.message || err);
    aggiornaIndicatore();
  }
  function segnaLive(ok, err) {
    liveOk = ok;
    if (err) ultimoErrore = "Tempo reale: " + (err.message || err);
    aggiornaIndicatore();
  }
  function aggiornaIndicatore() {
    if (!configurato) { conn.textContent = "non configurato"; conn.className = "conn off"; return; }
    if (dbOk === false) { conn.textContent = "offline"; conn.className = "conn off"; return; }
    if (dbOk && liveOk) { conn.textContent = "online"; conn.className = "conn on"; return; }
    conn.textContent = dbOk ? "online (no live)" : "connessione…";
    conn.className = "conn " + (dbOk ? "meta" : "");
  }
  conn.onclick = () => alert(
    "Database: " + (dbOk ? "OK" : dbOk === false ? "NON raggiungibile" : "in verifica") +
    "\nTempo reale: " + (liveOk ? "OK" : "non attivo (la lista si aggiorna ogni 20 secondi)") +
    "\nRighe in attesa su questo dispositivo: " + inAttesa.length +
    (ultimoErrore ? "\n\nUltimo errore:\n" + ultimoErrore : "") +
    "\n\nServer: " + (cfg.SUPABASE_URL || "-"));

  async function ricarica() {
    if (!db) return;
    try {
      const tutte = [];
      // Supabase restituisce al massimo 1000 righe per richiesta: si scarica a pagine.
      for (let da = 0; ; da += 1000) {
        const { data, error } = await db.from("righe").select("*").order("created_at").order("id").range(da, da + 999);
        if (error) throw error;
        tutte.push(...data);
        if (data.length < 1000) break;
      }
      righe.clear();
      for (const r of tutte) righe.set(r.id, r);
      segnaConnessione(true);
    } catch (e) {
      segnaConnessione(false, e);
      errore("Impossibile leggere la lista condivisa: " + (e.message || e));
    }
    disegna();
  }

  function ascolta() {
    db.channel("righe")
      .on("postgres_changes", { event: "*", schema: "public", table: "righe" }, p => {
        if (p.eventType === "DELETE") righe.delete(p.old.id);
        else {
          if (p.eventType === "INSERT" && !righe.has(p.new.id)) { nuove.add(p.new.id); if (imp.postazione === "pc") suona(660, 0.06); }
          righe.set(p.new.id, p.new);
        }
        disegna();
      })
      .subscribe((s, err) => {
        if (s === "SUBSCRIBED") { segnaLive(true); ricarica(); }
        else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") segnaLive(false, err || s);
      });
    // Se il tempo reale non funziona (es. rete aziendale che blocca i websocket) la lista si riallinea comunque.
    setInterval(() => { if (!liveOk && !document.hidden) ricarica(); }, 20000);
  }
  // Il telefono sospende la pagina quando si blocca lo schermo: al ritorno si riallinea.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { ricarica(); inviaCoda(); } });

  function tutteLeRighe() {
    const lista = [...righe.values()];
    for (const r of inAttesa) if (!righe.has(r.id)) lista.push(Object.assign({ _attesa: true }, r));
    lista.sort((a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);
    return lista;
  }
  function trovaRiga(id) {
    return righe.get(id) || inAttesa.find(r => r.id === id);
  }
  const etichetteDovute = r => Math.max(1, Math.ceil(Number(r.quantita) || 0));

  // Modifica di uno o più campi, sul server o (se non ancora inviata) nella coda locale.
  async function aggiornaRiga(id, campi) {
    const r = trovaRiga(id);
    if (!r) return false;
    const prima = Object.assign({}, r);
    Object.assign(r, campi);
    const inCoda = inAttesa.find(x => x.id === id);
    if (inCoda && !righe.has(id)) { Object.assign(inCoda, campi); scriviLocale("coda", inAttesa); disegna(); return true; }
    disegna();
    const { error } = await db.from("righe").update(campi).eq("id", id);
    if (error) { Object.assign(r, prima); disegna(); errore("Salvataggio non riuscito: " + error.message); return false; }
    return true;
  }

  async function eliminaRiga(r) {
    if (r._attesa || !righe.has(r.id)) { inAttesa = inAttesa.filter(x => x.id !== r.id); scriviLocale("coda", inAttesa); disegna(); return; }
    const { error } = await db.from("righe").delete().eq("id", r.id);
    if (error) return errore("Eliminazione non riuscita: " + error.message);
    righe.delete(r.id); selezionate.delete(r.id); disegna(); stato("Riga eliminata.");
  }

  function disegna() {
    if (imp.postazione === "pc") disegnaTabella(); else disegnaElenco();
  }

  // ---------- Telefono: elenco delle ultime righe ----------

  function disegnaElenco() {
    const lista = tutteLeRighe().filter(r => !imp.soloMie || r.operatore === imp.operatore);
    let tot = 0;
    for (const r of lista) tot += Number(r.quantita) || 0;
    $("lblTotaliTel").textContent = "Righe: " + lista.length + " · Pezzi: " + formatQta(tot);
    const frag = document.createDocumentFragment();
    for (let i = lista.length - 1; i >= 0 && lista.length - i <= 200; i--) {
      const r = lista[i], li = document.createElement("li");
      if (r._attesa) li.classList.add("attesa");
      if (r.stampate > 0) li.classList.add("stampata");
      li.innerHTML = '<span class="art"></span><span class="q"></span><span class="sub"></span>';
      li.children[0].textContent = r.articolo;
      li.children[1].textContent = "× " + formatQta(r.quantita);
      li.children[2].textContent = ora(r.created_at) + " · " + (r.operatore || "?") +
        (r.ubicazione ? " · 📍 " + r.ubicazione : "") + (r.stampate > 0 ? " · etichette stampate ✓" : "");
      li.onclick = () => apriModifica(r);
      frag.appendChild(li);
    }
    $("elenco").replaceChildren(frag);
  }

  const dlgRiga = $("dlgRiga"), f = dlgRiga.querySelector("form");
  let inModifica = null;
  function apriModifica(r) {
    inModifica = r;
    f.articolo.value = r.articolo; f.quantita.value = formatQta(r.quantita);
    $("dlgMeta").textContent = "Inserita da " + (r.operatore || "?") + " il " + new Date(r.created_at).toLocaleString("it-IT");
    dlgRiga.showModal();
  }
  dlgRiga.addEventListener("close", async () => {
    const r = inModifica; inModifica = null;
    if (!r) return;
    if (dlgRiga.returnValue === "elimina") {
      if (confirm("Eliminare la riga " + r.articolo + " × " + formatQta(r.quantita) + "?")) await eliminaRiga(r);
    } else if (dlgRiga.returnValue === "salva") {
      const q = provaQuantita(f.quantita.value), a = f.articolo.value.trim().toUpperCase();
      if (!a || !(q > 0)) return errore("Codice e quantità sono obbligatori.");
      if (await aggiornaRiga(r.id, { articolo: a, quantita: q })) stato("Riga modificata.");
    }
  });

  // ---------- PC: tabella in tempo reale ----------

  const corpo = $("righePc"), trPerId = new Map(), selezionate = new Set();
  $("txtFiltro").addEventListener("input", disegna);

  function creaTr(id) {
    const tr = document.createElement("tr");
    tr.dataset.id = id;
    tr.innerHTML =
      '<td><input type="checkbox" class="sel"></td><td class="n"></td><td class="chi"></td>' +
      '<td><input class="cod" spellcheck="false" autocomplete="off"></td><td class="q num"></td>' +
      '<td><input class="ubi" autocomplete="off"></td><td class="et"></td>' +
      '<td class="az"><button class="stampa primario" title="Stampa le etichette di questa riga">🖨 Stampa</button> ' +
      '<button class="elimina" title="Elimina riga">🗑</button></td>';
    const cod = tr.querySelector(".cod"), ubi = tr.querySelector(".ubi");
    const salvaCampo = (campo, input) => {
      const r = trovaRiga(id), v = input.value.trim().toUpperCase();
      input.value = v;
      if (r && r[campo] !== v) aggiornaRiga(id, { [campo]: v });
    };
    // Invio sul codice -> ubicazione; Invio sull'ubicazione -> pulsante Stampa (un altro Invio stampa).
    cod.addEventListener("change", () => salvaCampo("articolo", cod));
    cod.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); salvaCampo("articolo", cod); ubi.focus(); ubi.select(); } });
    ubi.addEventListener("change", () => salvaCampo("ubicazione", ubi));
    ubi.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); salvaCampo("ubicazione", ubi); tr.querySelector(".stampa").focus(); } });
    tr.querySelector(".sel").addEventListener("change", e => { if (e.target.checked) selezionate.add(id); else selezionate.delete(id); });
    tr.querySelector(".stampa").onclick = () => { const r = trovaRiga(id); if (r) stampaEtichette([r]); };
    tr.querySelector(".elimina").onclick = () => {
      const r = trovaRiga(id);
      if (r && confirm("Eliminare la riga " + r.articolo + " × " + formatQta(r.quantita) + "?")) eliminaRiga(r);
    };
    return tr;
  }

  function disegnaTabella() {
    const tutte = tutteLeRighe();
    const filtro = $("txtFiltro").value.trim().toUpperCase();
    let tot = 0, daStampare = 0;
    for (const r of tutte) { tot += Number(r.quantita) || 0; if (!(r.stampate > 0)) daStampare++; }
    $("lblTotaliPc").textContent = "Righe: " + tutte.length + " · Pezzi: " + formatQta(tot) + " · Da stampare: " + daStampare;

    const ordine = [];
    // Le più recenti in alto: si vedono arrivare.
    for (let i = tutte.length - 1; i >= 0; i--) {
      const r = tutte[i];
      if (imp.daStampare && r.stampate > 0) continue;
      if (filtro && (r.articolo + " " + r.ubicazione + " " + (r.operatore || "")).toUpperCase().indexOf(filtro) < 0) continue;
      let tr = trPerId.get(r.id);
      if (!tr) { tr = creaTr(r.id); trPerId.set(r.id, tr); }
      const c = tr.children, cod = c[3].firstChild, ubi = c[5].firstChild;
      c[0].firstChild.checked = selezionate.has(r.id);
      c[1].textContent = i + 1;
      c[2].textContent = ora(r.created_at) + " · " + (r.operatore || "?");
      // Non si tocca il campo che si sta scrivendo, anche se nel frattempo arrivano aggiornamenti.
      if (document.activeElement !== cod && cod.value !== r.articolo) cod.value = r.articolo;
      if (document.activeElement !== ubi && ubi.value !== (r.ubicazione || "")) ubi.value = r.ubicazione || "";
      c[4].textContent = formatQta(r.quantita);
      const dovute = etichetteDovute(r);
      c[6].textContent = r.stampate > 0 ? "✓ " + r.stampate + " stampate" : dovute + " da stampare";
      tr.classList.toggle("fatta", r.stampate > 0);
      tr.classList.toggle("testo", r.origine === "testo" && !(r.stampate > 0));
      tr.classList.toggle("attesa", !!r._attesa);
      if (nuove.has(r.id)) { tr.classList.remove("nuova"); void tr.offsetWidth; tr.classList.add("nuova"); }
      ordine.push(tr);
    }
    nuove.clear();
    // Si spostano solo le righe fuori posto: così chi sta scrivendo in una casella non perde il cursore.
    for (let i = 0; i < ordine.length; i++) if (corpo.children[i] !== ordine[i]) corpo.insertBefore(ordine[i], corpo.children[i] || null);
    while (corpo.children.length > ordine.length) corpo.lastChild.remove();
    for (const id of trPerId.keys()) if (!trovaRiga(id)) { trPerId.delete(id); selezionate.delete(id); }
    $("chkTutte").checked = ordine.length > 0 && ordine.every(tr => selezionate.has(tr.dataset.id));
  }

  $("chkTutte").addEventListener("change", e => {
    for (const tr of corpo.children) { if (e.target.checked) selezionate.add(tr.dataset.id); else selezionate.delete(tr.dataset.id); }
    disegna();
  });
  const righeSelezionate = () => tutteLeRighe().filter(r => selezionate.has(r.id));

  $("btnUbicSel").onclick = async () => {
    const u = $("txtUbicSel").value.trim().toUpperCase(), sel = righeSelezionate();
    if (!sel.length) return errore("Seleziona prima le righe (casella a sinistra).");
    if (!u) return errore("Scrivi l'ubicazione da applicare.");
    for (const r of sel) await aggiornaRiga(r.id, { ubicazione: u });
    stato("Ubicazione " + u + " applicata a " + sel.length + " righe.");
  };
  $("txtUbicSel").addEventListener("keydown", e => { if (e.key === "Enter") $("btnUbicSel").click(); });
  $("btnStampaSel").onclick = () => {
    const sel = righeSelezionate();
    if (!sel.length) return errore("Seleziona prima le righe da stampare (casella a sinistra).");
    stampaEtichette(sel);
  };

  // ---------- Stampa etichette 100x60 (stesso layout dell'app desktop), una per pezzo ----------

  const stilePagina = document.head.appendChild(document.createElement("style"));

  function stampaEtichette(lista) {
    const senzaUbic = lista.filter(r => !r.ubicazione).length;
    if (senzaUbic && !confirm(senzaUbic + " righe senza ubicazione. Stampare lo stesso?")) return;
    const totale = lista.reduce((s, r) => s + etichetteDovute(r), 0);
    if (totale > 30 && !confirm("Stampare " + totale + " etichette?")) return;
    const giaStampate = lista.filter(r => r.stampate > 0).length;
    if (giaStampate && !confirm(giaStampate + " righe hanno già le etichette stampate. Ristamparle?")) return;

    const data = new Date().toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit", year: "numeric" });
    const contenitore = $("stampa"), frag = document.createDocumentFragment();
    for (const r of lista) {
      const svg = barcodeSvg(r.articolo), pt = fontAdattato(r.articolo, 26, 92);
      for (let i = 0; i < etichetteDovute(r); i++) {
        const et = document.createElement("div");
        et.className = "etichetta";
        et.innerHTML = '<div class="et-testa"><span></span><span></span></div><div class="et-codice"></div>' + svg + '<div class="et-qta">Q.TÀ: 1</div>';
        et.children[0].children[0].textContent = "UBIC: " + (r.ubicazione || "");
        et.children[0].children[1].textContent = data;
        et.children[1].textContent = r.articolo;
        et.children[1].style.fontSize = pt + "pt";
        if (imp.rotazione) {
          // Pagina 60x100 in verticale con l'etichetta girata dentro: per i driver che ruotano le pagine orizzontali.
          const foglio = document.createElement("div");
          foglio.className = "foglio r" + imp.rotazione;
          foglio.appendChild(et);
          frag.appendChild(foglio);
        } else frag.appendChild(et);
      }
    }
    contenitore.replaceChildren(frag);
    stilePagina.textContent = "@page { size: " + (imp.rotazione ? "60mm 100mm" : "100mm 60mm") + "; margin: 0; }";
    window.print();          // Chrome: scegliere la GoDEX, margini "Nessuno", scala 100% (vengono ricordati)
    contenitore.replaceChildren();
    for (const r of lista) aggiornaRiga(r.id, { stampate: etichetteDovute(r) });
    stato("Inviate in stampa " + totale + " etichette.");
  }

  // Codice rimpicciolito se troppo lungo per stare in larghezza (come AdattaFont dell'app desktop).
  const misura = document.createElement("canvas").getContext("2d");
  function fontAdattato(testo, ptMax, larghezzaMm) {
    const maxPx = larghezzaMm / 25.4 * 96;
    for (let pt = ptMax; pt > 8; pt--) {
      misura.font = "bold " + pt + "pt Arial";
      if (misura.measureText(testo).width <= maxPx) return pt;
    }
    return 8;
  }

  // Barcode Code 128 come SVG: ogni modulo è un numero intero di punti della testina, così le barre restano nette.
  function barcodeSvg(testo) {
    const moduli = code128(testo);
    const punto = 25.4 / imp.dpi;                                   // mm per punto della stampante
    const larghezzaPunti = Math.floor(92 / punto);
    let ppm = Math.max(1, Math.floor(larghezzaPunti / (moduli.length + 20)));
    ppm = Math.min(ppm, Math.max(1, Math.round(0.5 / punto)));      // al massimo ~0,5 mm per modulo
    const m = ppm * punto, w = moduli.length * m;
    let barre = "";
    for (let i = 0; i < moduli.length; i++) {
      if (moduli[i] !== "1") continue;
      let j = i;
      while (j + 1 < moduli.length && moduli[j + 1] === "1") j++;
      barre += '<rect x="' + (i * m).toFixed(4) + '" y="0" width="' + ((j - i + 1) * m).toFixed(4) + '" height="23"/>';
      i = j;
    }
    return '<svg class="et-barre" xmlns="http://www.w3.org/2000/svg" width="' + w.toFixed(3) + 'mm" height="23mm" viewBox="0 0 ' +
      w.toFixed(4) + ' 23" shape-rendering="crispEdges" fill="#000">' + barre + "</svg>";
  }

  // Codifica Code 128 (set C per codici solo numerici di lunghezza pari, altrimenti set B), come l'app desktop.
  const C128 = ["212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
    "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
    "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
    "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
    "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
    "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
    "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
    "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
    "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
    "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
    "114131","311141","411131","211412","211214","211232","2331112"];
  function code128(testo) {
    const v = [];
    if (/^(\d\d)+$/.test(testo)) {
      v.push(105);
      for (let i = 0; i < testo.length; i += 2) v.push(parseInt(testo.substr(i, 2), 10));
    } else {
      v.push(104);
      for (const c of testo) { const n = c.charCodeAt(0); v.push(n >= 32 && n <= 127 ? n - 32 : 31); }
    }
    let somma = v[0];
    for (let i = 1; i < v.length; i++) somma += v[i] * i;
    v.push(somma % 103, 106);
    let s = "";
    for (const val of v) { const p = C128[val]; for (let i = 0; i < p.length; i++) s += (i % 2 === 0 ? "1" : "0").repeat(+p[i]); }
    return s;
  }

  // ---------- Esportazione Excel (stesse colonne del programma per PC) ----------

  $("btnEsporta").onclick = () => {
    const lista = tutteLeRighe();
    if (lista.length === 0) return errore("Nessuna riga da esportare.");
    const dati = [["Articolo", "Quantita", "Pezzi", "Ubicazione", "Deposito", "Variante"]];
    for (const r of lista) dati.push([String(r.articolo), Number(r.quantita), null, r.ubicazione || null, r.deposito || null, null]);
    const ws = XLSX.utils.aoa_to_sheet(dati);
    // Articolo sempre come testo (codici tipo 00123 non devono perdere gli zeri).
    for (let i = 1; i < dati.length; i++) { const c = ws["A" + (i + 1)]; if (c) { c.t = "s"; c.v = String(c.v); } }
    ws["!cols"] = [{ wch: 22 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Foglio1");
    const d = new Date(), p = n => String(n).padStart(2, "0");
    XLSX.writeFile(wb, "Inventario_" + d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes()) + ".xlsx");
    stato("Esportate " + lista.length + " righe.");
  };

  $("btnSvuota").onclick = async () => {
    const n = righe.size;
    if (n === 0) return;
    const ok = prompt("Cancellare TUTTE le " + n + " righe per TUTTI i dispositivi?\nScrivi SVUOTA per confermare.");
    if ((ok || "").trim().toUpperCase() !== "SVUOTA") return;
    const { error } = await db.from("righe").delete().not("id", "is", null);
    if (error) return errore("Svuotamento non riuscito: " + error.message);
    righe.clear(); selezionate.clear(); disegna(); stato("Lista svuotata.");
  };

  // ---------- Fotocamera: un solo pulsante, riconosce da sola barcode o codice scritto ----------
  // Ogni ~120 ms cerca un barcode nel riquadro giallo; se dopo un attimo non ne trova, prova a leggere il testo (Tesseract, sul telefono).

  const cam = $("scanner"), camVideo = $("camVideo"), mirino = $("mirino"), camInfo = $("camInfo");
  const dlgOcr = $("dlgOcr"), txtOcr = $("txtOcr");
  let stream = null, ciclo = null, aperturaT = 0, ultimoBarcodeT = 0;
  let inPausa = false, ocrOccupato = false, ocrPronto = false, ultimoOcr = "", giroN = 0;

  $("btnChiudiScanner").onclick = () => chiudiScanner();
  document.addEventListener("visibilitychange", () => { if (document.hidden) chiudiScanner(); });

  function suggerimento() {
    camInfo.textContent = "Inquadra il codice (barcode o scritta) dentro il riquadro giallo" + (ocrPronto ? "" : " · lettura scritte in preparazione…");
  }

  async function apriScanner() {
    inPausa = false; ultimoOcr = "";
    cam.hidden = false;
    suggerimento();
    if (stream) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false
      });
      camVideo.srcObject = stream;
      await camVideo.play();
      // Messa a fuoco continua dove il telefono la permette.
      try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch (e) { }
    } catch (e) {
      chiudiScanner();
      return errore("Fotocamera non disponibile: " + (e.message || e) + ". Consenti l'accesso alla fotocamera al browser.");
    }
    if (cam.hidden) return chiudiScanner();
    aperturaT = Date.now();
    await preparaBarcode();
    preparaOcr().then(() => { ocrPronto = true; if (!cam.hidden && !inPausa) suggerimento(); }, e => console.warn("OCR non disponibile:", e));
    giro();
  }

  function chiudiScanner() {
    cam.hidden = true;
    clearTimeout(ciclo); ciclo = null;
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    camVideo.srcObject = null;
  }

  // Ritaglia dal video la zona del riquadro giallo (il video è mostrato con object-fit: cover).
  // parte: 0 = tutto il riquadro, 1 = parte sinistra, 2 = parte destra (etichetta con due barcode affiancati).
  function ritaglia(altezzaVoluta, maxLarghezza, parte, migliora) {
    const vw = camVideo.videoWidth, vh = camVideo.videoHeight;
    const r = camVideo.getBoundingClientRect(), m = mirino.getBoundingClientRect();
    const s = Math.max(r.width / vw, r.height / vh);
    const ox = (r.width - vw * s) / 2, oy = (r.height - vh * s) / 2;
    let sx = Math.max(0, (m.left - r.left - ox) / s), sy = Math.max(0, (m.top - r.top - oy) / s);
    let sw = Math.min(vw - sx, m.width / s), sh = Math.min(vh - sy, m.height / s);
    if (parte === 1) sw *= 0.6;
    else if (parte === 2) { sx += sw * 0.4; sw *= 0.6; }
    const k = Math.min(3, altezzaVoluta / sh, maxLarghezza / sw);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(camVideo, sx, sy, sw, sh, 0, 0, c.width, c.height);
    if (migliora) miglioraContrasto(c);
    return c;
  }

  // Scala di grigi con contrasto stirato: aiuta con etichette opache o poca luce.
  function miglioraContrasto(c) {
    const g = c.getContext("2d", { willReadFrequently: true });
    const img = g.getImageData(0, 0, c.width, c.height), d = img.data;
    let min = 255, max = 0;
    for (let i = 0; i < d.length; i += 4) {
      const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
      d[i] = y; if (y < min) min = y; if (y > max) max = y;
    }
    const f = 255 / Math.max(1, max - min);
    for (let i = 0; i < d.length; i += 4) { const y = (d[i] - min) * f; d[i] = d[i + 1] = d[i + 2] = y; }
    g.putImageData(img, 0, 0);
  }

  async function giro() {
    if (!stream) return;
    try {
      if (!inPausa && camVideo.videoWidth) {
        const parte = rilevatore ? 0 : giroN++ % 3;   // il lettore nativo trova già tutti i barcode insieme
        const codici = await decodificaBarcode(ritaglia(400, 1280, parte, false));
        if (codici.length) {
          ultimoBarcodeT = Date.now();
          for (const t of codici) barcodeLetto(t);
        } else if (ocrPronto && !ocrOccupato && Date.now() - aperturaT > 1200 && Date.now() - ultimoBarcodeT > 2000) {
          tentaOcr();
        }
      }
    } catch (e) { console.warn(e); }
    if (stream) ciclo = setTimeout(giro, 120);
  }

  // --- Barcode: lettore nativo del telefono (Android/Chrome) oppure ZXing (iPhone) ---

  const FORMATI_NATIVI = ["code_128", "code_39", "code_93", "ean_13", "ean_8", "upc_a", "upc_e", "itf", "codabar", "qr_code", "data_matrix"];
  let rilevatore = null, zxing = null;

  async function preparaBarcode() {
    if (rilevatore || zxing) return;
    if ("BarcodeDetector" in window) {
      try {
        const supportati = await BarcodeDetector.getSupportedFormats();
        if (supportati.indexOf("code_128") >= 0) {
          rilevatore = new BarcodeDetector({ formats: FORMATI_NATIVI.filter(f => supportati.indexOf(f) >= 0) });
          return;
        }
      } catch (e) { }
    }
    if (!window.ZXing) return errore("Libreria barcode non caricata: controlla la connessione e ricarica la pagina.");
    const F = ZXing.BarcodeFormat;
    zxing = new ZXing.MultiFormatReader();
    const hints = new Map();
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [F.CODE_128, F.CODE_39, F.CODE_93, F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.ITF, F.CODABAR, F.QR_CODE, F.DATA_MATRIX]);
    hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
    zxing.setHints(hints);
  }

  async function decodificaBarcode(c) {
    if (rilevatore) return (await rilevatore.detect(c)).map(b => b.rawValue).filter(Boolean);
    if (!zxing) return [];
    const d = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
    const lum = new Uint8ClampedArray(c.width * c.height);
    for (let i = 0, j = 0; j < lum.length; i += 4, j++) lum[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    try {
      const bmp = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.RGBLuminanceSource(lum, c.width, c.height)));
      return [zxing.decode(bmp).getText()];
    } catch (e) {
      return [];   // nessun barcode in questo fotogramma
    } finally {
      zxing.reset();
    }
  }

  let ultimo = "", ultimoT = 0;
  function barcodeLetto(testo) {
    if (cam.hidden || inPausa) return;
    const t = Date.now();
    if (testo === ultimo && t - ultimoT < 1500) return;   // stesso codice letto più volte di fila
    ultimo = testo; ultimoT = t;
    if (navigator.vibrate) navigator.vibrate(60);
    suona(1200, 0.07);

    // Il barcode piccolo accanto all'articolo contiene la quantità.
    if (imp.qtaBarcode && /^\d{1,4}$/.test(testo.trim())) {
      txtQta.value = String(parseInt(testo, 10));
      camInfo.textContent = "Quantità " + txtQta.value + " letta — ora inquadra il codice";
      if (txtCodice.value) chiudiScanner();
      return;
    }
    usaCodice(normalizzaBarcode(testo), "barcode");
  }

  // Codice letto: si passa subito alla quantità.
  function usaCodice(codice, origine) {
    chiudiScanner();
    txtCodice.value = codice;
    origineCodice = origine;
    mostraLetto(codice, origine);
    txtQta.value = "";
    stato("Ora la quantità, poi Invia.");
    txtQta.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // --- Codice scritto (etichette senza barcode): Tesseract, scaricato solo al primo uso ---

  let libreriaOcr = null, workerOcr = null;

  function caricaLibreriaOcr() {
    if (window.Tesseract) return Promise.resolve();
    if (!libreriaOcr) libreriaOcr = new Promise((ok, ko) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
      s.onload = ok;
      s.onerror = () => { libreriaOcr = null; ko(new Error("libreria non scaricata, controlla la rete")); };
      document.head.appendChild(s);
    });
    return libreriaOcr;
  }

  function preparaOcr() {
    if (!workerOcr) workerOcr = (async () => {
      await caricaLibreriaOcr();
      const w = await Tesseract.createWorker("eng");
      await w.setParameters({ tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./ ", tessedit_pageseg_mode: "6" });
      return w;
    })().catch(e => { workerOcr = null; throw e; });
    return workerOcr;
  }

  // Dal testo riconosciuto ricava i possibili codici (lettere + numeri), il più probabile per primo.
  function candidati(testo) {
    const parole = testo.toUpperCase().replace(/[^A-Z0-9_\-.\/]+/g, " ").trim().split(" ").filter(Boolean);
    const lista = [];
    const aggiungi = (s, punti) => {
      s = s.replace(/^[-./_]+|[-./_]+$/g, "");
      if (s.length >= 4 && /\d/.test(s)) lista.push({ s, punti: punti + s.length + (/[A-Z]/.test(s) ? 10 : 0) });
    };
    for (let i = 0; i < parole.length; i++) {
      aggiungi(parole[i], 0);
      // "UC1202 BI": la sigla staccata dal codice
      if (i + 1 < parole.length && /^[A-Z]{1,3}$/.test(parole[i + 1]) && /\d/.test(parole[i])) aggiungi(parole[i] + parole[i + 1], 5);
    }
    lista.sort((a, b) => b.punti - a.punti);
    const visti = new Set(), out = [];
    for (const c of lista) { const n = normalizzaTesto(c.s); if (n && !visti.has(n)) { visti.add(n); out.push(n); } }
    return out;
  }

  async function tentaOcr() {
    ocrOccupato = true;
    try {
      const w = await preparaOcr();
      const foto = ritaglia(220, 1600, 0, true);
      const { data } = await w.recognize(foto);
      // Nel frattempo è arrivato un barcode o la fotocamera è stata chiusa: il testo non serve.
      if (!stream || inPausa || Date.now() - ultimoBarcodeT < 2000) return;
      const trovati = candidati(data.text);
      if (!trovati.length || data.confidence < 35) { ultimoOcr = ""; return; }
      // Si accetta solo se due letture di fila danno lo stesso codice (evita letture a metà mentre si muove il telefono).
      if (trovati[0] !== ultimoOcr) { ultimoOcr = trovati[0]; camInfo.textContent = "Leggo la scritta: " + trovati[0] + " … tieni fermo"; return; }
      inPausa = true;
      if (navigator.vibrate) navigator.vibrate(60);
      suona(1200, 0.07);
      mostraConfermaOcr(foto, trovati, data.confidence);
    } catch (e) {
      console.warn("OCR:", e);
    } finally {
      ocrOccupato = false;
    }
  }

  function mostraConfermaOcr(foto, trovati, affidabilita) {
    $("ocrAnteprima").src = foto.toDataURL("image/jpeg", 0.7);
    txtOcr.value = trovati[0];
    $("ocrAlternative").replaceChildren(...trovati.slice(1, 6).map(t => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = t; b.onclick = () => { txtOcr.value = t; };
      return b;
    }));
    $("ocrMeta").textContent = "Letto dalla scritta, affidabilità " + Math.round(affidabilita) + "%. Controlla le prime " + imp.cifreTesto +
      " cifre (0/O, 1/I, 5/S, 8/B): la sigla dopo il punto si corregge sul PC.";
    dlgOcr.returnValue = "";
    dlgOcr.showModal();
  }

  txtOcr.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); dlgOcr.close("usa"); } });
  dlgOcr.addEventListener("close", () => {
    if (dlgOcr.returnValue === "usa" && txtOcr.value.trim()) { usaCodice(txtOcr.value.trim().toUpperCase(), "testo"); return; }
    // "Riprova": la fotocamera resta aperta e si ricomincia a cercare.
    inPausa = false; ultimoOcr = ""; aperturaT = Date.now();
    if (stream) suggerimento();
  });

  // Per le prove sul PC.
  window.inventarioTest = { decodificaBarcode, preparaBarcode, preparaOcr, candidati, normalizzaBarcode, normalizzaTesto, miglioraContrasto, code128, barcodeSvg, stampaEtichette };

  // ---------- Avvio ----------

  applicaPostazione();
  if (!db) {
    aggiornaIndicatore();
    errore("Supabase non configurato: compila config.js. Le righe restano salvate solo su questo dispositivo.");
  } else {
    aggiornaIndicatore();
    ricarica();
    ascolta();
    inviaCoda();
  }
})();
