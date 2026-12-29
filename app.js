// Inventario magazzino da telefono: barcode con la fotocamera, lista condivisa su Supabase, export Excel per il gestionale.
(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const txtBarcode = $("txtBarcode"), txtQta = $("txtQta"), txtUbicazione = $("txtUbicazione");
  const lblLetto = $("lblLetto"), lblStato = $("lblStato"), lblTotali = $("lblTotali"), elenco = $("elenco"), conn = $("conn");

  // ---------- Impostazioni (per telefono) ----------

  const PREDEFINITE = { operatore: "", colore: true, spazi: false, qtaBarcode: true, riapri: true, bloccaUbic: false, soloMie: false };
  let imp = Object.assign({}, PREDEFINITE, leggiLocale("impostazioni", {}));

  function leggiLocale(chiave, def) {
    try { const v = localStorage.getItem("inv_" + chiave); return v ? JSON.parse(v) : def; } catch (e) { return def; }
  }
  function scriviLocale(chiave, v) {
    try { localStorage.setItem("inv_" + chiave, JSON.stringify(v)); } catch (e) { }
  }
  function salvaImpostazioni() { scriviLocale("impostazioni", imp); }

  const legami = { chkColore: "colore", chkSpazi: "spazi", chkQtaBarcode: "qtaBarcode", chkRiapri: "riapri", chkBloccaUbic: "bloccaUbic", chkSoloMie: "soloMie" };
  for (const [id, k] of Object.entries(legami)) {
    $(id).checked = imp[k];
    $(id).addEventListener("change", () => { imp[k] = $(id).checked; salvaImpostazioni(); if (k === "soloMie") disegna(); });
  }
  $("txtOperatore").value = imp.operatore;
  $("btnImpostazioni").onclick = () => $("dlgImpostazioni").showModal();
  $("dlgImpostazioni").addEventListener("close", () => {
    imp.operatore = $("txtOperatore").value.trim();
    salvaImpostazioni();
    disegna();
  });

  // L'ultima ubicazione usata resta dopo un ricaricamento della pagina.
  txtUbicazione.value = leggiLocale("ubicazione", "");
  txtUbicazione.addEventListener("change", () => scriviLocale("ubicazione", txtUbicazione.value.trim()));

  // ---------- Regole sul codice (come il programma per PC) ----------

  function normalizzaCodice(s) {
    s = (s || "").trim().toUpperCase();
    if (imp.spazi) s = s.replace(/ /g, "_");
    // Le etichette hanno nel barcode "UC1202BI": il _ prima del colore va rimesso.
    if (imp.colore && s.length > 2 && s.indexOf("_") < 0 && s.indexOf(" ") < 0 && /\p{L}\p{L}$/u.test(s))
      s = s.slice(0, -2) + "_" + s.slice(-2);
    return s;
  }

  function mostraLetto(codice) {
    let vis = "", sospetto = false;
    for (const c of codice) {
      const n = c.charCodeAt(0);
      if (c === " ") { vis += "␣"; sospetto = true; }
      else if (n < 32 || n > 126) { vis += "[" + n + "]"; sospetto = true; }
      else vis += c;
    }
    lblLetto.textContent = "Ultimo codice letto: " + vis + "  (" + codice.length + " caratteri)" + (sospetto ? "  ATTENZIONE: spazi o caratteri speciali!" : "");
    lblLetto.className = "letto " + (sospetto ? "sospetto" : "ok");
  }

  function provaQuantita(t) {
    t = String(t == null ? "" : t).trim().replace(",", ".");
    if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
    return parseFloat(t);
  }
  const formatQta = q => Number(q).toLocaleString("it-IT", { maximumFractionDigits: 3 });

  function errore(msg) {
    lblStato.textContent = msg;
    lblStato.className = "stato errore";
    if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
    suona(220, 0.25);
  }
  function stato(msg) {
    lblStato.textContent = msg;
    lblStato.className = "stato ok";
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

  // ---------- Inserimento ----------

  txtBarcode.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const c = normalizzaCodice(txtBarcode.value);
    txtBarcode.value = c;
    if (!c) return;
    mostraLetto(c);
    txtQta.focus(); txtQta.select();
  });
  txtQta.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (imp.bloccaUbic && txtUbicazione.value.trim()) aggiungiRiga();
    else { txtUbicazione.focus(); txtUbicazione.select(); }
  });
  txtUbicazione.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); aggiungiRiga(); } });
  $("btnAggiungi").onclick = aggiungiRiga;

  function aggiungiRiga() {
    const articolo = normalizzaCodice(txtBarcode.value);
    const ubicazione = txtUbicazione.value.trim().toUpperCase();
    const q = provaQuantita(txtQta.value);

    if (!ubicazione) { errore("Inserisci prima l'ubicazione."); txtUbicazione.focus(); return; }
    if (!articolo) { errore("Scansiona il barcode dell'articolo."); txtBarcode.focus(); return; }
    if (!(q > 0)) { errore('Quantità non valida: "' + txtQta.value + '". Scrivi un numero (es. 12 oppure 2,5).'); txtQta.focus(); txtQta.select(); return; }

    const riga = {
      id: crypto.randomUUID(), created_at: new Date().toISOString(),
      articolo, quantita: q, ubicazione, operatore: imp.operatore
    };
    scriviLocale("ubicazione", ubicazione);
    accoda(riga);

    stato("Aggiunto: " + articolo + " × " + formatQta(q) + " in " + ubicazione);
    suona(880, 0.08);
    txtBarcode.value = ""; txtQta.value = "";
    if (imp.riapri) apriScanner("articolo"); else txtBarcode.focus();
  }

  // ---------- Dati condivisi (Supabase) con coda locale se manca la rete ----------

  const cfg = window.CONFIG || {};
  const configurato = cfg.SUPABASE_URL && !/XXXX/.test(cfg.SUPABASE_URL) && cfg.SUPABASE_ANON_KEY && !/INCOLLA/.test(cfg.SUPABASE_ANON_KEY);
  const db = configurato ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

  const righe = new Map();                       // id -> riga confermata dal server
  let inAttesa = leggiLocale("coda", []);        // righe non ancora inviate
  let nuovaId = null;

  function accoda(riga) {
    inAttesa.push(riga);
    scriviLocale("coda", inAttesa);
    nuovaId = riga.id;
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
      for (const r of lotto) righe.set(r.id, r);
      const inviati = new Set(lotto.map(r => r.id));
      inAttesa = inAttesa.filter(r => !inviati.has(r.id));
      scriviLocale("coda", inAttesa);
      segnaConnessione(true);
    } catch (e) {
      segnaConnessione(false, e);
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
    "\nRighe in attesa su questo telefono: " + inAttesa.length +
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
        else { righe.set(p.new.id, p.new); if (p.eventType === "INSERT" && p.new.operatore !== imp.operatore) nuovaId = p.new.id; }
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

  // ---------- Elenco ----------

  function tutteLeRighe() {
    const lista = [...righe.values()];
    for (const r of inAttesa) if (!righe.has(r.id)) lista.push(Object.assign({ _attesa: true }, r));
    lista.sort((a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);
    return lista;
  }

  function disegna() {
    const lista = tutteLeRighe();
    let tot = 0;
    for (const r of lista) tot += Number(r.quantita) || 0;
    lblTotali.textContent = "Righe: " + lista.length + " · Pezzi: " + formatQta(tot);

    const filtro = $("txtFiltro").value.trim().toUpperCase();
    const frag = document.createDocumentFragment();
    // Le più recenti in alto.
    for (let i = lista.length - 1; i >= 0; i--) {
      const r = lista[i];
      if (imp.soloMie && r.operatore !== imp.operatore) continue;
      if (filtro && r.articolo.indexOf(filtro) < 0 && r.ubicazione.indexOf(filtro) < 0) continue;
      const li = document.createElement("li");
      if (r._attesa) li.classList.add("attesa");
      if (r.id === nuovaId) li.classList.add("nuova");
      li.innerHTML = '<span class="n"></span><span class="art"></span><span class="qta"></span><span class="sub"></span>';
      li.children[0].textContent = i + 1;
      li.children[1].textContent = r.articolo;
      li.children[2].textContent = "× " + formatQta(r.quantita);
      const ora = new Date(r.created_at).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
      li.children[3].textContent = "📍 " + r.ubicazione + " · " + (r.operatore || "?") + " " + ora;
      li.onclick = () => apriModifica(r);
      frag.appendChild(li);
    }
    elenco.replaceChildren(frag);
    nuovaId = null;
  }
  $("txtFiltro").addEventListener("input", disegna);

  // ---------- Modifica / elimina ----------

  let inModifica = null;
  const dlgRiga = $("dlgRiga"), f = dlgRiga.querySelector("form");
  function apriModifica(r) {
    inModifica = r;
    f.articolo.value = r.articolo; f.quantita.value = formatQta(r.quantita);
    f.ubicazione.value = r.ubicazione;
    $("dlgMeta").textContent = "Inserita da " + (r.operatore || "?") + " il " + new Date(r.created_at).toLocaleString("it-IT");
    dlgRiga.showModal();
  }
  dlgRiga.addEventListener("close", async () => {
    const r = inModifica; inModifica = null;
    if (!r) return;
    if (dlgRiga.returnValue === "elimina") {
      if (!confirm("Eliminare la riga " + r.articolo + " × " + formatQta(r.quantita) + "?")) return;
      if (r._attesa) { inAttesa = inAttesa.filter(x => x.id !== r.id); scriviLocale("coda", inAttesa); disegna(); return; }
      const { error } = await db.from("righe").delete().eq("id", r.id);
      if (error) return errore("Eliminazione non riuscita: " + error.message);
      righe.delete(r.id); disegna(); stato("Riga eliminata.");
    } else if (dlgRiga.returnValue === "salva") {
      const q = provaQuantita(f.quantita.value);
      const nuovi = {
        articolo: f.articolo.value.trim().toUpperCase(), quantita: q,
        ubicazione: f.ubicazione.value.trim().toUpperCase()
      };
      if (!nuovi.articolo || !nuovi.ubicazione || !(q > 0)) return errore("Dati non validi: articolo, ubicazione e quantità sono obbligatori.");
      if (r._attesa) {
        Object.assign(inAttesa.find(x => x.id === r.id) || {}, nuovi); scriviLocale("coda", inAttesa); disegna(); return;
      }
      const { data, error } = await db.from("righe").update(nuovi).eq("id", r.id).select().single();
      if (error) return errore("Modifica non riuscita: " + error.message);
      righe.set(data.id, data); disegna(); stato("Riga modificata.");
    }
  });

  $("btnSvuota").onclick = async () => {
    const n = righe.size;
    if (n === 0) return;
    const ok = prompt("Cancellare TUTTE le " + n + " righe per TUTTI i telefoni?\nScrivi SVUOTA per confermare.");
    if ((ok || "").trim().toUpperCase() !== "SVUOTA") return;
    const { error } = await db.from("righe").delete().not("id", "is", null);
    if (error) return errore("Svuotamento non riuscito: " + error.message);
    righe.clear(); disegna(); stato("Lista svuotata.");
  };

  // ---------- Esportazione Excel (stesse colonne del programma per PC) ----------

  $("btnEsporta").onclick = () => {
    const lista = tutteLeRighe();
    if (lista.length === 0) return errore("Nessuna riga da esportare.");
    if (inAttesa.length) alert("Attenzione: " + inAttesa.length + " righe di questo telefono non sono ancora arrivate al server. Sono comunque incluse nel file.");
    const dati = [["Articolo", "Quantita", "Pezzi", "Ubicazione", "Deposito", "Variante"]];
    for (const r of lista) dati.push([String(r.articolo), Number(r.quantita), null, r.ubicazione, r.deposito || null, null]);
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

  // ---------- Fotocamera ----------

  const scanner = $("scanner"), scannerInfo = $("scannerInfo");
  let lettore = null, destinazione = null, chiusura = null;

  document.querySelectorAll("button.scan").forEach(b => b.onclick = () => apriScanner(b.dataset.target));
  $("btnChiudiScanner").onclick = () => chiudiScanner();

  async function apriScanner(dove) {
    if (!window.Html5Qrcode) return errore("Libreria fotocamera non caricata: controlla la connessione.");
    destinazione = dove;
    scannerInfo.textContent = dove === "ubicazione" ? "Inquadra il barcode dell'ubicazione" : "Inquadra il barcode dell'articolo";
    scanner.hidden = false;
    if (lettore) return;
    const F = Html5QrcodeSupportedFormats;
    lettore = new Html5Qrcode("lettore", {
      formatsToSupport: [F.CODE_128, F.CODE_39, F.CODE_93, F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.ITF, F.CODABAR, F.QR_CODE, F.DATA_MATRIX],
      experimentalFeatures: { useBarCodeDetectorIfSupported: true },
      verbose: false
    });
    try {
      await lettore.start({ facingMode: "environment" }, {
        fps: 12,
        // Riquadro largo e basso: adatto ai barcode lineari, ed evita di prendere il secondo barcode accanto.
        qrbox: (w, h) => ({ width: Math.floor(w * 0.85), height: Math.floor(Math.min(h * 0.3, w * 0.4)) }),
        aspectRatio: window.innerHeight / window.innerWidth
      }, letto, () => { });
    } catch (e) {
      lettore = null;
      scanner.hidden = true;
      errore("Fotocamera non disponibile: " + (e.message || e) + ". Consenti l'accesso alla fotocamera al browser.");
    }
  }

  async function chiudiScanner() {
    scanner.hidden = true;
    const l = lettore; lettore = null;
    if (l) { try { await l.stop(); l.clear(); } catch (e) { } }
  }

  let ultimo = "", ultimoT = 0;
  function letto(testo) {
    const ora = Date.now();
    if (testo === ultimo && ora - ultimoT < 1500) return;   // stesso codice letto più volte di fila
    ultimo = testo; ultimoT = ora;
    if (navigator.vibrate) navigator.vibrate(60);
    suona(1200, 0.07);

    if (destinazione === "ubicazione") {
      txtUbicazione.value = testo.trim().toUpperCase();
      scriviLocale("ubicazione", txtUbicazione.value);
      chiudiScanner();
      stato("Ubicazione: " + txtUbicazione.value);
      return;
    }
    // Il barcode piccolo accanto all'articolo contiene la quantità.
    if (imp.qtaBarcode && /^\d{1,4}$/.test(testo.trim())) {
      txtQta.value = String(parseInt(testo, 10));
      scannerInfo.textContent = "Quantità " + txtQta.value + " letta — ora inquadra l'articolo";
      if (txtBarcode.value) { chiudiScanner(); txtQta.focus(); }
      return;
    }
    const c = normalizzaCodice(testo);
    txtBarcode.value = c;
    mostraLetto(c);
    chiudiScanner();
    if (txtQta.value && imp.bloccaUbic && txtUbicazione.value.trim()) { aggiungiRiga(); return; }
    txtQta.focus(); txtQta.select();
  }

  // ---------- Avvio ----------

  disegna();
  if (!db) {
    segnaConnessione(false);
    errore("Supabase non configurato: compila config.js. Le righe restano salvate solo su questo telefono.");
  } else {
    aggiornaIndicatore();
    ricarica();
    ascolta();
    inviaCoda();
  }
})();
