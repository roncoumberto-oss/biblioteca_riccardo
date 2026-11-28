// =====================================================================
// BIBLIOTECA · web app (tre schermate: Cerca, Scheda libro, Aggiungi)
// L'adesivo NFC contiene:  <indirizzo app>?id=0412
// =====================================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY, NOME_BIBLIOTECA } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const APP_URL = location.origin + location.pathname;          // indirizzo base, senza ? e #
const tagUrl = (id) => `${APP_URL}?id=${encodeURIComponent(id)}`;

let locations = [];        // cache dei ripiani
let scanner = null;        // scanner del codice a barre attivo

// ---------------------------------------------------------------------
// Utilità
// ---------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const $ = (sel) => $app.querySelector(sel);
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d) => d ? new Date(d).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

function render(html, tab = null) {
  $app.innerHTML = html;
  $nav.hidden = tab === null;
  $nav.querySelectorAll('a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  window.scrollTo(0, 0);
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2500);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Indirizzo copiato'); }
  catch { prompt('Copia questo indirizzo:', text); }
}

function locById(id) { return locations.find((l) => l.id === id); }
function whereText(locId, posto) {
  const l = locById(locId);
  if (!l) return 'Posizione non indicata';
  return [l.stanza, `Libreria ${l.libreria}`, `Ripiano ${l.ripiano}`, posto ? `Posto ${posto}` : null]
    .filter(Boolean).join(' · ');
}
function statusBadge(b) {
  return b.stato === 'prestato'
    ? `<span class="badge out">Prestato${b.prestato_a ? ' a ' + esc(b.prestato_a) : ''}</span>`
    : `<span class="badge ok">Al suo posto</span>`;
}

async function loadLocations(force = false) {
  if (locations.length && !force) return locations;
  const { data, error } = await sb.from('locations').select('*').order('stanza').order('libreria').order('ripiano');
  if (error) throw error;
  locations = data;
  return locations;
}

// ---------------------------------------------------------------------
// Selettore di posizione: Stanza → Libreria → Ripiano (+ posto)
// ---------------------------------------------------------------------
function pickerHTML() {
  return `
    <label>Stanza</label><select data-p="stanza"></select>
    <div class="row">
      <div><label>Libreria</label><select data-p="libreria"></select></div>
      <div><label>Ripiano</label><select data-p="ripiano"></select></div>
    </div>
    <label>Posto sul ripiano (facoltativo)</label>
    <input data-p="posto" type="number" inputmode="numeric" min="1" placeholder="es. 17">`;
}

function wirePicker(root, current = {}, onRipiano = null) {
  const sS = root.querySelector('[data-p=stanza]');
  const sL = root.querySelector('[data-p=libreria]');
  const sR = root.querySelector('[data-p=ripiano]');
  const iP = root.querySelector('[data-p=posto]');
  const cur = locById(current.location_id);
  const uniq = (arr) => [...new Set(arr)];
  const opts = (vals, sel, label = (v) => v) =>
    vals.map((v) => `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(label(v))}</option>`).join('');

  sS.innerHTML = opts(uniq(locations.map((l) => l.stanza)), cur?.stanza);
  const fillL = (sel) => {
    sL.innerHTML = opts(uniq(locations.filter((l) => l.stanza === sS.value).map((l) => l.libreria)), sel);
  };
  const fillR = (sel) => {
    const rs = locations.filter((l) => l.stanza === sS.value && l.libreria === sL.value);
    sR.innerHTML = rs.map((l) => `<option value="${esc(l.id)}" ${l.id === sel ? 'selected' : ''}>${l.ripiano}</option>`).join('');
  };
  fillL(cur?.libreria); fillR(cur?.id);
  if (current.posto) iP.value = current.posto;

  const changedR = () => onRipiano && onRipiano(sR.value, iP);
  sS.onchange = () => { fillL(); fillR(); changedR(); };
  sL.onchange = () => { fillR(); changedR(); };
  sR.onchange = changedR;
  return {
    read: () => ({ location_id: sR.value || null, posto: iP.value ? parseInt(iP.value, 10) : null }),
    init: changedR,
  };
}

// Suggerisce il primo posto libero (max + 1) del ripiano scelto
async function suggestPosto(locId, input) {
  if (!locId || input.dataset.touched) return;
  const { data } = await sb.from('books').select('posto').eq('location_id', locId)
    .not('posto', 'is', null).order('posto', { ascending: false }).limit(1);
  input.value = (data?.[0]?.posto || 0) + 1;
}

// ---------------------------------------------------------------------
// Login: email → codice ricevuto per email
// ---------------------------------------------------------------------
function viewLogin() {
  render(`
    <h1>${esc(NOME_BIBLIOTECA)}</h1>
    <div class="card">
      <p>Scrivi la tua email: ti arriva un codice per entrare. Si fa una volta sola.</p>
      <input id="email" type="email" autocomplete="email" placeholder="nome@esempio.it">
      <button id="send" class="primary">Mandami il codice</button>
      <div id="step2" hidden>
        <label>Codice ricevuto via email</label>
        <input id="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456">
        <button id="verify" class="primary">Entra</button>
      </div>
      <p id="msg" class="muted small"></p>
    </div>`);
  const msg = (t, err = false) => { $('#msg').textContent = t; $('#msg').className = err ? 'err small' : 'muted small'; };
  $('#send').onclick = async () => {
    const email = $('#email').value.trim();
    if (!email) return msg('Scrivi la tua email.', true);
    $('#send').disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    $('#send').disabled = false;
    if (error) return msg('Questa email non è abilitata, oppure c\'è un problema di rete.', true);
    $('#step2').hidden = false; $('#code').focus();
    msg('Controlla la posta (anche lo spam) e scrivi il codice qui sopra.');
  };
  $('#verify').onclick = async () => {
    const email = $('#email').value.trim();
    const token = $('#code').value.replace(/\D/g, '');
    $('#verify').disabled = true;
    const { error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
    $('#verify').disabled = false;
    if (error) return msg('Codice non valido o scaduto. Richiedine uno nuovo.', true);
    route();
  };
}

// ---------------------------------------------------------------------
// 1) CERCA
// ---------------------------------------------------------------------
let allBooks = null;
let filtroFuori = false;

async function viewSearch(q0 = '') {
  render(`
    <h1>${esc(NOME_BIBLIOTECA)}</h1>
    <div class="search">
      <input id="q" type="search" placeholder="Titolo, autore, persona o numero…" autocomplete="off" value="${esc(q0)}">
      <div class="chips">
        <button class="chip" data-f="tutti">Tutti</button>
        <button class="chip" data-f="fuori">Fuori casa</button>
      </div>
    </div>
    <p id="stats" class="muted small">Carico i libri…</p>
    <ul id="res" class="list"></ul>`, 'cerca');

  const { data, error } = await sb.from('books')
    .select('id,isbn,titolo,autori,stato,prestato_a,location_id,posto,copertina_url,foto_url,origine_persona,origine_nota')
    .order('titolo');
  if (error) throw error;
  allBooks = data;

  const fuori = data.filter((b) => b.stato === 'prestato').length;
  $('#stats').textContent = `${data.length} libri · ${fuori} fuori casa`;

  const draw = () => {
    const q = norm($('#q').value.trim());
    let list = allBooks;
    if (filtroFuori) list = list.filter((b) => b.stato === 'prestato');
    if (q) list = list.filter((b) => norm(`${b.titolo} ${b.autori} ${b.id} ${b.isbn} ${b.prestato_a} ${b.origine_persona} ${b.origine_nota}`).includes(q));
    $app.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', (c.dataset.f === 'fuori') === filtroFuori));
    const shown = list.slice(0, 80);
    $('#res').innerHTML = shown.map((b) => `
      <li><a href="#libro/${encodeURIComponent(b.id)}">
        ${imgOf(b) ? `<img class="thumb" src="${esc(imgOf(b))}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
        <div>
          <div class="t">${esc(b.titolo)}</div>
          <div class="s">${esc(b.autori || '')}</div>
          ${b.origine_persona ? `<div class="s">✦ da ${esc(b.origine_persona)}</div>` : ''}
          <div class="s">${b.stato === 'prestato' ? '↗ Prestato' + (b.prestato_a ? ' a ' + esc(b.prestato_a) : '') : esc(whereText(b.location_id, b.posto))}</div>
        </div></a></li>`).join('')
      + (list.length > shown.length ? `<li class="muted small center">…altri ${list.length - shown.length}: scrivi qualcosa per restringere</li>` : '')
      + (!list.length ? `<li class="muted center">Nessun libro trovato</li>` : '');
  };
  $('#q').oninput = draw;
  $app.querySelectorAll('.chip').forEach((c) => (c.onclick = () => { filtroFuori = c.dataset.f === 'fuori'; draw(); }));
  draw();
}

// ---------------------------------------------------------------------
// 2) SCHEDA LIBRO (si apre toccando l'adesivo)
// ---------------------------------------------------------------------
async function viewBook(id) {
  const { data: b, error } = await sb.from('books').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!b) {
    const valido = /^[0-9]{1,6}$/.test(id);
    render(`<h1>Adesivo nuovo</h1>
      <div class="card center"><div class="muted small">Numero dell'adesivo</div><div class="num">${esc(id)}</div></div>
      ${valido
        ? `<p>Questo adesivo non è ancora collegato a nessun libro. Incollalo nel libro e premi qui sotto.</p>
           <a class="btn primary" href="#aggiungi/${encodeURIComponent(id)}">Collega a un libro nuovo</a>`
        : `<p class="err">Questo adesivo contiene un numero non valido.</p>`}`, 'aggiungi');
    return;
  }
  const { data: ev } = await sb.from('events').select('*').eq('book_id', id).order('created_at', { ascending: false }).limit(6);

  const evText = (e) => ({
    aggiunto: 'Aggiunto al catalogo', prestato: `Prestato a ${e.dettaglio || '—'}`,
    rientrato: `Rientrato${e.dettaglio ? ' da ' + e.dettaglio : ''}`, spostato: `Spostato in ${e.dettaglio || '—'}`,
  }[e.tipo] || e.tipo);

  render(`
    ${imgOf(b) ? `<a href="${esc(imgOf(b))}" target="_blank"><img class="cover" src="${esc(imgOf(b))}" alt=""></a>` : ''}
    <h1>${esc(b.titolo)}</h1>
    <p class="muted">${esc([b.autori, b.editore, b.anno].filter(Boolean).join(' · '))}</p>
    <p>${statusBadge(b)} <span class="muted small">· n. ${esc(b.id)}</span></p>

    <div class="where">
      <div class="lbl">${b.stato === 'prestato' ? 'Il suo posto (ora è fuori casa)' : 'Dove si trova'}</div>
      <div class="big">${esc(whereText(b.location_id, b.posto))}</div>
      ${b.location_id ? `<div class="code">${esc(b.location_id)}${b.posto ? '-P' + b.posto : ''}</div>` : ''}
      ${b.stato === 'prestato' && b.prestato_il ? `<div class="code">Prestato il ${fmtDate(b.prestato_il)}</div>` : ''}
    </div>

    <div id="actions">
      ${b.stato === 'prestato'
        ? `<button id="back" class="primary">Rimesso a posto</button>`
        : `<button id="lend" class="primary">Lo presto a qualcuno</button>`}
      <button id="move">Lo sposto</button>
    </div>
    <div id="panel"></div>

    ${b.origine_persona || b.origine_nota ? `<h2>Origine</h2><div class="card">
      ${b.origine_persona ? `<p><b>Da <a href="#cerca/${encodeURIComponent(b.origine_persona)}">${esc(b.origine_persona)}</a></b>
        <span class="muted small">· vedi tutti i suoi libri</span></p>` : ''}
      ${b.origine_nota ? `<p style="white-space:pre-line">${esc(b.origine_nota)}</p>` : ''}</div>` : ''}
    ${b.note ? `<h2>Note</h2><p style="white-space:pre-line">${esc(b.note)}</p>` : ''}
    <h2>Storia</h2>
    <ul class="history">${(ev || []).map((e) => `<li>${fmtDate(e.created_at)} — ${esc(evText(e))}</li>`).join('')}</ul>

    <button id="cover" class="ghost">${imgOf(b) ? 'Cambia la copertina' : 'Cerca la copertina'}</button>
    <button id="edit" class="ghost">Modifica i dati del libro</button>
    <button id="tag" class="ghost">Indirizzo per l'adesivo</button>`, 'cerca');

  const update = async (patch, okMsg) => {
    const { error: e } = await sb.from('books').update(patch).eq('id', id);
    if (e) { toast('Errore: ' + e.message); return; }
    allBooks = null; toast(okMsg); viewBook(id);
  };
  const panel = $('#panel');

  $('#lend') && ($('#lend').onclick = () => {
    panel.innerHTML = `<div class="card"><label>A chi lo presti?</label>
      <input id="who" placeholder="Nome" autocomplete="off"><button id="ok" class="primary">Conferma prestito</button></div>`;
    $('#who').focus();
    $('#ok').onclick = () => {
      const who = $('#who').value.trim();
      if (!who) return $('#who').focus();
      update({ stato: 'prestato', prestato_a: who, prestato_il: today() }, 'Prestito registrato');
    };
  });
  $('#back') && ($('#back').onclick = () =>
    update({ stato: 'a_posto', prestato_a: null, prestato_il: null }, 'Bentornato a casa'));

  $('#move').onclick = () => {
    panel.innerHTML = `<div class="card">${pickerHTML()}<button id="ok" class="primary">Salva la nuova posizione</button></div>`;
    const iP = panel.querySelector('[data-p=posto]');
    iP.oninput = () => (iP.dataset.touched = '1');
    const p = wirePicker(panel, { location_id: b.location_id, posto: b.posto }, suggestPosto);
    $('#ok').onclick = () => update({ ...p.read(), stato: 'a_posto', prestato_a: null, prestato_il: null }, 'Posizione aggiornata');
  };

  $('#cover').onclick = () => {
    panel.innerHTML = `<div class="card"><div id="cb"></div>
      <button id="okc" class="primary">Salva la copertina</button>
      <details class="small"><summary class="muted">Non la trovi? Usa una foto tua</summary>
        ${fotoPickerHTML('Scatta o scegli una foto')}
        <button id="ok" class="primary" hidden>Salva la foto</button><p id="fmsg" class="muted small center"></p>
      </details></div>`;
    panel.scrollIntoView({ behavior: 'smooth' });
    let scelta = b.copertina_url || null;
    coverChooser($('#cb'), () => ({ isbn: b.isbn, titolo: b.titolo, autori: b.autori }), scelta, (u) => (scelta = u));
    $('#okc').onclick = () => update({ copertina_url: scelta, foto_url: null }, 'Copertina salvata');
    let file = null;
    fotoPicker(panel.querySelector('details'), (f) => { file = f; $('#ok').hidden = false; });
    $('#ok').onclick = async () => {
      $('#ok').disabled = true; $('#fmsg').textContent = 'Carico la foto…';
      try { await uploadFoto(id, file); allBooks = null; toast('Foto salvata'); viewBook(id); }
      catch (e) { $('#ok').disabled = false; $('#fmsg').textContent = 'Errore: ' + e.message; }
    };
  };

  $('#edit').onclick = () => {
    panel.innerHTML = `<div class="card">${bookFieldsHTML(b)}<button id="ok" class="primary">Salva</button></div>`;
    loadPersone();
    panel.scrollIntoView({ behavior: 'smooth' });
    $('#ok').onclick = () => {
      const f = readBookFields(panel);
      if (!f.titolo) return toast('Il titolo è obbligatorio');
      update(f, 'Dati salvati');
    };
  };

  $('#tag').onclick = () => {
    panel.innerHTML = `<div class="card"><p class="small muted">Da scrivere sull'adesivo con l'app NFC Tools (Scrivi → Aggiungi record → URL).</p>
      <div class="url">${esc(tagUrl(id))}</div><button id="cp">Copia indirizzo</button></div>`;
    $('#cp').onclick = () => copy(tagUrl(id));
    panel.scrollIntoView({ behavior: 'smooth' });
  };
}

// Campi del libro (usati in Aggiungi e Modifica)
function bookFieldsHTML(b = {}) {
  return `
    <label>Titolo *</label><input data-f="titolo" value="${esc(b.titolo)}">
    <label>Autori</label><input data-f="autori" value="${esc(b.autori)}">
    <div class="row">
      <div><label>Editore</label><input data-f="editore" value="${esc(b.editore)}"></div>
      <div style="flex:.5"><label>Anno</label><input data-f="anno" inputmode="numeric" value="${esc(b.anno)}"></div>
    </div>
    <label>ISBN</label><input data-f="isbn" inputmode="numeric" value="${esc(b.isbn)}">
    <label>Note sul libro</label><textarea data-f="note" rows="2">${esc(b.note)}</textarea>
    <h2>Origine</h2>
    <label>Da chi viene (persona)</label>
    <input data-f="origine_persona" list="persone" autocomplete="off" placeholder="es. Nonna Lucia" value="${esc(b.origine_persona)}">
    <label>Nota sull'origine</label>
    <textarea data-f="origine_nota" rows="3" placeholder="es. Regalo per la laurea, 2009 — con dedica in prima pagina">${esc(b.origine_nota)}</textarea>`;
}
function readBookFields(root) {
  const v = (k) => root.querySelector(`[data-f=${k}]`).value.trim();
  const anno = parseInt(v('anno'), 10);
  return { titolo: v('titolo'), autori: v('autori') || null, editore: v('editore') || null,
    anno: Number.isFinite(anno) ? anno : null, isbn: v('isbn').replace(/[^0-9Xx]/g, '') || null, note: v('note') || null,
    origine_persona: v('origine_persona').replace(/\s+/g, ' ') || null, origine_nota: v('origine_nota') || null };
}

// ---------------------------------------------------------------------
// Foto del libro: ridotta sul telefono (max 1400 px) e caricata su Supabase Storage
// ---------------------------------------------------------------------
const imgOf = (b) => b.foto_url || b.copertina_url || '';

function resizeImage(file, max = 1400, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const u = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Foto non leggibile'))), 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(u); reject(new Error('Formato della foto non supportato')); };
    img.src = u;
  });
}

async function uploadFoto(bookId, file) {
  const blob = await resizeImage(file);
  const path = `${bookId}/${Date.now()}.jpg`;
  const { error } = await sb.storage.from('foto').upload(path, blob, { contentType: 'image/jpeg' });
  if (error) throw error;
  const url = sb.storage.from('foto').getPublicUrl(path).data.publicUrl;
  const { error: e2 } = await sb.from('books').update({ foto_url: url }).eq('id', bookId);
  if (e2) throw e2;
  return url;
}

// Pulsante "Scatta o scegli una foto" con anteprima; restituisce il file scelto
function fotoPicker(root, onPick) {
  const input = root.querySelector('input[type=file]');
  const prev = root.querySelector('.foto-prev');
  root.querySelector('.foto-btn').onclick = () => input.click();
  input.onchange = () => {
    const f = input.files?.[0];
    if (!f) return;
    prev.src = URL.createObjectURL(f); prev.hidden = false;
    onPick(f);
  };
}
const fotoPickerHTML = (label) => `
  <img class="cover foto-prev" alt="" hidden>
  <input type="file" accept="image/*" hidden>
  <button type="button" class="foto-btn">📷 ${esc(label)}</button>`;

// Suggerimenti delle persone già inserite, così il nome si scrive sempre uguale
async function loadPersone() {
  let dl = document.getElementById('persone');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'persone'; document.body.appendChild(dl); }
  const { data } = await sb.from('books').select('origine_persona').not('origine_persona', 'is', null);
  const nomi = [...new Set((data || []).map((r) => r.origine_persona))].sort((a, b) => a.localeCompare(b, 'it'));
  dl.innerHTML = nomi.map((n) => `<option value="${esc(n)}">`).join('');
}

// ---------------------------------------------------------------------
// 3) AGGIUNGI
// ---------------------------------------------------------------------
async function lookupIsbn(isbn) {
  try {
    const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
    const v = (await r.json()).items?.[0]?.volumeInfo;
    if (v) return {
      titolo: v.title + (v.subtitle ? ': ' + v.subtitle : ''),
      autori: (v.authors || []).join(', '), editore: v.publisher || '',
      anno: parseInt(v.publishedDate, 10) || '',
      copertina_url: (v.imageLinks?.thumbnail || '').replace('http://', 'https://').replace('&edge=curl', ''),
    };
  } catch { /* passa a Open Library */ }
  try {
    const r = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
    const v = (await r.json())[`ISBN:${isbn}`];
    if (v) return {
      titolo: v.title + (v.subtitle ? ': ' + v.subtitle : ''),
      autori: (v.authors || []).map((a) => a.name).join(', '),
      editore: (v.publishers || []).map((p) => p.name).join(', '),
      anno: parseInt((v.publish_date || '').match(/\d{4}/)?.[0], 10) || '',
      copertina_url: v.cover?.medium || '',
    };
  } catch { /* nessun risultato */ }
  return null;
}

// Copertine da internet: più fonti, l'utente sceglie quella giusta
async function findCovers({ isbn, titolo, autori }) {
  const urls = [];
  const add = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  const gb = (u) => (u || '').replace('http://', 'https://').replace('&edge=curl', '');
  const jobs = [];
  if (isbn) {
    add(`https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`);
    jobs.push(fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`).then((r) => r.json())
      .then((j) => (j.items || []).forEach((it) => add(gb(it.volumeInfo?.imageLinks?.thumbnail)))).catch(() => {}));
  }
  if (titolo) {
    const firstAuthor = (autori || '').split(',')[0].trim();
    const q = `intitle:${titolo}` + (firstAuthor ? `+inauthor:${firstAuthor}` : '');
    jobs.push(fetch(`https://www.googleapis.com/books/v1/volumes?maxResults=12&q=${encodeURIComponent(q)}`).then((r) => r.json())
      .then((j) => (j.items || []).forEach((it) => add(gb(it.volumeInfo?.imageLinks?.thumbnail)))).catch(() => {}));
    const ol = new URLSearchParams({ title: titolo, limit: '10', fields: 'cover_i' });
    if (firstAuthor) ol.set('author', firstAuthor);
    jobs.push(fetch(`https://openlibrary.org/search.json?${ol}`).then((r) => r.json())
      .then((j) => (j.docs || []).forEach((d) => d.cover_i && add(`https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`))).catch(() => {}));
  }
  await Promise.all(jobs);
  return urls.slice(0, 16);
}

// Griglia di copertine tra cui scegliere. getQuery() legge titolo/autore/ISBN attuali.
function coverChooser(box, getQuery, current, onChange) {
  let chosen = current || null;
  box.innerHTML = `
    <div class="covers"></div>
    <p class="cmsg muted small center"></p>
    <button type="button" class="csearch">🔎 Cerca altre copertine</button>
    <button type="button" class="ghost cnone">Nessuna copertina</button>`;
  const grid = box.querySelector('.covers');
  const msg = box.querySelector('.cmsg');
  const mark = () => grid.querySelectorAll('img').forEach((i) => i.classList.toggle('on', i.dataset.u === chosen));
  const pick = (u) => { chosen = u; mark(); onChange(u); };
  const search = async () => {
    const q = getQuery();
    if (!q.isbn && !q.titolo) { msg.textContent = 'Scrivi almeno il titolo per cercare la copertina.'; return; }
    msg.textContent = 'Cerco le copertine…';
    const urls = await findCovers(q);
    if (current && !urls.includes(current)) urls.unshift(current);
    grid.innerHTML = urls.map((u) => `<img src="${esc(u)}" data-u="${esc(u)}" alt="" loading="lazy">`).join('');
    let left = urls.length;
    const done = () => {
      if (--left > 0) return;
      const ok = grid.querySelectorAll('img').length;
      msg.textContent = ok ? 'Tocca la copertina giusta.' : 'Nessuna copertina trovata online. Prova a correggere titolo o autore.';
      if (!chosen && ok) pick(grid.querySelector('img').dataset.u);   // propone la prima trovata
    };
    grid.querySelectorAll('img').forEach((img) => {
      img.onclick = () => pick(img.dataset.u);
      img.onload = () => { if (img.naturalWidth < 40) { img.remove(); if (chosen === img.dataset.u) chosen = null; } done(); };
      img.onerror = () => { img.remove(); if (chosen === img.dataset.u) { chosen = null; onChange(null); } done(); };
    });
    if (!urls.length) { left = 1; done(); }
    mark();
  };
  box.querySelector('.csearch').onclick = search;
  box.querySelector('.cnone').onclick = () => pick(null);
  search();
}

async function stopScanner() {
  if (!scanner) return;
  const s = scanner; scanner = null;
  try { await s.stop(); } catch { /* già fermo */ }
  try { s.clear(); } catch { /* niente */ }
}

async function startScanner(onCode) {
  if (!window.Html5Qrcode) throw new Error('Scanner non caricato: controlla la connessione');
  const F = window.Html5QrcodeSupportedFormats;
  const s = new window.Html5Qrcode('reader', { formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A], verbose: false });
  scanner = s;
  await s.start(
    { facingMode: 'environment' },
    { fps: 10, qrbox: { width: 260, height: 130 } },
    (text) => {
      const code = text.replace(/\D/g, '');
      if (/^97[89]\d{10}$/.test(code)) { stopScanner(); navigator.vibrate?.(60); onCode(code); }
    },
    () => {},
  );
}

function viewAdd(stickerId = null) {
  render(`
    <h1>Aggiungi un libro</h1>
    ${stickerId ? `<p class="badge ok">Adesivo n. ${esc(stickerId)}</p>` : ''}
    <p class="muted">Inquadra il codice a barre sul retro del libro.</p>
    <div id="reader"></div>
    <p id="scanmsg" class="muted small center"></p>
    <div class="card">
      <label>Oppure scrivi l'ISBN (le 13 cifre sotto il codice a barre)</label>
      <div class="row"><input id="isbn" inputmode="numeric" placeholder="978…" style="flex:2">
      <button id="go" style="margin-top:6px">Cerca</button></div>
      <button id="noisbn" class="ghost">Il libro non ha codice a barre</button>
    </div>`, 'aggiungi');

  const proceed = async (isbn) => {
    await stopScanner();
    $('#reader').innerHTML = '';
    $('#scanmsg').textContent = 'Cerco il libro…';
    const meta = isbn ? await lookupIsbn(isbn) : null;
    let dup = 0;
    if (isbn) {
      const { count } = await sb.from('books').select('id', { count: 'exact', head: true }).eq('isbn', isbn);
      dup = count || 0;
    }
    viewAddForm({ isbn: isbn || '', ...(meta || {}) }, { found: !!meta, searched: !!isbn, dup, stickerId });
  };

  startScanner(proceed).catch(() => {
    $('#scanmsg').textContent = 'Fotocamera non disponibile: consenti l\'accesso in Safari oppure scrivi l\'ISBN qui sotto.';
  });
  $('#go').onclick = () => {
    const v = $('#isbn').value.replace(/[^0-9Xx]/g, '');
    if (v.length < 10) return toast('L\'ISBN ha 10 o 13 cifre');
    proceed(v);
  };
  $('#noisbn').onclick = () => proceed('');
}

function viewAddForm(b, { found, searched, dup, stickerId }) {
  render(`
    <h1>Nuovo libro${stickerId ? ` <span class="muted">n. ${esc(stickerId)}</span>` : ''}</h1>
    ${searched && !found ? '<p class="card small">Non ho trovato questo libro nei cataloghi online: scrivi tu almeno il titolo.</p>' : ''}
    ${found ? '<p class="muted small">Dati trovati online: controlla che sia l\'edizione giusta.</p>' : ''}
    ${dup ? `<p class="card small">Attenzione: in biblioteca ci sono già ${dup} ${dup === 1 ? 'copia' : 'copie'} di questo libro. Se è un'altra copia, va bene: avrà un numero suo.</p>` : ''}
    <div class="card" id="fields">${bookFieldsHTML(b)}</div>
    <h2>Copertina</h2>
    <div class="card" id="coverbox"></div>
    <h2>Dove lo metti</h2>
    <div class="card" id="pos">${pickerHTML()}</div>
    <button id="save" class="primary">Salva e dammi il numero</button>
    <a class="btn" href="#aggiungi">Annulla</a>`, 'aggiungi');

  loadPersone();
  const posto = $('#pos [data-p=posto]');
  posto.oninput = () => (posto.dataset.touched = '1');
  const picker = wirePicker($('#pos'), {}, suggestPosto);
  picker.init();
  let copertina = b.copertina_url || null;
  coverChooser($('#coverbox'), () => readBookFields($('#fields')), copertina, (u) => (copertina = u));

  $('#save').onclick = async () => {
    const f = readBookFields($('#fields'));
    if (!f.titolo) return toast('Il titolo è obbligatorio');
    $('#save').disabled = true;
    const row = { ...f, ...picker.read(), copertina_url: copertina };
    if (stickerId) row.id = stickerId;
    const { data, error } = await sb.from('books').insert(row).select('id').single();
    if (error) {
      $('#save').disabled = false;
      return toast(error.code === '23505' ? 'Questo adesivo è già collegato a un altro libro' : 'Errore: ' + error.message);
    }
    allBooks = null;
    viewAdded(data.id, f.titolo, picker.read(), !!stickerId);
  };
}

function viewAdded(id, titolo, pos, adesivoGiaScritto = false) {
  const url = tagUrl(id);
  const riga = `<b>${esc(id)}</b> · ${esc(titolo)} · ${esc(pos.location_id || '')}${pos.posto ? '-P' + pos.posto : ''}`;
  if (adesivoGiaScritto) {
    render(`
      <h1>Fatto!</h1>
      <p class="muted center">${esc(titolo)}</p>
      <div class="card center"><div class="muted small">Collegato all'adesivo</div><div class="num">${esc(id)}</div></div>
      <div class="card"><ol class="steps">
        <li>Prova: avvicina il telefono all'adesivo, deve aprirsi la scheda del libro.</li>
        <li>Sul registro, nella pagina del ripiano, scrivi: ${riga}</li>
      </ol></div>
      <a class="btn" href="#libro/${encodeURIComponent(id)}">Apri la scheda</a>
      <p class="muted small center">Per il prossimo libro: incolla un adesivo nuovo e toccalo col telefono.</p>`, 'aggiungi');
    return;
  }
  render(`
    <h1>Fatto!</h1>
    <p class="muted center">${esc(titolo)}</p>
    <div class="card center">
      <div class="muted small">Il numero di questa copia è</div>
      <div class="num">${esc(id)}</div>
    </div>
    <div class="card">
      <ol class="steps">
        <li>Incolla l'adesivo NFC nel risguardo interno e scrivi <b>${esc(id)}</b> a matita accanto.</li>
        <li>Tocca <b>Copia indirizzo</b>, apri <b>NFC Tools</b> → Scrivi → Aggiungi record → URL → incolla → OK → Scrivi, e avvicina il telefono all'adesivo.</li>
        <li>Prova: blocca e sblocca il telefono, avvicinalo all'adesivo e tocca la notifica. Deve aprirsi la scheda del libro.</li>
        <li>Sul registro, nella pagina del ripiano, scrivi: ${riga}</li>
      </ol>
      <div class="url">${esc(url)}</div>
      <button id="cp" class="primary">Copia indirizzo</button>
    </div>
    <a class="btn primary" href="#aggiungi">Aggiungi un altro libro</a>
    <a class="btn" href="#libro/${encodeURIComponent(id)}">Apri la scheda</a>`, 'aggiungi');
  $('#cp').onclick = () => copy(url);
}

// ---------------------------------------------------------------------
// Navigazione
// ---------------------------------------------------------------------
async function route() {
  await stopScanner();
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return viewLogin();
    await loadLocations();
    const h = decodeURIComponent(location.hash.slice(1));
    if (h.startsWith('libro/')) return await viewBook(h.slice(6));
    if (h === 'aggiungi') return viewAdd();
    if (h.startsWith('aggiungi/')) return viewAdd(h.slice(9));
    if (h.startsWith('cerca/')) return await viewSearch(h.slice(6));
    return await viewSearch();
  } catch (e) {
    console.error(e);
    render(`<h1>Qualcosa non va</h1><div class="card"><p class="err">${esc(e.message || e)}</p>
      <p class="muted small">Controlla la connessione e riprova. Se succede sempre, avvisa chi ha installato l'app.</p>
      <button onclick="location.reload()" class="primary">Riprova</button></div>`, 'cerca');
  }
}

// Adesivo NFC: ...?id=0412  →  #libro/0412 (così il link resta pulito)
const tagId = new URLSearchParams(location.search).get('id');
if (tagId) history.replaceState(null, '', `${location.pathname}#libro/${encodeURIComponent(tagId)}`);

window.addEventListener('hashchange', route);
route();
