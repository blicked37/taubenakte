'use strict';
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toLocaleDateString('sv');
const nowTime = () => new Date().toTimeString().slice(0, 5);
const fmtD = d => d ? new Date(d + 'T12:00').toLocaleDateString('de-DE') : '';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const VERSION = '8 (19.12.2026)';

const STATUS = { pflege: 'In Pflege', ausgewildert: 'Ausgewildert', vermittelt: 'Vermittelt', weitergegeben: 'Weitergegeben', verstorben: 'Verstorben', euthanasiert: 'Euthanasiert' };
const FINDINGS = ['Fäden/Schnüre am Fuß', 'Fußverletzung', 'Flügelverletzung', 'Knochenbruch', 'Kollision/Anprall', 'Katze/Greifvogel', 'Paramyxo (PMV)', 'Trichomonaden (Gelber Knopf)', 'Kokzidien', 'Würmer', 'Salmonellen', 'Unterernährt/geschwächt', 'Nestling/Jungvogel', 'Augenproblem', 'Milben/Gefieder', 'Vergiftungsverdacht'];
const SEX = ['unbekannt', 'Täuber', 'Täubin'];
const SPECIES = ['Stadttaube', 'Ringeltaube', 'Türkentaube', 'Brieftaube', 'Rassetaube', 'Sonstige'];
const speciesOf = c => c.species === 'Sonstige' ? (c.speciesOther ? c.speciesOther : 'Sonstige') : (c.species || '');
const AGE = ['unbekannt', 'Nestling', 'Ästling/Jungtaube', 'erwachsen'];

/* ================= Speicher (IndexedDB) ================= */
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('taubenakte', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('cases', { keyPath: 'id' }); d.createObjectStore('photos', { keyPath: 'id' }).createIndex('caseId', 'caseId'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, mode), s = t.objectStore(store); const out = fn(s); t.oncomplete = () => res(out?.result ?? out); t.onerror = () => rej(t.error); });
}
const allCases = () => tx('cases', 'readonly', s => s.getAll());
const saveCase = c => { c.updated = Date.now(); return tx('cases', 'readwrite', s => s.put(c)); };
const delCase = id => tx('cases', 'readwrite', s => s.delete(id));
const photosOf = caseId => tx('photos', 'readonly', s => s.index('caseId').getAll(caseId));
const allPhotos = () => tx('photos', 'readonly', s => s.getAll());
const savePhoto = p => tx('photos', 'readwrite', s => s.put(p));
const delPhoto = id => tx('photos', 'readwrite', s => s.delete(id));

let CASES = [];
async function load() { CASES = await allCases(); CASES.sort((a, b) => (b.admitted || '').localeCompare(a.admitted || '') || b.created - a.created); }
const settings = () => { try { return JSON.parse(localStorage.getItem('ta_settings') || '{}'); } catch { return {}; } };
function setSetting(k, v) { const s = settings(); s[k] = v; try { localStorage.setItem('ta_settings', JSON.stringify(s)); } catch {} }

function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => $('toast').hidden = true, 2500); }

/* ================= Ampel (Schwere des Falls) ================= */
const AMPEL = {
  gruen: { n: 'Grün', c: '#2f8f5b', r: 1, d: 'Kann zu Hause gepäppelt werden.' },
  gelb: { n: 'Gelb', c: '#d39a12', r: 2, d: 'Beobachten. Ohne Besserung nach der Beobachtungszeit zum Tierarzt – der entscheidet dann.' },
  rot: { n: 'Rot', c: '#c4473a', r: 3, d: 'Direkt zum Tierarzt. Weitere Behandlung nach tierärztlicher Entscheidung.' }
};
const addDays = (d, n) => new Date(new Date(d + 'T12:00').getTime() + n * 864e5).toLocaleDateString('sv');
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 864e5);
/* Krankheiten eines Falls: übernommene Behandlungspläne + Vorlagen, deren Befund angekreuzt ist */
function caseDiseases(c) {
  const ids = new Set(c.diseases || []);
  for (const d of P.diseases) if (d.finding && (c.findings || []).includes(d.finding)) ids.add(d.id);
  return P.diseases.filter(d => ids.has(d.id));
}
function ampelAuto(c) {
  let k = '', days = null; const src = [];
  for (const d of caseDiseases(c)) {
    if (!AMPEL[d.ampel]) continue;
    if (!k || AMPEL[d.ampel].r > AMPEL[k].r) k = d.ampel;
    if (d.ampel === 'gelb') { const t = parseInt(d.beobTage, 10) || 14; days = days == null ? t : Math.min(days, t); }
    src.push(d.name);
  }
  return { k, days: days ?? 14, src };
}
/* aktueller Stand: Farbe, Beobachtungszeit, ob der Tierarzt gefragt werden muss */
function ampelOf(c) {
  const auto = ampelAuto(c), k = c.ampel || auto.k;
  const days = c.ampel === 'gelb' ? (parseInt(c.ampelTage, 10) || auto.days) : auto.days;
  const out = { k, manual: !!c.ampel, src: auto.src, days, decided: !!(c.vetDecision?.date || c.vetDecision?.text), active: c.status === 'pflege' };
  if (k === 'gelb') {
    out.start = c.ampelStart || c.admitted || today(); out.end = addDays(out.start, out.days);
    out.dayN = Math.max(1, daysBetween(out.start, today()) + 1); out.left = daysBetween(today(), out.end); out.overdue = out.left < 0 || (out.left === 0);
  }
  out.needVet = out.active && !out.decided && (k === 'rot' || (k === 'gelb' && out.overdue));
  return out;
}
/* merkt sich, wann eine Gelb-Beobachtung beginnt */
function syncAmpel(c) {
  const k = c.ampel || ampelAuto(c).k;
  if (k === c.ampelKey) return false;
  const first = c.ampelKey === undefined;
  if (k === 'gelb') c.ampelStart = first ? (c.admitted || today()) : today();
  c.ampelKey = k; return true;
}
const ampelDot = (k, big) => k ? `<span class="adot${big ? ' big' : ''}" style="background:${AMPEL[k].c}" title="Ampel ${AMPEL[k].n}"></span>` : '';
function ampelBoxHTML(c) {
  const a = ampelOf(c);
  if (!a.k) return `<div class="ampel none"><b>Ampel: noch keine Farbe</b><span class="muted">Die Farbe kommt aus dem Befund: In den Vorlagen bei einer Krankheit „Ampel“ einstellen und hier den passenden Befund ankreuzen – oder unten im Befund selbst wählen.</span></div>`;
  const A = AMPEL[a.k];
  let info = '', acts = '';
  if (!a.active) info = `Fall abgeschlossen (${esc(STATUS[c.status])}).`;
  else if (a.decided) info = `<b>Tierarzt hat entschieden</b>${c.vetDecision.date ? ' am ' + esc(fmtD(c.vetDecision.date)) : ''}${c.vetDecision.text ? ': ' + esc(c.vetDecision.text) : ''}. Behandlung nach tierärztlicher Entscheidung.`;
  else if (a.k === 'rot') info = '<b>Zum Tierarzt!</b> Weitere Behandlung nach tierärztlicher Entscheidung.';
  else if (a.k === 'gelb') info = a.overdue ? `<b>Beobachtungszeit vorbei</b> (${a.days} Tage seit ${esc(fmtD(a.start))}). Gibt es eine Besserung? Sonst zum Tierarzt.` : `<b>Beobachtung: Tag ${a.dayN} von ${a.days}</b> – bis ${esc(fmtD(a.end))}. Ohne Besserung danach zum Tierarzt.`;
  else info = 'Pflege zu Hause.';
  if (a.active && !a.decided) {
    if (a.k === 'gelb') acts = `<button class="small" data-amp="better">✓ Besserung → Grün</button><button class="small danger" data-amp="vet">✗ Keine Besserung → Tierarzt</button>`;
    if (a.k === 'rot' || (a.k === 'gelb' && a.overdue)) acts += `<details class="vetd"><summary class="small">Tierarzt-Entscheidung eintragen</summary><div class="grid2" style="margin-top:8px"><label>Datum<input type="date" id="vdD" value="${today()}"></label><label>Entscheidung<input id="vdT" placeholder="z. B. Behandlung mit …, Kontrolle in 1 Woche"></label></div><div class="row"><button class="acc small" data-amp="decide">Speichern</button></div></details>`;
  }
  if (a.decided && a.active) acts = `<button class="small" data-amp="undecide">Entscheidung zurücknehmen</button>`;
  return `<div class="ampel" style="--ac:${A.c}">${ampelDot(a.k, 1)}<div><b>Ampel ${A.n}</b>${a.manual ? ' <span class="muted">(selbst gewählt)</span>' : a.src.length ? ' <span class="muted">wegen ' + esc(a.src.join(', ')) + '</span>' : ''}<div class="ainfo">${info}</div>${acts ? `<div class="row">${acts}</div>` : ''}</div></div>`;
}
function refreshAmpel(c) { const b = $('ampelBox'); if (b) b.innerHTML = ampelBoxHTML(c); }

/* ================= Medikamente: was ist heute fällig ================= */
function medActive(m, d = today()) { return (!m.start || m.start <= d) && (!m.end || m.end >= d); }
function dueToday() {
  const d = today(), out = [];
  for (const c of CASES) if (c.status === 'pflege') for (const m of c.meds || []) if (medActive(m, d)) for (const t of (m.times?.length ? m.times : ['–'])) out.push({ c, m, t, done: !!m.given?.[d + '|' + t] });
  return out.sort((a, b) => a.t.localeCompare(b.t));
}
async function toggleGiven(c, m, t, on) {
  const key = today() + '|' + t; m.given = m.given || {};
  if (on) m.given[key] = nowTime(); else delete m.given[key];
  await saveCase(c);
}

/* ================= Seiten ================= */
let cur = 'heute', openId = null;
function show(pg, fromHistory) {
  if (pg !== 'akte') freshId = null;
  if (!fromHistory && pg !== cur) try { history.pushState({ pg, id: openId }, ''); } catch {}
  cur = pg;
  for (const id of ['heute', 'akten', 'akte', 'vorlagen', 'daten']) $('pg-' + id).hidden = id !== pg;
  for (const b of document.querySelectorAll('nav.bottom button')) b.setAttribute('aria-pressed', b.dataset.pg === pg || (pg === 'akte' && b.dataset.pg === 'akten'));
  $('backBtn').hidden = pg !== 'akte';
  if (pg === 'heute') renderHeute();
  if (pg === 'akten') renderList();
  if (pg === 'daten') renderDaten();
  if (pg === 'vorlagen') renderVorlagen();
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll('nav.bottom button')) b.addEventListener('click', () => b.dataset.pg === 'neu' ? newCase() : show(b.dataset.pg));
$('backBtn').addEventListener('click', () => history.state?.pg === 'akte' ? history.back() : show('akten'));
try { history.replaceState({ root: 1 }, ''); history.pushState({ pg: 'heute' }, ''); } catch {}
let backAt = 0;
window.addEventListener('popstate', e => {
  const st = e.state || {};
  if (!$('zoom').hidden) { hideZoom(); try { history.pushState({ pg: cur, id: openId }, ''); } catch {} return; }
  if (!$('mapSheet').hidden) { closeMap(true); return; }
  if (st.root) { if (Date.now() - backAt < 2000) { history.back(); return; } backAt = Date.now(); try { history.pushState({ pg: cur, id: openId }, ''); } catch {} toast('Zum Schließen nochmal zurückwischen.'); return; }
  if (st.pg === 'akte' && st.id) { openCase(st.id, true); return; }
  if (st.pg) show(st.pg, true);
});

/* ---------- Heute ---------- */
function renderHeute() {
  const y = String(new Date().getFullYear());
  $('stPflege').textContent = CASES.filter(c => c.status === 'pflege').length;
  $('stYear').textContent = CASES.filter(c => (c.admitted || '').startsWith(y)).length;
  $('stOut').textContent = CASES.filter(c => c.status === 'ausgewildert' || c.status === 'vermittelt').length;
  $('todayDate').textContent = new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
  const due = dueToday();
  $('stDue').textContent = due.filter(x => !x.done).length;
  $('dueList').innerHTML = due.length ? due.map((x, i) => `<label class="dueItem${x.done ? ' done' : ''}"><input type="checkbox" data-due="${i}" ${x.done ? 'checked' : ''}>
      <span><b>${esc(x.m.name)}</b> ${esc(x.m.dose || '')}<small>${esc(x.c.name || 'ohne Namen')} · ${esc(x.c.nr)}${x.m.note ? ' · ' + esc(x.m.note) : ''}${x.done ? ' · gegeben ' + esc(x.m.given[today() + '|' + x.t]) : ''}</small></span>
      <span class="badge${x.done ? '' : ' due'}">${esc(x.t)}</span></label>`).join('')
    : '<p class="muted">Heute ist nichts fällig. Medikamente trägst du in der Akte einer Taube ein.</p>';
  dueCache = due;
  const amp = CASES.filter(c => c.status === 'pflege').map(c => ({ c, a: ampelOf(c) })).filter(x => x.a.k === 'rot' || x.a.k === 'gelb');
  const vet = amp.filter(x => x.a.needVet), obs = amp.filter(x => !x.a.needVet && x.a.k === 'gelb' && !x.a.decided);
  $('stVet').textContent = vet.length;
  $('ampelToday').innerHTML = (vet.length ? '<h4>Tierarzt-Meinung einholen</h4>' + vet.map(x => `<button class="arow" data-open="${esc(x.c.id)}">${ampelDot(x.a.k)}<span><b>${esc(x.c.name || 'ohne Namen')}</b> <span class="muted">${esc(x.c.nr)}</span><small>${x.a.k === 'rot' ? 'Rot – direkt zum Tierarzt' : 'Gelb – Beobachtung seit ' + esc(fmtD(x.a.start)) + ' vorbei'}</small></span></button>`).join('') : '')
    + (obs.length ? '<h4>In Beobachtung</h4>' + obs.map(x => `<button class="arow" data-open="${esc(x.c.id)}">${ampelDot('gelb')}<span><b>${esc(x.c.name || 'ohne Namen')}</b> <span class="muted">${esc(x.c.nr)}</span><small>Tag ${x.a.dayN} von ${x.a.days} · noch ${x.a.left} Tag${x.a.left === 1 ? '' : 'e'}</small></span></button>`).join('') : '')
    || '<p class="muted">Keine roten oder gelben Fälle in Pflege.</p>';
  const rec = CASES.slice().sort((a, b) => b.updated - a.updated).slice(0, 5);
  $('recent').innerHTML = rec.length ? rec.map(caseRow).join('') : '<div class="empty">Noch keine Akten. Unten auf „Neuer Fall“ tippen.</div>';
  thumbs($('recent'));
}
let dueCache = [];
$('dueList').addEventListener('change', async e => { const i = e.target.dataset.due; if (i == null) return; const x = dueCache[+i]; await toggleGiven(x.c, x.m, x.t, e.target.checked); renderHeute(); });

/* ---------- Aktenliste ---------- */
let statusFilter = 'pflege';
$('statusF').innerHTML = [['pflege', 'In Pflege'], ['', 'Alle'], ...Object.entries(STATUS).filter(([k]) => k !== 'pflege')].map(([k, v]) => `<button data-s="${k}" aria-pressed="${k === 'pflege'}">${v}</button>`).join('');
$('statusF').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; statusFilter = b.dataset.s; for (const x of $('statusF').children) x.setAttribute('aria-pressed', x === b); renderList(); });
$('q').addEventListener('input', () => renderList());
$('sortF').addEventListener('change', () => renderList());
$('qReset').addEventListener('click', () => { $('q').value = ''; renderList(); });
function caseRow(c) {
  const due = (c.meds || []).some(m => medActive(m) && (m.times?.length ? m.times : ['–']).some(t => !m.given?.[today() + '|' + t])) && c.status === 'pflege';
  const last = (c.weights || []).slice().sort((a, b) => a.d.localeCompare(b.d)).pop();
  const a = ampelOf(c);
  return `<button class="case${a.k ? ' amp' : ''}" data-open="${esc(c.id)}" style="${a.k ? '--ac:' + AMPEL[a.k].c : ''}"><span class="ph" data-thumb="${esc(c.id)}">🕊</span>
    <span><b>${esc(c.name || 'ohne Namen')}</b> <span class="muted">${esc(c.nr)}</span>
      <small>${esc([fmtD(c.admitted), speciesOf(c), c.foundPlace].filter(Boolean).join(' · '))}</small>
      <small>${esc((c.findings || []).slice(0, 3).join(', ') || c.findingsText || '')}${last ? ' · ' + esc(last.g) + ' g' : ''}</small></span>
    <span style="display:grid;gap:4px;justify-items:end"><span class="badge b-${esc(c.status)}">${esc(STATUS[c.status] || c.status)}</span>${due ? '<span class="badge due">Medis offen</span>' : ''}${a.needVet ? '<span class="badge vet">Tierarzt!</span>' : a.k === 'gelb' && a.active && !a.decided ? `<span class="badge obs">Tag ${a.dayN}/${a.days}</span>` : ''}</span></button>`;
}
function renderList() {
  const q = $('q').value.trim().toLowerCase();
  let list = CASES.filter(c => (!statusFilter || c.status === statusFilter) && (!q || [c.name, c.nr, speciesOf(c), c.ring, c.foundPlace, c.findingsText, (c.findings || []).join(' '), c.color, c.finder?.name].join(' ').toLowerCase().includes(q)));
  const so = $('sortF').value;
  list.sort(so === 'old' ? (a, b) => (a.admitted || '').localeCompare(b.admitted || '') : so === 'name' ? (a, b) => (a.name || '').localeCompare(b.name || '', 'de') : so === 'nr' ? (a, b) => a.nr.localeCompare(b.nr, 'de', { numeric: true }) : (a, b) => (b.admitted || '').localeCompare(a.admitted || '') || b.created - a.created);
  $('cnt').textContent = list.length + ' Akte' + (list.length === 1 ? '' : 'n');
  $('caseList').innerHTML = list.map(caseRow).join('') || `<div class="empty">${CASES.length ? 'Keine Akte passt.' : 'Noch keine Akten. Unten auf „Neuer Fall“ tippen.'}</div>`;
  thumbs($('caseList'));
}
for (const id of ['caseList', 'recent', 'ampelToday']) $(id).addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) openCase(b.dataset.open); });
const urls = new Map();
const isVid = p => p.kind === 'video' || String(p.blob?.type || '').startsWith('video/');
const mb = n => (n / 1048576).toLocaleString('de-DE', { maximumFractionDigits: n < 10485760 ? 1 : 0 }) + ' MB';
const mediaThumb = p => isVid(p)
  ? `<span class="lm vid"><video src="${blobUrl(p)}#t=0.1" preload="metadata" muted playsinline data-zoomv="${esc(p.id)}"></video><span class="play" aria-hidden="true">▶</span></span>`
  : `<span class="lm"><img src="${blobUrl(p)}" alt="Foto vom ${esc(fmtD(p.date))}" data-zoom="1"></span>`;
const ATTACH = `<span class="attach"><button class="small" data-att="photo" aria-label="Foto aufnehmen">📷</button><button class="small" data-att="video" aria-label="Video aufnehmen">🎥</button><button class="small" data-att="lib" aria-label="Aus Galerie anhängen">🖼</button></span>`;
const logDraft = {}, logPending = {};
function coverOf(c, photos) { const imgs = photos.filter(p => !isVid(p)); return imgs.find(p => p.id === c.cover) || imgs[0] || null; }
let coverNext = false;
async function openCoverSheet(c) {
  const photos = (await photosOf(c.id)).filter(p => !isVid(p)).sort((a, b) => a.created - b.created);
  if (!photos.length) { coverNext = true; $('photoIn').click(); return; }
  const cur = coverOf(c, photos);
  const sh = document.createElement('div'); sh.className = 'sheet'; sh.id = 'coverSheet';
  sh.innerHTML = `<div class="sheetbox" role="dialog" aria-label="Profilbild wählen"><h3>Profilbild wählen</h3>
    <div class="photos">${photos.map(p => `<figure><img src="${blobUrl(p)}" alt="Foto vom ${esc(fmtD(p.date))}" data-pick="${esc(p.id)}" class="${cur?.id === p.id ? 'picked' : ''}"><figcaption>${esc(fmtD(p.date))}${cur?.id === p.id ? ' · aktuell' : ''}</figcaption></figure>`).join('')}</div>
    <div class="row" style="margin-top:12px"><button class="acc" id="coverNew">📷 Neues Foto aufnehmen</button><button class="acc" id="coverLib">🖼 Aus Galerie</button><button id="coverClose">Abbrechen</button></div></div>`;
  document.body.appendChild(sh);
  const close = () => sh.remove();
  sh.addEventListener('click', async e => {
    if (e.target === sh || e.target.id === 'coverClose') return close();
    if (e.target.id === 'coverNew') { close(); coverNext = true; $('photoIn').click(); return; }
    if (e.target.id === 'coverLib') { close(); coverNext = true; $('photoLib').click(); return; }
    const id = e.target.dataset.pick; if (!id) return;
    c.cover = id; await saveCase(c); await load(); close(); renderCase(c); toast('Profilbild geändert.');
  });
}
async function thumbs(root) {
  for (const el of root.querySelectorAll('[data-thumb]')) {
    const ph = coverOf(CASES.find(x => x.id === el.dataset.thumb) || {}, (await photosOf(el.dataset.thumb)).sort((a, b) => a.created - b.created));
    if (ph) { el.style.backgroundImage = `url(${blobUrl(ph)})`; el.textContent = ''; }
  }
}
function blobUrl(p) { if (!urls.has(p.id)) urls.set(p.id, URL.createObjectURL(p.blob)); return urls.get(p.id); }

/* ---------- Neuer Fall ---------- */
async function newCase() {
  const y = new Date().getFullYear(), pre = (settings().prefix || '').trim();
  const nums = CASES.filter(c => (c.nr || '').includes(y + '-')).map(c => parseInt(c.nr.split('-').pop(), 10) || 0);
  const c = { id: uid(), nr: (pre ? pre + '-' : '') + y + '-' + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0'), name: '', ring: '', sex: 'unbekannt', age: 'unbekannt', color: '',
    admitted: today(), admittedTime: nowTime(), foundPlace: '', foundLat: null, foundLon: null, foundCircumstances: '', finder: { name: '', phone: '', mail: '', note: '' },
    findings: [], findingsText: '', vet: { name: '', date: '', diagnosis: '' }, status: 'pflege', outDate: '', outNote: '', notes: '', weights: [], meds: [], log: [], created: Date.now() };
  freshId = c.id;
  await saveCase(c); await load();
  openCase(c.id);
  toast('Neue Akte ' + c.nr + ' angelegt.');
}

/* ================= Akte ================= */
async function openCase(id, fromHistory) {
  if (!fromHistory) { if (freshId !== id) freshId = null; delete secState[id]; }
  openId = id;
  const c = CASES.find(x => x.id === id); if (!c) return show('akten');
  if (!fromHistory) try { history.pushState({ pg: 'akte', id }, ''); } catch {}
  cur = 'akte';
  for (const p of ['heute', 'akten', 'akte', 'vorlagen', 'daten']) $('pg-' + p).hidden = p !== 'akte';
  for (const b of document.querySelectorAll('nav.bottom button')) b.setAttribute('aria-pressed', b.dataset.pg === 'akten');
  $('backBtn').hidden = false;
  await renderCase(c);
  window.scrollTo(0, 0);
}
/* ================= Übergabe & Sperre ================= */
const LOCK_FIELDS = ['name', 'nr', 'ring', 'color', 'sex', 'age', 'species', 'speciesOther', 'admitted', 'admittedTime', 'foundPlace', 'foundCircumstances', 'finder.name', 'finder.phone', 'finder.mail', 'finder.note', 'findingsText', 'vet.name', 'vet.date', 'vet.diagnosis', 'notes'];
const isLocked = (c, path) => !!c?.locked?.fields?.includes(path);
const me = () => (settings().person || settings().org || '').trim();
const lockTag = by => `<span class="lockt" title="Von der vorherigen Pflegestelle – nicht änderbar">🔒${by ? ' ' + esc(by) : ''}</span>`;
const byWho = x => x.lock ? lockTag(x.lock) : '';
const inpL = (path, label, extra) => `<label${extra}>${label} 🔒<input type="text" value="${esc(get(curCase, path))}" readonly class="lockedf" title="Von der vorherigen Pflegestelle übernommen – nicht änderbar"></label>`;
const inp = (path, label, type = 'text', extra = '') => isLocked(curCase, path) ? inpL(path, label, extra) : `<label${extra}>${label}<input data-f="${path}" type="${type}" value="${esc(get(curCase, path))}"></label>`;
const area = (path, label, extra = '') => isLocked(curCase, path) ? `<label${extra}>${label} 🔒<textarea readonly class="lockedf">${esc(get(curCase, path))}</textarea></label>` : `<label${extra}>${label}<textarea data-f="${path}">${esc(get(curCase, path))}</textarea></label>`;
const sel = (path, label, opts, extra = '') => isLocked(curCase, path) ? inpL(path, label, extra) : `<label${extra}>${label}<select data-f="${path}">${opts.map(([v, t]) => `<option value="${esc(v)}"${get(curCase, path) === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
function get(o, path) { return path.split('.').reduce((a, k) => a?.[k], o) ?? ''; }
function set(o, path, v) { const ks = path.split('.'), last = ks.pop(); const t = ks.reduce((a, k) => a[k] = a[k] || {}, o); t[last] = v; }
let curCase = null;

/* Abschnitte der Akte: neue Akte alles offen, später nur Behandlung und Tagebuch */
const secState = {}; let freshId = null;
const SEC_DEFAULT = ['meds', 'log'];
const secOrder = c => c.id === freshId ? ['taube', 'fund', 'finder', 'befund', 'meds', 'gewicht', 'log', 'fotos', 'status', 'export'] : ['meds', 'log', 'gewicht', 'befund', 'taube', 'fund', 'finder', 'fotos', 'status', 'export'];
function secO(c, k) { const st = secState[c.id]?.[k]; const open = st ?? (c.id === freshId || SEC_DEFAULT.includes(k)); return open ? ' open' : ''; }
function secHint(c, k, ws, photos) {
  const sex = c.sex && c.sex !== 'unbekannt' ? c.sex : '';
  switch (k) {
    case 'taube': return [speciesOf(c), c.ring, sex, c.color].filter(Boolean).join(' · ');
    case 'fund': return [fmtD(c.admitted), c.foundPlace].filter(Boolean).join(' · ');
    case 'finder': return c.finder?.name || '';
    case 'befund': return (c.findings || []).join(', ') || c.vet?.diagnosis || '';
    case 'meds': { const n = (c.meds || []).filter(m => medActive(m)).length; return n ? n + ' laufend' : ''; }
    case 'gewicht': return ws.length ? ws[ws.length - 1].g + ' g am ' + fmtD(ws[ws.length - 1].d) : '';
    case 'log': return (c.log || []).length ? (c.log.length + ' Einträge') : '';
    case 'fotos': { const v = photos.filter(isVid).length, f = photos.length - v; return [f ? f + ' Foto' + (f > 1 ? 's' : '') : '', v ? v + ' Video' + (v > 1 ? 's' : '') : ''].filter(Boolean).join(', '); }
    case 'status': return STATUS[c.status] || '';
    default: return '';
  }
}
async function renderCase(c) {
  curCase = c;
  if (syncAmpel(c)) saveCase(c);
  const photos = (await photosOf(c.id)).sort((a, b) => a.created - b.created);
  const cover = coverOf(c, photos);
  const ws = (c.weights || []).slice().sort((a, b) => a.d.localeCompare(b.d) || (a.t || '').localeCompare(b.t || ''));
  const map = c.foundLat != null ? `https://www.openstreetmap.org/?mlat=${c.foundLat}&mlon=${c.foundLon}#map=17/${c.foundLat}/${c.foundLon}` : '';
  const SECS = {
    meds: `  <details class="box sec" data-sec="meds"${secO(c,'meds')}><summary><h3>Medikamente & Behandlung<small class="muted sechint">${secHint(c,'meds',ws,photos)}</small></h3></summary>
    <div class="list">${(c.meds || []).map(m => medHTML(m)).join('') || '<p class="muted">Noch keine Medikamente eingetragen.</p>'}</div>
    <details style="margin-top:10px"><summary style="cursor:pointer;font-weight:700">+ Medikament / Behandlung hinzufügen</summary>
      <label style="margin-top:10px">Aus Vorlage übernehmen<select id="mPreset"><option value="">– eigene Eingabe –</option>${P.meds.slice().sort((a, b) => a.name.localeCompare(b.name, 'de')).map(m => `<option value="${esc(m.id)}">${esc(m.name)}${m.rx ? ' (Rx)' : ''}</option>`).join('')}</select></label>
      <div id="mInfo" class="medinfo" hidden></div>
      <div class="grid2" style="margin-top:10px">
        <label>Medikament / Behandlung<input id="mName" placeholder="z. B. Baytril, Wundsalbe, Augentropfen"></label>
        <label>Dosis / Menge<input id="mDose" placeholder="z. B. 0,1 ml oral"></label>
        <label>Uhrzeiten (Komma getrennt)<input id="mTimes" placeholder="z. B. 08:00, 20:00" value="08:00, 20:00"></label>
        <label>Beginn<input id="mStart" type="date" value="${today()}"></label>
        <label>Dauer in Tagen (leer = ohne Ende)<input id="mDays" type="number" min="1" inputmode="numeric" placeholder="z. B. 7"></label>
        <label>Hinweis<input id="mNote" placeholder="z. B. mit Futter"></label>
      </div><div class="row"><button class="acc" id="mAdd">Hinzufügen</button></div></details></details>`,
    log: `  <details class="box sec" data-sec="log"${secO(c,'log')}><summary><h3>Verlauf / Tagebuch<small class="muted sechint">${secHint(c,'log',ws,photos)}</small></h3></summary>
    <div class="row"><textarea id="lT" placeholder="Was ist heute passiert? z. B. frisst selbstständig, Kot normal" style="flex:1 1 100%">${esc(logDraft[c.id] || '')}</textarea>
      ${(() => { const pid = logPending[c.id], pm = pid ? photos.filter(p => p.logId === pid) : []; return pm.length ? `<div class="lmedia" style="flex:1 1 100%">${pm.map(mediaThumb).join('')}<span class="muted">wird an den Eintrag gehängt</span></div>` : ''; })()}
      <span class="muted" style="font-size:13px">Anhängen:</span><span data-logatt="new">${ATTACH}</span>
      <input id="lD" type="date" value="${today()}" style="flex:1 1 9em"><button class="acc" id="lAdd">Eintragen</button></div>
    <div class="list">${(c.log || []).slice().sort((a, b) => b.d.localeCompare(a.d) || b.created - a.created).map(l => { const lm = photos.filter(p => p.logId === l.id); return `<div class="li${l.lock ? ' locked' : ''}"><span><small>${esc(fmtD(l.d))}${l.by && !l.lock ? ' · ' + esc(l.by) : ''} ${byWho(l)}</small><br>${esc(l.t).replace(/\n/g, '<br>')}${lm.length ? `<div class="lmedia">${lm.map(mediaThumb).join('')}</div>` : ''}</span><span class="lact"><span data-logatt="${esc(l.id)}"><button class="x" data-attmenu="1" aria-label="Foto oder Video anhängen">📎</button></span>${l.lock ? '' : `<button class="x" data-dl="${esc(l.id)}" aria-label="Eintrag löschen">✕</button>`}</span></div>`; }).join('')}</div></details>`,
    gewicht: `  <details class="box sec" data-sec="gewicht"${secO(c,'gewicht')}><summary><h3>Gewicht <span class="muted">${ws.length ? ws.length + ' Messungen' : ''}</span><small class="muted sechint">${secHint(c,'gewicht',ws,photos)}</small></h3></summary>
    ${ws.length > 1 ? chartSVG(ws) : ''}
    <div class="row"><input id="wG" type="number" inputmode="decimal" min="1" placeholder="Gewicht in g" style="flex:1 1 8em"><input id="wD" type="date" value="${today()}" style="flex:1 1 9em"><button class="acc" id="wAdd">Eintragen</button></div>
    <div class="list">${ws.slice().reverse().map(w => `<div class="li${w.lock ? ' locked' : ''}"><span><b>${esc(w.g)} g</b> <small>${esc(fmtD(w.d))}${w.t ? ' ' + esc(w.t) : ''} ${byWho(w)}</small></span>${w.lock ? '<span></span>' : `<button class="x" data-dw="${esc(w.id)}" aria-label="Messung löschen">✕</button>`}</div>`).join('')}</div></details>`,
    befund: `  <details class="box sec" data-sec="befund"${secO(c,'befund')}><summary><h3>Befund bei Aufnahme<small class="muted sechint">${secHint(c,'befund',ws,photos)}</small></h3></summary>
    <div class="row" style="margin:0 0 12px"><select id="dPreset" style="flex:1 1 14em"><option value="">Behandlungsplan nach Krankheit …</option>${P.diseases.slice().sort((a, b) => a.name.localeCompare(b.name, 'de')).map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select><button class="acc" id="dApply">Übernehmen</button></div>
    <div id="dInfo" class="medinfo" hidden></div>
    <div class="grid2" style="margin-bottom:12px"><label>Ampel des Falls<select id="ampSel"><option value=""${c.ampel ? '' : ' selected'}>automatisch aus Befund${ampelAuto(c).k ? ' (' + AMPEL[ampelAuto(c).k].n + ')' : ''}</option>${Object.entries(AMPEL).map(([k, x]) => `<option value="${k}"${c.ampel === k ? ' selected' : ''}>${x.n} – ${k === 'gruen' ? 'zu Hause päppeln' : k === 'gelb' ? 'beobachten' : 'direkt zum Tierarzt'}</option>`).join('')}</select></label>
      ${c.ampel === 'gelb' ? `<label>Beobachtungszeit in Tagen<input id="ampDays" type="number" min="1" inputmode="numeric" value="${esc(c.ampelTage || ampelAuto(c).days)}"></label>` : ''}</div>
    <div class="chips" id="chips">${FINDINGS.map(f => { const lk = (c.locked?.findings || []).includes(f); return `<label${lk ? ' class="lockedc" title="Von der vorherigen Pflegestelle – nicht änderbar"' : ''}><input type="checkbox" value="${esc(f)}" ${(c.findings || []).includes(f) ? 'checked' : ''}${lk ? ' disabled' : ''}>${esc(f)}${lk ? ' 🔒' : ''}</label>`; }).join('')}</div>
    <div class="grid2" style="margin-top:10px">${area('findingsText', 'Befund ausführlich', ' class="wide"')}
      ${inp('vet.name', 'Tierarzt / Praxis')}${inp('vet.date', 'Tierarzttermin', 'date')}
      ${area('vet.diagnosis', 'Diagnose / Tierarzt-Befund', ' class="wide"')}</div></details>`,
    taube: `  <details class="box sec" data-sec="taube"${secO(c,'taube')}><summary><h3>Taube<small class="muted sechint">${secHint(c,'taube',ws,photos)}</small></h3></summary>
    <div class="flabel muted" style="font-size:13px;margin-bottom:6px">Art</div>
    <div class="chips" id="species">${SPECIES.map(s => `<label><input type="radio" name="species" value="${esc(s)}" ${c.species === s ? 'checked' : ''}${isLocked(c, 'species') ? ' disabled' : ''}>${esc(s)}</label>`).join('')}${isLocked(c, 'species') ? ' 🔒' : ''}</div>
    ${c.species === 'Sonstige' ? `<div class="grid2" style="margin-top:8px">${inp('speciesOther', 'Welche Art?', 'text', ' class="wide"')}</div>` : ''}
    <div class="grid2" style="margin-top:12px">
    ${inp('name', 'Name / Rufname')}${inp('nr', 'Fallnummer')}
    ${inp('ring', 'Ringnummer')}${inp('color', 'Farbe / Merkmale')}
    ${sel('sex', 'Geschlecht', SEX.map(x => [x, x]))}${sel('age', 'Alter', AGE.map(x => [x, x]))}
  </div></details>`,
    fund: `  <details class="box sec" data-sec="fund"${secO(c,'fund')}><summary><h3>Fund<small class="muted sechint">${secHint(c,'fund',ws,photos)}</small></h3></summary><div class="grid2">
    ${inp('admitted', 'Aufnahmedatum', 'date')}${inp('admittedTime', 'Uhrzeit', 'time')}
    ${inp('foundPlace', 'Fundort (Adresse/Beschreibung)', 'text', ' class="wide"')}
    ${area('foundCircumstances', 'Fundumstände', ' class="wide"')}
  </div>
  ${isLocked(c, 'foundPlace') ? '' : '<div class="row"><button class="acc" id="btnMap">🗺 Auf der Karte setzen</button><button id="btnGeo">📍 Aktueller Standort</button></div>'}
  ${map ? `<div class="row"><a href="${esc(map)}" target="_blank" rel="noopener">OpenStreetMap ↗</a><a href="https://www.google.com/maps/search/?api=1&amp;query=${c.foundLat},${c.foundLon}" target="_blank" rel="noopener">In Google Maps öffnen ↗</a><span class="muted">${c.foundLat}, ${c.foundLon}</span></div>` : ''}</details>`,
    finder: `  <details class="box sec" data-sec="finder"${secO(c,'finder')}><summary><h3>Finder / Abgabe durch<small class="muted sechint">${secHint(c,'finder',ws,photos)}</small></h3></summary><div class="grid2">
    ${inp('finder.name', 'Name')}${inp('finder.phone', 'Telefon', 'tel')}
    ${inp('finder.mail', 'E-Mail', 'email')}${inp('finder.note', 'Notiz (z. B. möchte Rückmeldung)')}
  </div>${c.finder?.phone ? `<p class="muted">Anrufen: <a href="tel:${esc(c.finder.phone.replace(/[^\d+]/g, ''))}">${esc(c.finder.phone)}</a></p>` : ''}</details>`,
    fotos: `  <details class="box sec" data-sec="fotos"${secO(c,'fotos')}><summary><h3>Fotos & Videos <span class="muted">${photos.length || ''}</span><small class="muted sechint">${secHint(c,'fotos',ws,photos)}</small></h3></summary>
    <div class="row"><button class="acc" id="pAdd">📷 Foto aufnehmen</button><button class="acc" id="vAdd">🎥 Video aufnehmen</button><button class="acc" id="pLib">🖼 Aus Galerie wählen</button></div>
    <p class="muted" style="margin:6px 0 0">Tipp: Kurze Videos (10–30 Sekunden) reichen, um Bewegungen wie Kopfverdrehen oder Kreiseln festzuhalten – lange Videos brauchen viel Speicher.</p>
    <div class="photos">${photos.map(p => isVid(p)
      ? `<figure class="vid"><video src="${blobUrl(p)}#t=0.1" preload="metadata" muted playsinline data-zoomv="${esc(p.id)}"></video><span class="play" aria-hidden="true">▶</span><figcaption>${esc(fmtD(p.date))}${p.blob?.size ? ' · ' + mb(p.blob.size) : ''}${p.logId ? ' · 📝' : ''}${p.lock ? ' · 🔒' : ''}</figcaption>${p.lock ? '' : `<button data-dp="${esc(p.id)}" aria-label="Video löschen">✕</button>`}</figure>`
      : `<figure><img src="${blobUrl(p)}" alt="Foto vom ${esc(fmtD(p.date))}" data-zoom="1"><figcaption>${esc(fmtD(p.date))}${p.logId ? ' · 📝' : ''}${p.lock ? ' · 🔒' : ''}</figcaption>${p.lock ? '' : `<button data-dp="${esc(p.id)}" aria-label="Foto löschen">✕</button>`}<button class="star${cover?.id === p.id ? ' on' : ''}" data-cover="${esc(p.id)}" aria-label="Als Profilbild verwenden">${cover?.id === p.id ? '★' : '☆'}</button></figure>`).join('')}</div></details>`,
    status: `  <details class="box sec" data-sec="status"${secO(c,'status')}><summary><h3>Status & Ausgang<small class="muted sechint">${secHint(c,'status',ws,photos)}</small></h3></summary><div class="grid2">
    ${sel('status', 'Status', Object.entries(STATUS))}${inp('outDate', 'Datum (Auswilderung, Vermittlung, Tod …)', 'date')}
    ${area('outNote', 'Wohin / Bemerkung', ' class="wide"')}${area('notes', 'Weitere Notizen', ' class="wide"')}</div>
    ${custodyHTML(c)}</details>`,
    export: `  <details class="box sec" data-sec="export"${secO(c,'export')}><summary><h3>Fallakte exportieren<small class="muted sechint">${secHint(c,'export',ws,photos)}</small></h3></summary>
    <label style="flex-direction:row;display:flex;gap:8px;align-items:center;color:var(--ink);font-size:15px"><input type="checkbox" id="exFinder" style="width:22px;min-height:22px"> Finder-Kontakt mit exportieren</label>
    ${photos.some(isVid) ? `<label style="flex-direction:row;display:flex;gap:8px;align-items:center;color:var(--ink);font-size:15px;margin-top:6px"><input type="checkbox" id="exVideos" style="width:22px;min-height:22px"> Videos in die HTML-Datei packen (${mb(photos.filter(isVid).reduce((s, p) => s + (p.blob?.size || 0), 0))} – Datei wird entsprechend groß)</label>` : ''}
    <div class="row"><button class="go" id="exPrint">Drucken / als PDF speichern</button><button id="exFile">Als Datei speichern (HTML)</button></div>
    <p class="muted">„Als PDF speichern“ wählst du im Druckdialog als Drucker. Die HTML-Datei kannst du per Mail oder Messenger verschicken – sie öffnet sich in jedem Browser, mit Fotos.</p>
    <h3 style="margin-top:16px">Akte an andere Pflegestelle übergeben</h3>
    <p class="muted">Erzeugt eine Datei, die die neue Pflegestelle unter „Daten → Akte empfangen“ in ihre Taubenakte lädt. Alles, was bis jetzt eingetragen ist, ist dort gesperrt 🔒 und kann nicht geändert oder gelöscht werden – nur ergänzt.</p>
    <div class="row"><button class="acc" id="btnHand">📤 Akte übergeben</button></div></details>`
  };
  $('pg-akte').innerHTML = `
  <div class="box${ampelOf(c).k ? ' amptop' : ''}" style="display:grid;grid-template-columns:84px minmax(0,1fr);gap:14px;align-items:center;${ampelOf(c).k ? '--ac:' + AMPEL[ampelOf(c).k].c : ''}">
    <button id="coverBtn" class="coverbtn" aria-label="Profilbild wählen"><span class="ph" style="width:84px;height:84px;border-radius:14px;background:var(--field) center/cover no-repeat;display:grid;place-items:center;font-size:36px;${cover ? `background-image:url(${blobUrl(cover)})` : ''}">${cover ? '' : '🕊'}</span><span class="coveredit" aria-hidden="true">✎</span></button>
    <div><h2 style="font-size:24px">${esc(c.name || 'ohne Namen')}</h2><div class="muted">${esc(c.nr)} · aufgenommen ${esc(fmtD(c.admitted))}</div>
      ${c.locked ? `<div class="muted" style="font-size:13px">🔒 übernommen${c.locked.by ? ' von ' + esc(c.locked.by) : ''}${c.locked.at ? ' am ' + esc(fmtD(c.locked.at)) : ''}${c.custody?.[0]?.by && c.custody[0].by !== c.locked.by ? ' · angelegt von ' + esc(c.custody[0].by) : ''}</div>` : ''}
      <div class="row" style="margin-top:6px"><span class="badge b-${esc(c.status)}">${esc(STATUS[c.status])}</span>${ws.length ? `<span class="badge">${esc(ws[ws.length - 1].g)} g</span>` : ''}</div></div>
  </div>
  <div class="box" id="ampelBox">${ampelBoxHTML(c)}</div>
  <div class="row" style="justify-content:flex-end;margin:8px 0 -4px"><button id="allOpen" class="small">Alle Abschnitte auf/zu</button></div>

${secOrder(c).map(k => SECS[k]).join('')}

  <div class="row" style="margin:18px 0 10px">${c.locked ? '<p class="muted">🔒 Übernommene Akte – sie kann nicht gelöscht werden, damit die Daten der vorherigen Pflegestellen erhalten bleiben.</p>' : '<button class="danger" id="btnDel">Akte löschen</button>'}</div>`;
}
function medHTML(m) {
  const d = today(), act = medActive(m, d), times = m.times?.length ? m.times : ['–'], lk = !!m.lock;
  const total = Object.keys(m.given || {}).length;
  return `<div class="li" style="display:block"><div style="display:flex;justify-content:space-between;gap:8px"><span style="flex:1;min-width:0"><b>${esc(m.name)}</b>${m.rx ? ' <span class="badge rx">Rx</span>' : ''}<br>
    ${lk ? `<span class="lockedv">${esc(m.dose || 'ohne Dosisangabe')}</span> ${lockTag(m.lock)}` : `<input data-mdose="${esc(m.id)}" value="${esc(m.dose || '')}" placeholder="Dosis eintragen (nach Tierarzt)" style="min-height:36px;margin:4px 0;width:100%;max-width:22em${m.dose ? '' : ';border-color:var(--hot)'}" aria-label="Dosis">`}<br>
    <small>${esc(m.start ? 'ab ' + fmtD(m.start) : '')}${m.end ? ' bis ' + esc(fmtD(m.end)) : ' · ohne Ende'}${m.note ? ' · ' + esc(m.note) : ''} · ${total}× gegeben</small></span>
    <span>${lk && m.end ? '' : `<button class="x" data-endm="${esc(m.id)}">${m.end && m.end < d ? '' : 'beenden'}</button>`}${lk ? '' : `<button class="x" data-dm="${esc(m.id)}" aria-label="löschen">✕</button>`}</span></div>
    ${act ? `<div class="row" style="margin-top:6px">${times.map(t => `<label style="display:inline-flex;flex-direction:row;align-items:center;gap:6px;background:var(--field);border-radius:999px;padding:6px 12px;color:var(--ink);font-size:14px"><input type="checkbox" data-give="${esc(m.id)}|${esc(t)}" ${m.given?.[d + '|' + t] ? 'checked' : ''} style="width:20px;min-height:20px">heute ${esc(t)}</label>`).join('')}</div>` : `<small class="muted">${m.start > d ? 'beginnt später' : 'beendet'}</small>`}</div>`;
}
function chartSVG(ws) {
  const W = 600, H = 180, P = 30, ts = ws.map(w => new Date(w.d + 'T' + (w.t || '12:00')).getTime()), gs = ws.map(w => +w.g);
  const t0 = Math.min(...ts), t1 = Math.max(...ts), g0 = Math.min(...gs) - 10, g1 = Math.max(...gs) + 10;
  const X = t => P + (t1 > t0 ? (t - t0) / (t1 - t0) : .5) * (W - 2 * P), Y = g => H - P + 10 - (g - g0) / (g1 - g0) * (H - 2 * P);
  const pts = ws.map((w, i) => [X(ts[i]), Y(gs[i])]);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Gewichtsverlauf">
    <line x1="${P}" y1="${H - P + 10}" x2="${W - P}" y2="${H - P + 10}" stroke="currentColor" opacity=".15"/>
    <polyline fill="none" stroke="#2f8f83" stroke-width="3" points="${pts.map(p => p.join(',')).join(' ')}"/>
    ${pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="#2f8f83"/>`).join('')}
    <text x="${P}" y="14">${Math.round(g1)} g</text><text x="${P}" y="${H - P + 24}">${esc(fmtD(ws[0].d))}</text><text x="${W - P}" y="${H - P + 24}" text-anchor="end">${esc(fmtD(ws[ws.length - 1].d))}</text>
    <text x="${W - P}" y="14" text-anchor="end">aktuell ${esc(ws[ws.length - 1].g)} g</text></svg>`;
}

$('pg-akte').addEventListener('toggle', e => { const d = e.target; if (!d.classList?.contains('sec') || !curCase) return; (secState[curCase.id] ||= {})[d.dataset.sec] = d.open; }, true);
$('pg-akte').addEventListener('click', e => { if (e.target.closest('#allOpen')) { const ds = $('pg-akte').querySelectorAll('details.sec'); const open = [...ds].some(d => !d.open); ds.forEach(d => d.open = open); } });
/* Felder speichern sich selbst */
let st;
$('pg-akte').addEventListener('input', e => {
  if (e.target.id === 'lT' && curCase) logDraft[curCase.id] = e.target.value;
  const f = e.target.dataset.f; if (!f || !curCase || isLocked(curCase, f)) return;
  set(curCase, f, e.target.value);
  if (f === 'name') { const h = $('pg-akte').querySelector('h2'); if (h) h.textContent = e.target.value || 'ohne Namen'; }
  clearTimeout(st); st = setTimeout(async () => { await saveCase(curCase); await load(); }, 400);
});
$('pg-akte').addEventListener('change', async e => {
  const t = e.target, c = curCase; if (!c) return;
  if (t.dataset.f === 'status') { if (t.value !== 'pflege' && !c.outDate) c.outDate = today(); await saveCase(c); await load(); renderCase(c); return; }
  if (t.name === 'species' && !isLocked(c, 'species')) { c.species = t.value; await saveCase(c); await load(); renderCase(c); return; }
  if (t.closest('#chips')) { c.findings = [...new Set([...(c.locked?.findings || []), ...[...$('chips').querySelectorAll('input:checked')].map(x => x.value)])]; syncAmpel(c); await saveCase(c); await load(); refreshAmpel(c); return; }
  if (t.id === 'ampSel') { const old = c.ampel || ampelAuto(c).k; c.ampel = t.value; const now = c.ampel || ampelAuto(c).k; if (now !== old) { c.log = c.log || []; c.log.push({ id: uid(), d: today(), t: 'Ampel auf ' + (now ? AMPEL[now].n : 'keine Farbe') + ' gesetzt' + (c.ampel ? '' : ' (automatisch)') + '.', created: Date.now() }); } syncAmpel(c); await saveCase(c); await load(); renderCase(c); return; }
  if (t.id === 'ampDays') { c.ampelTage = parseInt(t.value, 10) || ''; await saveCase(c); await load(); refreshAmpel(c); return; }
  if (t.id === 'mPreset') {
    const pm = medById(t.value); if (!pm) { $('mInfo').hidden = true; return; }
    $('mName').value = pm.name; $('mDose').value = pm.dose || ''; $('mTimes').value = (pm.times || []).join(', '); $('mDays').value = pm.days || ''; $('mNote').value = [pm.verabreichung, pm.note].filter(Boolean).join(' · ');
    $('mInfo').hidden = false; $('mInfo').innerHTML = `<b>Wirkung:</b> ${esc(pm.wirkung)}<br><b>Verabreichung:</b> ${esc(pm.verabreichung)}${pm.rx ? '<br><b class="dosemiss">Verschreibungspflichtig – nur nach Rücksprache mit dem Tierarzt.</b>' : ''}${pm.dose ? '' : '<br><span class="dosemiss">Dosis fehlt noch – bitte nach Tierarzt/Beipackzettel eintragen.</span>'}`;
    return;
  }
  if (t.id === 'dPreset') {
    const d = P.diseases.find(x => x.id === t.value); if (!d) { $('dInfo').hidden = true; return; }
    $('dInfo').hidden = false; $('dInfo').innerHTML = `<b>Symptome:</b> ${esc(d.symptome)}<br><b>Maßnahmen:</b> ${esc(d.massnahmen)}<br><b>Präparate:</b> ${esc((d.meds || []).map(id => medById(id)?.name).filter(Boolean).join(', ') || '–')}`;
    return;
  }
  if (t.dataset.mdose) { const m = c.meds.find(x => x.id === t.dataset.mdose); if (m && !m.lock) { m.dose = t.value.trim(); await saveCase(c); await load(); t.style.borderColor = m.dose ? '' : 'var(--hot)'; } return; }
  if (t.dataset.give) { const [mid, time] = t.dataset.give.split('|'); const m = c.meds.find(x => x.id === mid); if (m) { await toggleGiven(c, m, time, t.checked); await load(); } return; }
});
$('pg-akte').addEventListener('click', async e => {
  const t = e.target, c = curCase; if (!c) return;
  const id = t.id;
  if (id === 'btnGeo') {
    if (!navigator.geolocation) return toast('Standort ist hier nicht verfügbar.');
    t.textContent = 'Suche Standort …';
    navigator.geolocation.getCurrentPosition(async p => {
      c.foundLat = +p.coords.latitude.toFixed(6); c.foundLon = +p.coords.longitude.toFixed(6);
      const adr = await reverseGeo(c.foundLat, c.foundLon);
      c.foundPlace = adr || c.foundPlace || (c.foundLat + ', ' + c.foundLon);
      await saveCase(c); await load(); renderCase(c); toast(adr ? 'Standort und Adresse übernommen.' : 'Standort übernommen (Adresse nur mit Internet).');
    }, () => { t.textContent = '📍 Aktueller Standort'; toast('Standort nicht freigegeben.'); }, { enableHighAccuracy: true, timeout: 15000 });
    return;
  }
  if (id === 'btnMap') { openMap(c); return; }
  const amp = t.closest('[data-amp]')?.dataset.amp;
  if (amp) {
    c.log = c.log || [];
    if (amp === 'better') { c.ampel = 'gruen'; c.log.push({ id: uid(), d: today(), t: 'Beobachtung: Besserung – Ampel auf Grün.', created: Date.now() }); }
    if (amp === 'vet') { c.ampel = 'rot'; c.log.push({ id: uid(), d: today(), t: 'Beobachtung: keine Besserung – zum Tierarzt (Ampel Rot).', created: Date.now() }); }
    if (amp === 'decide') { const txt = $('vdT').value.trim(), dd = $('vdD').value || today(); c.vetDecision = { date: dd, text: txt }; if (!c.vet?.date) set(c, 'vet.date', dd); c.log.push({ id: uid(), d: dd, t: 'Tierarzt-Entscheidung' + (txt ? ': ' + txt : '') + '.', created: Date.now() }); }
    if (amp === 'undecide') { c.vetDecision = null; }
    syncAmpel(c); await saveCase(c); await load(); renderCase(c); return;
  }
  if (id === 'dApply') {
    const d = P.diseases.find(x => x.id === $('dPreset').value); if (!d) { $('dPreset').focus(); return; }
    c.meds = c.meds || []; c.log = c.log || [];
    const added = [];
    for (const mid of d.meds || []) { const pm = medById(mid); if (pm) { c.meds.push(medFromPreset(pm)); added.push(pm); } }
    if (d.finding && !(c.findings || []).includes(d.finding)) c.findings = [...(c.findings || []), d.finding];
    c.diseases = [...new Set([...(c.diseases || []), d.id])]; syncAmpel(c);
    c.log.push({ id: uid(), d: today(), t: 'Behandlungsplan „' + d.name + '“ übernommen' + (added.length ? ': ' + added.map(x => x.name).join(', ') : '') + '.' + (d.massnahmen ? '\nMaßnahmen: ' + d.massnahmen : ''), created: Date.now() });
    await saveCase(c); await load(); renderCase(c);
    const miss = added.filter(x => !x.dose).length;
    toast('Plan übernommen' + (miss ? ' – bei ' + miss + ' Präparat' + (miss > 1 ? 'en' : '') + ' fehlt noch die Dosis.' : '.'));
    return;
  }
  if (id === 'mAdd') {
    const name = $('mName').value.trim(); if (!name) { $('mName').focus(); return; }
    const times = $('mTimes').value.split(/[,;\s]+/).map(x => x.trim()).filter(x => /^\d{1,2}[:.]\d{2}$/.test(x)).map(x => x.replace('.', ':').padStart(5, '0'));
    const start = $('mStart').value || today(), days = parseInt($('mDays').value, 10);
    const end = days > 0 ? new Date(new Date(start + 'T12:00').getTime() + (days - 1) * 864e5).toLocaleDateString('sv') : '';
    const pm = medById($('mPreset')?.value);
    c.meds = c.meds || []; c.meds.push({ id: uid(), name, dose: $('mDose').value.trim(), times, start, end, note: $('mNote').value.trim(), given: {}, preset: pm?.id || '', rx: !!pm?.rx });
    if (pm && !pm.dose && $('mDose').value.trim()) { pm.dose = $('mDose').value.trim(); savePresets(); }
    c.log = c.log || []; c.log.push({ id: uid(), d: start, t: 'Behandlung begonnen: ' + name + ($('mDose').value ? ' (' + $('mDose').value.trim() + ')' : '') + (end ? ' bis ' + fmtD(end) : ''), created: Date.now() });
    await saveCase(c); await load(); renderCase(c); toast('Medikament eingetragen.'); return;
  }
  if (t.dataset.dm) { if (c.meds.find(m => m.id === t.dataset.dm)?.lock) return toast('Gesperrt – stammt von der vorherigen Pflegestelle.'); if (!confirmTwice(t)) return; c.meds = c.meds.filter(m => m.id !== t.dataset.dm); await saveCase(c); await load(); renderCase(c); return; }
  if (t.dataset.endm) { const m = c.meds.find(x => x.id === t.dataset.endm); if (m) { m.end = today(); await saveCase(c); await load(); renderCase(c); } return; }
  if (id === 'wAdd') {
    const g = parseFloat(String($('wG').value).replace(',', '.')); if (!(g > 0)) { $('wG').focus(); return; }
    c.weights = c.weights || []; c.weights.push({ id: uid(), d: $('wD').value || today(), t: nowTime(), g: Math.round(g * 10) / 10 });
    await saveCase(c); await load(); renderCase(c); toast(g + ' g eingetragen.'); return;
  }
  if (t.dataset.dw) { if (c.weights.find(w => w.id === t.dataset.dw)?.lock) return; if (!confirmTwice(t)) return; c.weights = c.weights.filter(w => w.id !== t.dataset.dw); await saveCase(c); await load(); renderCase(c); return; }
  if (t.dataset.attmenu) { const box = t.closest('[data-logatt]'); box.innerHTML = ATTACH; return; }
  if (t.dataset.att) {
    const box = t.closest('[data-logatt]'); let lid = box.dataset.logatt;
    if (lid === 'new') { lid = logPending[c.id] || (logPending[c.id] = uid()); logDraft[c.id] = $('lT').value; }
    attachLog = lid;
    $({ photo: 'photoIn', video: 'videoIn', lib: 'photoLib' }[t.dataset.att]).click(); return;
  }
  if (id === 'lAdd') {
    const text = $('lT').value.trim(), pid = logPending[c.id];
    const hasMedia = pid && (await photosOf(c.id)).some(p => p.logId === pid);
    if (!text && !hasMedia) { $('lT').focus(); return; }
    c.log = c.log || []; c.log.push({ id: pid || uid(), d: $('lD').value || today(), t: text || (hasMedia ? 'Foto/Video' : ''), created: Date.now(), ...(me() ? { by: me() } : {}) });
    delete logPending[c.id]; delete logDraft[c.id];
    await saveCase(c); await load(); renderCase(c); return;
  }
  if (t.dataset.dl) { if (c.log.find(l => l.id === t.dataset.dl)?.lock) return; if (!confirmTwice(t)) return; c.log = c.log.filter(l => l.id !== t.dataset.dl); await saveCase(c); await load(); renderCase(c); return; }
  if (id === 'pAdd') { $('photoIn').click(); return; }
  if (id === 'pLib') { $('photoLib').click(); return; }
  if (id === 'vAdd') { $('videoIn').click(); return; }
  if (t.dataset.zoomv) { const p = (await photosOf(c.id)).find(x => x.id === t.dataset.zoomv); if (!p) return; $('zoomImg').hidden = true; const v = $('zoomVid'); v.hidden = false; v.src = blobUrl(p); v.play().catch(() => {}); $('zoom').hidden = false; try { history.pushState({ pg: 'akte', id: c.id, zoom: 1 }, ''); } catch {} return; }
  if (t.closest('#coverBtn')) { openCoverSheet(c); return; }
  if (t.dataset.cover) { c.cover = t.dataset.cover; await saveCase(c); await load(); renderCase(c); toast('Profilbild geändert.'); return; }
  if (t.dataset.dp) { if ((await photosOf(c.id)).find(p => p.id === t.dataset.dp)?.lock) return; if (!confirmTwice(t)) return; await delPhoto(t.dataset.dp); renderCase(c); return; }
  if (t.dataset.zoom) { $('zoomVid').hidden = true; $('zoomImg').hidden = false; $('zoomImg').src = t.src; $('zoom').hidden = false; try { history.pushState({ pg: 'akte', id: c.id, zoom: 1 }, ''); } catch {} return; }
  if (id === 'exPrint') return exportCase(c, 'print');
  if (id === 'exFile') return exportCase(c, 'file');
  if (id === 'btnHand') { openHandover(c); return; }
  if (id === 'btnDel') {
    if (c.locked) return;
    if (!confirmTwice(t, 'Wirklich löschen? Alle Daten und Fotos dieser Taube')) return;
    for (const p of await photosOf(c.id)) await delPhoto(p.id);
    await delCase(c.id); await load(); toast('Akte gelöscht.'); show('akten');
  }
});
/* ================= Karte: Fundort von Hand setzen (OpenStreetMap) ================= */
let leafletP = null;
function loadLeaflet() {
  if (self.L) return Promise.resolve();
  if (!leafletP) leafletP = new Promise((res, rej) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css'; document.head.append(css);
    const s = document.createElement('script'); s.src = 'vendor/leaflet/leaflet.js'; s.onload = res; s.onerror = () => { leafletP = null; rej(); }; document.head.append(s);
  });
  return leafletP;
}
function fmtAddr(j) {
  const a = j?.address; if (!a) return j?.display_name || '';
  const street = [a.road || a.pedestrian || a.footway || a.path || a.square || a.place, a.house_number].filter(Boolean).join(' ');
  const city = [a.postcode, a.city || a.town || a.village || a.municipality].filter(Boolean).join(' ');
  const part = a.suburb || a.city_district || a.quarter || a.neighbourhood || '';
  return [street || a.amenity || a.park || '', city].filter(Boolean).join(', ') + (part && !city.includes(part) ? ' (' + part + ')' : '') || j.display_name || '';
}
async function reverseGeo(lat, lon) {
  if (!navigator.onLine) return '';
  try { const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=de&zoom=18&addressdetails=1`); return r.ok ? fmtAddr(await r.json()) : ''; } catch { return ''; }
}
let mapObj = null, mapMarker = null, mapPick = null, mapCase = null;
async function openMap(c) {
  mapCase = c; mapPick = c.foundLat != null ? { lat: c.foundLat, lon: c.foundLon, adr: c.foundPlace } : null;
  $('mapSheet').hidden = false; document.body.style.overflow = 'hidden';
  try { history.pushState({ pg: 'akte', id: c.id, map: 1 }, ''); } catch {}
  $('mapAdr').textContent = mapPick ? (c.foundPlace || '') : 'Tippe auf die Karte, um den Fundort zu setzen.';
  $('mapOk').disabled = !mapPick;
  if (!navigator.onLine) { $('mapAdr').textContent = 'Die Karte braucht Internet.'; }
  try { await loadLeaflet(); } catch { $('mapAdr').textContent = 'Karte konnte nicht geladen werden.'; return; }
  if (!mapObj) {
    mapObj = L.map('mapView', { zoomControl: true }).setView([51.5136, 7.4653], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap-Mitwirkende' }).addTo(mapObj);
    mapObj.on('click', e => setPick(e.latlng.lat, e.latlng.lng));
  }
  setTimeout(() => {
    mapObj.invalidateSize();
    if (mapPick) { setMarker(mapPick.lat, mapPick.lon); mapObj.setView([mapPick.lat, mapPick.lon], 17); }
    else if (mapMarker) { mapMarker.remove(); mapMarker = null; }
    if (!mapPick && navigator.geolocation) navigator.geolocation.getCurrentPosition(p => { if (!mapPick) mapObj.setView([p.coords.latitude, p.coords.longitude], 16); }, () => {}, { timeout: 8000 });
  }, 60);
}
function setMarker(lat, lon) {
  if (!mapMarker) { mapMarker = L.marker([lat, lon], { draggable: true }).addTo(mapObj); mapMarker.on('dragend', () => { const p = mapMarker.getLatLng(); setPick(p.lat, p.lng); }); }
  else mapMarker.setLatLng([lat, lon]);
}
let geoT = 0;
async function setPick(lat, lon) {
  lat = +lat.toFixed(6); lon = +lon.toFixed(6);
  setMarker(lat, lon); mapPick = { lat, lon, adr: '' }; $('mapOk').disabled = false;
  $('mapAdr').textContent = 'Suche Adresse …';
  const my = ++geoT; const adr = await reverseGeo(lat, lon); if (my !== geoT) return;
  mapPick.adr = adr; $('mapAdr').textContent = adr || (lat + ', ' + lon + ' (keine Adresse gefunden)');
}
function closeMap(fromHistory) {
  if (!fromHistory && history.state?.map) { history.back(); return; }
  $('mapSheet').hidden = true; document.body.style.overflow = '';
}
$('mapCancel').addEventListener('click', () => closeMap());
$('mapMe').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('Standort ist hier nicht verfügbar.');
  navigator.geolocation.getCurrentPosition(p => { mapObj?.setView([p.coords.latitude, p.coords.longitude], 18); setPick(p.coords.latitude, p.coords.longitude); }, () => toast('Standort nicht freigegeben.'), { enableHighAccuracy: true, timeout: 15000 });
});
async function mapSearch() {
  const q = $('mapQ').value.trim(); if (!q || !mapObj) return;
  $('mapAdr').textContent = 'Suche …';
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&accept-language=de&countrycodes=de&q=' + encodeURIComponent(q));
    const j = (await r.json())[0];
    if (!j) { $('mapAdr').textContent = 'Nichts gefunden – anders schreiben oder direkt auf die Karte tippen.'; return; }
    mapObj.setView([+j.lat, +j.lon], 18); setMarker(+j.lat, +j.lon);
    mapPick = { lat: +(+j.lat).toFixed(6), lon: +(+j.lon).toFixed(6), adr: fmtAddr(j) }; $('mapOk').disabled = false; $('mapAdr').textContent = mapPick.adr;
  } catch { $('mapAdr').textContent = 'Suche geht nur mit Internet.'; }
}
$('mapGo').addEventListener('click', mapSearch);
$('mapQ').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); mapSearch(); } });
$('mapOk').addEventListener('click', async () => {
  const c = mapCase; if (!c || !mapPick) return;
  c.foundLat = mapPick.lat; c.foundLon = mapPick.lon;
  c.foundPlace = mapPick.adr || c.foundPlace || (mapPick.lat + ', ' + mapPick.lon);
  await saveCase(c); await load(); closeMap(); renderCase(c); toast('Fundort übernommen.');
});

function custodyHTML(c) {
  const ch = c.custody || []; if (!ch.length) return '';
  return `<div class="note" style="margin-top:10px"><b>Pflegestellen dieser Taube</b><br>${ch.map(x => `${esc(x.by || 'unbekannt')} <span class="muted">(${esc(fmtD(x.from))}${x.to ? ' – ' + esc(fmtD(x.to)) : ' – heute'})</span>`).join(' → ')}</div>`;
}
function openHandover(c) {
  const hasV = false;
  const sh = document.createElement('div'); sh.className = 'sheet'; sh.id = 'handSheet';
  sh.innerHTML = `<div class="sheetbox" role="dialog" aria-label="Akte übergeben"><h3>Akte ${esc(c.nr)} übergeben</h3>
    <div class="grid2" style="margin-top:10px"><label>Dein Name / deine Pflegestelle<input id="hMe" value="${esc(me())}" placeholder="steht als Absender in der Akte"></label><label>An wen geht die Taube?<input id="hTo" placeholder="z. B. Pflegestelle Müller"></label></div>
    <label class="chk2"><input type="checkbox" id="hFinder"> Finder-Kontakt mitgeben (personenbezogene Daten)</label>
    <label class="chk2" id="hVidL" hidden><input type="checkbox" id="hVid"> Videos mitgeben (<span id="hVidS"></span>)</label>
    <label class="chk2"><input type="checkbox" id="hStatus" checked> Bei mir auf „Weitergegeben“ setzen</label>
    <p class="muted">Beim Empfänger ist alles, was jetzt in der Akte steht, gesperrt 🔒. Das Teilen öffnet WhatsApp, Mail usw. – oder die Datei landet in „Downloads“.</p>
    <div class="row"><button class="acc" id="hGo">📤 Datei erstellen und teilen</button><button id="hCancel">Abbrechen</button></div></div>`;
  document.body.appendChild(sh);
  photosOf(c.id).then(ps => { const v = ps.filter(isVid); if (v.length) { $('hVidL').hidden = false; $('hVidS').textContent = v.length + ' · ' + mb(v.reduce((s, p) => s + (p.blob?.size || 0), 0)); } });
  sh.addEventListener('click', async e => {
    if (e.target === sh || e.target.id === 'hCancel') return sh.remove();
    if (e.target.id !== 'hGo') return;
    const who = $('hMe').value.trim(), to = $('hTo').value.trim();
    if (!who) { $('hMe').focus(); toast('Bitte deinen Namen oder deine Pflegestelle eintragen.'); return; }
    if (!settings().person) setSetting('person', who);
    e.target.disabled = true; e.target.textContent = 'Datei wird erstellt …';
    try { await handOver(c, who, to, $('hFinder').checked, $('hVid').checked, $('hStatus').checked); sh.remove(); }
    catch (err) { e.target.disabled = false; e.target.textContent = '📤 Datei erstellen und teilen'; toast('Übergabe hat nicht geklappt.'); }
  });
}
async function handOver(c, who, to, withFinder, withVideos, setStatus) {
  const day = today(), x = JSON.parse(JSON.stringify(c));
  /* alles Bisherige sperren */
  const fields = new Set(x.locked?.fields || []);
  for (const f of LOCK_FIELDS) { const v = get(x, f); if (v !== '' && v != null && !(f === 'sex' && v === 'unbekannt') && !(f === 'age' && v === 'unbekannt')) fields.add(f); }
  if (x.foundLat != null) fields.add('foundPlace');
  x.locked = { fields: [...fields], findings: [...new Set([...(x.locked?.findings || []), ...(x.findings || [])])], by: who, at: day };
  for (const k of ['log', 'weights', 'meds']) for (const it of x[k] || []) if (!it.lock) it.lock = it.by || who;
  if (!withFinder) x.finder = { name: '', phone: '', mail: '', note: '' };
  x.custody = (x.custody || []).slice();
  if (!x.custody.length) x.custody.push({ by: who, from: x.admitted || day });
  const lastC = x.custody[x.custody.length - 1]; if (!lastC.to) { lastC.to = day; if (!lastC.by) lastC.by = who; }
  x.custody.push({ by: to || '', from: day });
  x.log = (x.log || []).concat([{ id: uid(), d: day, t: 'Akte übergeben von ' + who + (to ? ' an ' + to : '') + '.', created: Date.now(), lock: who }]);
  x.status = 'pflege'; x.outDate = ''; x.outNote = '';
  const ps = (await photosOf(c.id)).filter(p => withVideos || !isVid(p));
  const photos = await Promise.all(ps.map(async p => ({ id: p.id, date: p.date, created: p.created, kind: isVid(p) ? 'video' : undefined, logId: p.logId, lock: p.lock || who, data: await blobToData(p.blob) })));
  const json = JSON.stringify({ app: 'taubenakte', type: 'akte', version: 1, from: who, to, date: new Date().toISOString(), case: x, photos });
  const name = ('Taubenakte_' + c.nr + (c.name ? '_' + c.name : '')).replace(/[^\wäöüÄÖÜß.-]+/g, '_') + '.json';
  const file = new File([json], name, { type: 'application/json' });
  let shared = false;
  try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Taubenakte ' + c.nr, text: 'Taubenakte ' + c.nr + (c.name ? ' (' + c.name + ')' : '') + ' – in der Taubenakte-App unter „Daten → Akte empfangen“ laden.' }); shared = true; } } catch (e) { if (e?.name === 'AbortError') throw e; }
  if (!shared) { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click(); a.remove(); }
  /* eigene Akte: Übergabe vermerken */
  c.log = c.log || []; c.log.push({ id: uid(), d: day, t: 'Akte übergeben' + (to ? ' an ' + to : '') + '.', created: Date.now(), by: who });
  c.custody = x.custody.slice();
  if (setStatus) { c.status = 'weitergegeben'; c.outDate = day; if (!c.outNote) c.outNote = 'Übergeben' + (to ? ' an ' + to : ''); }
  await saveCase(c); await load(); renderCase(c);
  toast(shared ? 'Akte geteilt.' : 'Akte gespeichert (Downloads) – jetzt per WhatsApp oder Mail schicken.');
}
async function receiveCase(d) {
  const x = d.case; if (!x?.id) throw 0;
  const ex = CASES.find(c => c.id === x.id), mine = me();
  const custody = (x.custody || []).slice();
  if (custody.length && !custody[custody.length - 1].by) custody[custody.length - 1].by = mine || 'neue Pflegestelle';
  let c;
  if (ex) {
    /* Akte kommt zurück oder doppelt: Empfangenes gewinnt, eigene neuere Einträge bleiben */
    c = { ...ex, ...x, custody };
    for (const k of ['log', 'weights', 'meds']) { const ids = new Set((x[k] || []).map(i => i.id)); c[k] = [...(x[k] || []), ...(ex[k] || []).filter(i => !ids.has(i.id))]; }
  } else c = { ...x, custody };
  c.status = 'pflege'; c.outDate = ''; c.outNote = '';
  c.log = (c.log || []).concat([{ id: uid(), d: today(), t: 'Akte übernommen von ' + (d.from || 'vorheriger Pflegestelle') + '.', created: Date.now(), ...(mine ? { by: mine } : {}) }]);
  await tx('cases', 'readwrite', s => s.put(c));
  const have = new Set((await photosOf(c.id)).map(p => p.id)); let np = 0;
  for (const ph of d.photos || []) {
    if (have.has(ph.id)) continue;
    const blob = await (await fetch(ph.data)).blob();
    await savePhoto({ id: ph.id, caseId: c.id, date: ph.date, created: ph.created, blob, ...(ph.kind ? { kind: ph.kind } : {}), ...(ph.logId ? { logId: ph.logId } : {}), ...(ph.lock ? { lock: ph.lock } : {}) }); np++;
  }
  await load();
  return { c, np, again: !!ex };
}
$('fileAkte').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  $('akteMsg').textContent = 'Akte wird geladen …';
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== 'taubenakte') throw 0;
    if (d.type !== 'akte') { $('akteMsg').textContent = 'Das ist eine Komplettsicherung – bitte oben bei „Sicherung laden“ öffnen.'; e.target.value = ''; return; }
    const r = await receiveCase(d);
    $('akteMsg').textContent = `Akte ${r.c.nr}${r.c.name ? ' (' + r.c.name + ')' : ''} ${r.again ? 'aktualisiert' : 'übernommen'} – ${r.np} Fotos/Videos.`;
    e.target.value = ''; openCase(r.c.id); toast('Akte übernommen. Alte Einträge sind gesperrt 🔒.');
  } catch { $('akteMsg').textContent = 'Die Datei ist keine übergebene Taubenakte.'; e.target.value = ''; }
});

function confirmTwice(b, label = 'Wirklich?') {
  if (b.dataset.sure) return true;
  const old = b.textContent; b.dataset.sure = '1'; b.textContent = label; b.classList.add('danger');
  setTimeout(() => { delete b.dataset.sure; b.textContent = old; b.classList.remove('danger'); }, 3000);
  return false;
}
function hideZoom() { const v = $('zoomVid'); try { v.pause(); } catch {} v.removeAttribute('src'); v.load(); $('zoom').hidden = true; }
$('zoom').addEventListener('click', e => { if (e.target.id === 'zoomVid') return; history.state?.zoom ? history.back() : hideZoom(); });
$('zoomClose').addEventListener('click', e => { e.stopPropagation(); history.state?.zoom ? history.back() : hideZoom(); });

/* Fotos: verkleinern und speichern */
let attachLog = null;
async function onPhotos(e) {
  const c = curCase; if (!c) return;
  const logId = attachLog; attachLog = null;
  const extra = logId ? { logId } : {};
  let nv = 0, nf = 0;
  for (const f of e.target.files) {
    if (String(f.type).startsWith('video/')) {
      if (f.size > 150 * 1048576 && !confirm(`Das Video ist ${mb(f.size)} groß. Trotzdem speichern? (Kürzere Videos sparen Speicher.)`)) continue;
      try { await savePhoto({ id: uid(), caseId: c.id, date: today(), created: Date.now(), blob: f, kind: 'video', ...extra }); nv++; }
      catch { toast('Das Video konnte nicht gespeichert werden – vielleicht ist der Speicher voll.'); }
      continue;
    }
    try {
      const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), cv = document.createElement('canvas');
      cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', .82));
      const pid = uid(); await savePhoto({ id: pid, caseId: c.id, date: today(), created: Date.now(), blob, ...extra });
      if (coverNext) { c.cover = pid; coverNext = false; }
      nf++;
    } catch { toast('Ein Foto konnte nicht gelesen werden.'); }
  }
  coverNext = false; e.target.value = ''; await saveCase(c); await load(); renderCase(c);
  if (nf || nv) toast([nf ? nf + ' Foto' + (nf > 1 ? 's' : '') : '', nv ? nv + ' Video' + (nv > 1 ? 's' : '') : ''].filter(Boolean).join(' und ') + ' gespeichert.');
}
$('photoIn').addEventListener('change', onPhotos);
$('photoLib').addEventListener('change', onPhotos);
$('videoIn').addEventListener('change', onPhotos);
for (const id of ['photoIn', 'photoLib', 'videoIn']) $(id).addEventListener('cancel', () => { attachLog = null; });

/* ================= Fallakte exportieren ================= */
const blobToData = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
async function caseDocument(c, withFinder, withVideos) {
  const org = settings().org || 'Taubenhilfe';
  const all = (await photosOf(c.id)).sort((a, b) => a.created - b.created), photos = all.filter(p => !isVid(p)), vids = all.filter(isVid);
  const imgs = await Promise.all(photos.map(async p => ({ src: await blobToData(p.blob), d: p.date, logId: p.logId })));
  const vdat = withVideos ? await Promise.all(vids.map(async p => ({ src: await blobToData(p.blob), d: p.date }))) : [];
  const ws = (c.weights || []).slice().sort((a, b) => a.d.localeCompare(b.d));
  const row = (k, v) => v ? `<tr><th>${esc(k)}</th><td>${esc(v).replace(/\n/g, '<br>')}</td></tr>` : '';
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fallakte ${esc(c.nr)} ${esc(c.name)}</title>
<style>body{font:14px/1.45 system-ui,Segoe UI,Arial,sans-serif;color:#1b2330;max-width:800px;margin:24px auto;padding:0 18px}h1{font-size:24px;margin:0}h2{font-size:16px;margin:22px 0 6px;border-bottom:2px solid #4d6a8a;padding-bottom:3px;color:#3f5873}
.head{display:flex;justify-content:space-between;gap:12px;align-items:flex-end;border-bottom:4px solid #3f5873;padding-bottom:10px}.org{color:#5f6b7b;font-size:13px;text-align:right}
table{border-collapse:collapse;width:100%}th{text-align:left;width:34%;color:#5f6b7b;font-weight:600;vertical-align:top;padding:4px 8px 4px 0}td{padding:4px 0;vertical-align:top}
.tbl td,.tbl th{border-bottom:1px solid #e1e5eb;padding:5px 6px;width:auto}.tbl th{color:#3f5873}
.imgs{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.imgs figure{margin:0}.imgs img{width:100%;border-radius:6px}.imgs figcaption{font-size:11px;color:#5f6b7b}
.st{display:inline-block;background:#2f8f83;color:#fff;border-radius:99px;padding:2px 10px;font-weight:700;font-size:13px}svg{width:100%;height:160px}svg text{font-size:11px;fill:#5f6b7b}
.limgs{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}.limgs img{width:90px;height:90px;object-fit:cover;border-radius:6px}
.vids{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}.vids figure{margin:0}.vids video{width:100%;border-radius:6px;background:#000}.vids figcaption{font-size:11px;color:#5f6b7b}.pnote{font-size:11px;color:#8a95a3}@media print{.vids{display:none}}
.foot{margin-top:28px;color:#8a95a3;font-size:11px;border-top:1px solid #e1e5eb;padding-top:6px}@media print{body{margin:0}h2{break-after:avoid}.imgs{break-inside:avoid}}</style></head><body>
<div class="head"><div><h1>Fallakte ${esc(c.nr)}${c.name ? ' – ' + esc(c.name) : ''}</h1><span class="st">${esc(STATUS[c.status])}</span></div><div class="org">${esc(org)}<br>erstellt ${new Date().toLocaleDateString('de-DE')}</div></div>
<h2>Taube</h2><table>${row('Name', c.name)}${row('Art', speciesOf(c))}${row('Fallnummer', c.nr)}${row('Ringnummer', c.ring)}${row('Geschlecht', c.sex !== 'unbekannt' ? c.sex : '')}${row('Alter', c.age !== 'unbekannt' ? c.age : '')}${row('Farbe / Merkmale', c.color)}</table>
<h2>Fund</h2><table>${row('Aufgenommen', fmtD(c.admitted) + (c.admittedTime ? ', ' + c.admittedTime + ' Uhr' : ''))}${row('Fundort', c.foundPlace)}${c.foundLat != null ? row('Koordinaten', c.foundLat + ', ' + c.foundLon) : ''}${row('Fundumstände', c.foundCircumstances)}</table>
${withFinder && (c.finder?.name || c.finder?.phone || c.finder?.mail) ? `<h2>Finder / Abgabe durch</h2><table>${row('Name', c.finder.name)}${row('Telefon', c.finder.phone)}${row('E-Mail', c.finder.mail)}${row('Notiz', c.finder.note)}</table>` : ''}
<h2>Befund</h2><table>${(() => { const a = ampelOf(c); return a.k ? row('Ampel', AMPEL[a.k].n + ' – ' + AMPEL[a.k].d + (a.k === 'gelb' ? ' Beobachtung ' + a.days + ' Tage ab ' + fmtD(a.start) + '.' : '')) : ''; })()}${row('Tierarzt-Entscheidung', c.vetDecision ? [fmtD(c.vetDecision.date), c.vetDecision.text].filter(Boolean).join(': ') : '')}${row('Befund bei Aufnahme', (c.findings || []).join(', '))}${row('Beschreibung', c.findingsText)}${row('Tierarzt', c.vet?.name)}${row('Tierarzttermin', fmtD(c.vet?.date))}${row('Diagnose', c.vet?.diagnosis)}</table>
${(c.meds || []).length ? `<h2>Medikamente & Behandlung</h2><table class="tbl"><tr><th>Mittel</th><th>Dosis</th><th>Zeiten</th><th>Zeitraum</th><th>gegeben</th></tr>${c.meds.map(m => `<tr><td>${esc(m.name)}${m.note ? '<br><small>' + esc(m.note) + '</small>' : ''}</td><td>${esc(m.dose)}</td><td>${esc((m.times || []).join(', '))}</td><td>${esc(fmtD(m.start))}${m.end ? ' – ' + esc(fmtD(m.end)) : ' – laufend'}</td><td>${Object.keys(m.given || {}).length}×</td></tr>`).join('')}</table>` : ''}
${ws.length ? `<h2>Gewicht</h2>${ws.length > 1 ? chartSVG(ws) : ''}<table class="tbl"><tr><th>Datum</th><th>Gewicht</th></tr>${ws.map(w => `<tr><td>${esc(fmtD(w.d))}</td><td>${esc(w.g)} g</td></tr>`).join('')}</table>` : ''}
${(c.log || []).length ? `<h2>Verlauf</h2><table class="tbl">${c.log.slice().sort((a, b) => a.d.localeCompare(b.d) || a.created - b.created).map(l => `<tr><td style="width:22%;white-space:nowrap">${esc(fmtD(l.d))}</td><td>${esc(l.t).replace(/\n/g, '<br>')}${imgs.some(i => i.logId === l.id) ? `<div class="limgs">${imgs.filter(i => i.logId === l.id).map(i => `<img src="${i.src}" alt="">`).join('')}</div>` : ''}${vids.some(v => v.logId === l.id) ? `<br><small>🎥 ${vids.filter(v => v.logId === l.id).length} Video(s) in der App</small>` : ''}</td></tr>`).join('')}</table>` : ''}
${(c.custody || []).length ? `<h2>Pflegestellen</h2><table>${c.custody.map(x => row(x.by || 'unbekannt', fmtD(x.from) + (x.to ? ' – ' + fmtD(x.to) : ' – heute'))).join('')}</table>` : ''}
<h2>Ausgang</h2><table>${row('Status', STATUS[c.status])}${row('Datum', fmtD(c.outDate))}${row('Wohin / Bemerkung', c.outNote)}${row('Notizen', c.notes)}</table>
${imgs.length ? `<h2>Fotos</h2><div class="imgs">${imgs.map(i => `<figure><img src="${i.src}" alt=""><figcaption>${esc(fmtD(i.d))}</figcaption></figure>`).join('')}</div>` : ''}
${vids.length ? `<h2>Videos</h2>${vdat.length ? `<div class="vids">${vdat.map(v => `<figure><video controls playsinline src="${v.src}"></video><figcaption>${esc(fmtD(v.d))}</figcaption></figure>`).join('')}</div><p class="pnote">Videos lassen sich nur in der HTML-Datei abspielen, nicht auf Papier.</p>` : `<p>${vids.length} Video${vids.length > 1 ? 's' : ''} in der App gespeichert (${vids.map(v => esc(fmtD(v.date))).join(', ')}).</p>`}` : ''}
<div class="foot">Fallakte erstellt mit der Taubenakte-App · ${esc(org)}</div></body></html>`;
}
async function exportCase(c, mode) {
  const html = await caseDocument(c, $('exFinder')?.checked, mode === 'file' && $('exVideos')?.checked);
  if (mode === 'file') {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = ('Fallakte_' + c.nr + (c.name ? '_' + c.name : '')).replace(/[^\wäöüÄÖÜß.-]+/g, '_') + '.html';
    document.body.append(a); a.click(); a.remove(); toast('Fallakte gespeichert (Downloads).'); return;
  }
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.append(f); f.srcdoc = html;
  f.onload = () => { setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { toast('Drucken ging nicht – bitte „Als Datei speichern“ nutzen.'); } setTimeout(() => f.remove(), 60000); }, 300); };
}

/* ================= Vorlagen (Präparate & Krankheiten) ================= */
const BUILTIN = self.TA_PRESETS || { meds: [], diseases: [] };
let P;
function loadPresets() {
  try { P = JSON.parse(localStorage.getItem('ta_presets') || 'null'); } catch { P = null; }
  if (!P) { P = { meds: BUILTIN.meds.map(m => ({ dose: '', ...m })), diseases: BUILTIN.diseases.map(d => ({ ...d })) }; savePresets(); }
  /* ab Version 6: Ampel-Voreinstellung übernehmen, wenn noch nie eingestellt */
  let ch = false;
  for (const d of P.diseases) if (d.ampel === undefined) { const b = BUILTIN.diseases.find(x => x.id === d.id); d.ampel = b?.ampel || ''; d.beobTage = b?.beobTage || 14; ch = true; }
  if (ch) savePresets();
}
function savePresets() { try { localStorage.setItem('ta_presets', JSON.stringify(P)); } catch {} }
loadPresets();
const medById = id => P.meds.find(m => m.id === id);
let vTab = 'meds', vOpen = null;
$('vTabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; vTab = b.dataset.v; for (const x of $('vTabs').children) x.setAttribute('aria-pressed', x === b); renderVorlagen(); });
$('vQ').addEventListener('input', () => renderVorlagen());
const vin = (id, f, label, val, type = 'text', extra = '') => `<label${extra}>${label}<input data-pv="${esc(id)}|${f}" type="${type}" value="${esc(val ?? '')}"></label>`;
const varea = (id, f, label, val, extra = '') => `<label${extra}>${label}<textarea data-pv="${esc(id)}|${f}">${esc(val ?? '')}</textarea></label>`;
function renderVorlagen() {
  const q = $('vQ').value.trim().toLowerCase();
  if (vTab === 'meds') {
    const list = P.meds.filter(m => !q || [m.name, m.wirkstoff, m.wirkung].join(' ').toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    $('vList').innerHTML = list.map(m => `<details class="tpl" data-id="${esc(m.id)}"${vOpen === m.id ? ' open' : ''}><summary><span>${esc(m.name)}<small>${esc(m.wirkung)}</small></span><span class="tbadges">${m.rx ? '<span class="badge rx">Rx</span> ' : ''}${m.dose ? '' : '<span class="badge">Dosis offen</span>'}</span></summary>
      <div class="grid2">
        ${vin(m.id, 'name', 'Name', m.name, 'text', ' class="wide"')}${vin(m.id, 'wirkstoff', 'Wirkstoff', m.wirkstoff)}
        <label>Verschreibungspflichtig<select data-pv="${esc(m.id)}|rx"><option value="1"${m.rx ? ' selected' : ''}>ja (Rx, Tierarzt)</option><option value="0"${m.rx ? '' : ' selected'}>nein</option></select></label>
        ${varea(m.id, 'wirkung', 'Wirkung / Einsatz', m.wirkung, ' class="wide"')}${varea(m.id, 'verabreichung', 'Verabreichung', m.verabreichung, ' class="wide"')}
        ${vin(m.id, 'dose', 'Standard-Dosis (nach Tierarzt / Beipackzettel)', m.dose, 'text', ' class="wide"')}
        ${vin(m.id, 'times', 'Uhrzeiten', (m.times || []).join(', '))}${vin(m.id, 'days', 'Dauer in Tagen', m.days, 'number')}
        ${vin(m.id, 'note', 'Hinweis', m.note, 'text', ' class="wide"')}
      </div><div class="row"><button class="x" data-vdel="${esc(m.id)}">Vorlage löschen</button></div></details>`).join('') || '<div class="empty">Keine Präparate gefunden.</div>';
  } else {
    const list = P.diseases.filter(d => !q || [d.name, d.symptome].join(' ').toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    $('vList').innerHTML = list.map(d => `<details class="tpl" data-id="${esc(d.id)}"${vOpen === d.id ? ' open' : ''}><summary><span>${ampelDot(d.ampel)} ${esc(d.name)}<small>${d.ampel ? AMPEL[d.ampel].n + (d.ampel === 'gelb' ? ' · ' + (d.beobTage || 14) + ' Tage beobachten' : '') + ' · ' : ''}${esc((d.meds || []).map(id => medById(id)?.name).filter(Boolean).join(', ') || 'keine Präparate verknüpft')}</small></span></summary>
      <div class="grid2">
        ${vin(d.id, 'name', 'Name der Krankheit', d.name, 'text', ' class="wide"')}
        <label>Ampel<select data-pv="${esc(d.id)}|ampel"><option value=""${d.ampel ? '' : ' selected'}>– nicht festgelegt –</option><option value="gruen"${d.ampel === 'gruen' ? ' selected' : ''}>🟢 Grün – zu Hause päppeln</option><option value="gelb"${d.ampel === 'gelb' ? ' selected' : ''}>🟡 Gelb – beobachten, dann ggf. Tierarzt</option><option value="rot"${d.ampel === 'rot' ? ' selected' : ''}>🔴 Rot – direkt zum Tierarzt</option></select></label>
        ${d.ampel === 'gelb' ? vin(d.id, 'beobTage', 'Beobachtungszeit in Tagen', d.beobTage || 14, 'number') : '<span></span>'}
        <label class="wide">Befund in der Akte ankreuzen<select data-pv="${esc(d.id)}|finding"><option value="">– keiner –</option>${FINDINGS.map(f => `<option${d.finding === f ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></label>
        ${varea(d.id, 'symptome', 'Typische Symptome', d.symptome, ' class="wide"')}${varea(d.id, 'massnahmen', 'Maßnahmen / Pflege', d.massnahmen, ' class="wide"')}
      </div>
      <div class="flabel muted" style="margin-top:10px">Präparate im Behandlungsplan</div>
      <div class="chips" style="margin-top:6px">${P.meds.slice().sort((a, b) => a.name.localeCompare(b.name, 'de')).map(m => `<label><input type="checkbox" data-pdm="${esc(d.id)}|${esc(m.id)}" ${(d.meds || []).includes(m.id) ? 'checked' : ''}>${esc(m.name)}</label>`).join('')}</div>
      <div class="row"><button class="x" data-vdel="${esc(d.id)}">Vorlage löschen</button></div></details>`).join('') || '<div class="empty">Keine Krankheiten gefunden.</div>';
  }
}
$('vList').addEventListener('toggle', e => { const d = e.target; if (d.classList?.contains('tpl')) vOpen = d.open ? d.dataset.id : (vOpen === d.dataset.id ? null : vOpen); }, true);
$('vList').addEventListener('input', e => {
  const k = e.target.dataset.pv; if (!k) return;
  const [id, f] = k.split('|'), item = (vTab === 'meds' ? P.meds : P.diseases).find(x => x.id === id); if (!item) return;
  let v = e.target.value;
  if (f === 'rx') v = v === '1';
  if (f === 'days' || f === 'beobTage') v = parseInt(v, 10) || '';
  if (f === 'times') v = v.split(/[,;\s]+/).filter(x => /^\d{1,2}[:.]\d{2}$/.test(x)).map(x => x.replace('.', ':').padStart(5, '0'));
  item[f] = v; savePresets();
});
$('vList').addEventListener('change', e => {
  if (e.target.dataset.pv && (e.target.tagName === 'SELECT')) { e.target.dispatchEvent(new Event('input', { bubbles: true })); renderVorlagen(); return; }
  const k = e.target.dataset.pdm; if (!k) return;
  const [did, mid] = k.split('|'), d = P.diseases.find(x => x.id === did); if (!d) return;
  d.meds = d.meds || []; d.meds = e.target.checked ? [...new Set([...d.meds, mid])] : d.meds.filter(x => x !== mid); savePresets();
});
$('vList').addEventListener('click', e => {
  const id = e.target.dataset.vdel; if (!id) return;
  if (!confirmTwice(e.target, 'Wirklich löschen?')) return;
  if (vTab === 'meds') { P.meds = P.meds.filter(m => m.id !== id); for (const d of P.diseases) d.meds = (d.meds || []).filter(x => x !== id); }
  else P.diseases = P.diseases.filter(d => d.id !== id);
  savePresets(); renderVorlagen();
});
$('vNew').addEventListener('click', () => {
  const id = 'u-' + uid();
  if (vTab === 'meds') P.meds.push({ id, name: 'Neues Präparat', wirkstoff: '', wirkung: '', verabreichung: '', dose: '', times: ['08:00'], days: 5, rx: false, note: '' });
  else P.diseases.push({ id, name: 'Neue Krankheit', finding: '', symptome: '', massnahmen: '', meds: [], ampel: '', beobTage: 14 });
  savePresets(); vOpen = id; $('vQ').value = ''; renderVorlagen();
  const el = $('vList').querySelector(`[data-id="${id}"] input`); el?.focus(); el?.select(); el?.scrollIntoView({ block: 'center' });
});
$('vRestore').addEventListener('click', () => {
  let n = 0;
  for (const m of BUILTIN.meds) if (!P.meds.some(x => x.id === m.id)) { P.meds.push({ dose: '', ...m }); n++; }
  for (const d of BUILTIN.diseases) if (!P.diseases.some(x => x.id === d.id)) { P.diseases.push({ ...d }); n++; }
  savePresets(); renderVorlagen(); toast(n ? n + ' Standardvorlagen wiederhergestellt.' : 'Alle Standardvorlagen sind schon da.');
});
/* Präparat aus Vorlage in eine Akte übernehmen */
function medFromPreset(pm, start = today()) {
  const days = parseInt(pm.days, 10);
  const end = days > 0 ? new Date(new Date(start + 'T12:00').getTime() + (days - 1) * 864e5).toLocaleDateString('sv') : '';
  return { id: uid(), name: pm.name, dose: pm.dose || '', times: (pm.times || []).slice(), start, end, note: [pm.verabreichung, pm.note].filter(Boolean).join(' · '), given: {}, preset: pm.id, rx: !!pm.rx };
}

/* ================= Daten ================= */
async function showStorage() {
  try {
    const all = await allPhotos(), v = all.filter(isVid), vs = v.reduce((s, p) => s + (p.blob?.size || 0), 0), fs = all.filter(p => !isVid(p)).reduce((s, p) => s + (p.blob?.size || 0), 0);
    const est = await navigator.storage?.estimate?.();
    $('storeInfo').textContent = `Fotos: ${mb(fs)} · Videos: ${v.length} (${mb(vs)})` + (est?.quota ? ` · frei auf diesem Gerät für die App: ca. ${mb(Math.max(0, est.quota - est.usage))}` : '');
    $('bkVideosL').hidden = !v.length; $('bkVideosS').textContent = mb(vs);
  } catch {}
}
function renderDaten() { showStorage(); $('setPerson').value = settings().person || ''; $('setOrg').value = settings().org || ''; $('setPrefix').value = settings().prefix || ''; $('ver').textContent = 'Version ' + VERSION; }
$('setOrg').addEventListener('input', e => setSetting('org', e.target.value));
$('setPerson').addEventListener('input', e => setSetting('person', e.target.value));
$('setPrefix').addEventListener('input', e => setSetting('prefix', e.target.value));
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.append(a); a.click(); a.remove(); }
$('btnBackup').addEventListener('click', async () => {
  $('ioMsg').textContent = 'Sicherung wird erstellt …';
  const withV = $('bkVideos').checked, list = (await allPhotos()).filter(p => withV || !isVid(p));
  const photos = await Promise.all(list.map(async p => ({ id: p.id, caseId: p.caseId, date: p.date, created: p.created, kind: isVid(p) ? 'video' : undefined, logId: p.logId, lock: p.lock, data: await blobToData(p.blob) })));
  download('taubenakte-sicherung-' + today() + '.json', JSON.stringify({ app: 'taubenakte', version: 2, datum: new Date().toISOString(), settings: settings(), presets: P, cases: CASES, photos }), 'application/json');
  const nv = photos.filter(p => p.kind === 'video').length;
  $('ioMsg').textContent = CASES.length + ' Akten, ' + (photos.length - nv) + ' Fotos' + (nv ? ' und ' + nv + ' Videos' : '') + ' gesichert (Ordner „Downloads“).';
  try { localStorage.setItem('ta_lastbackup', today()); } catch {}
});
$('fileRestore').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); if (d.app !== 'taubenakte') throw 0;
    if (d.type === 'akte') { const r = await receiveCase(d); $('ioMsg').textContent = 'Übergebene Akte ' + r.c.nr + ' übernommen.'; e.target.value = ''; return; }
    let n = 0, p = 0;
    for (const c of d.cases || []) { const ex = CASES.find(x => x.id === c.id); if (!ex || (c.updated || 0) > (ex.updated || 0)) { await tx('cases', 'readwrite', s => s.put(c)); n++; } }
    const have = new Set((await allPhotos()).map(x => x.id));
    for (const ph of d.photos || []) if (!have.has(ph.id)) { const blob = await (await fetch(ph.data)).blob(); await savePhoto({ id: ph.id, caseId: ph.caseId, date: ph.date, created: ph.created, blob, ...(ph.kind ? { kind: ph.kind } : {}), ...(ph.logId ? { logId: ph.logId } : {}), ...(ph.lock ? { lock: ph.lock } : {}) }); p++; }
    if (d.presets) { for (const m of d.presets.meds || []) if (!P.meds.some(x => x.id === m.id)) P.meds.push(m); for (const x of d.presets.diseases || []) if (!P.diseases.some(y => y.id === x.id)) P.diseases.push(x); savePresets(); }
    await load(); $('ioMsg').textContent = n + ' Akten und ' + p + ' Fotos/Videos übernommen.';
  } catch { $('ioMsg').textContent = 'Die Datei ist keine Taubenakte-Sicherung.'; }
  e.target.value = '';
});
$('btnCsv').addEventListener('click', () => {
  const head = ['Fallnummer', 'Name', 'Art', 'Ringnummer', 'Geschlecht', 'Alter', 'Aufnahme', 'Fundort', 'Ampel', 'Befund', 'Diagnose', 'Status', 'Ausgang am', 'Bemerkung', 'Gewicht erste', 'Gewicht letzte', 'Medikamente'];
  const q = v => '"' + String(v ?? '').replace(/"/g, '""').replace(/\n/g, ' ') + '"';
  const rows = CASES.map(c => { const ws = (c.weights || []).slice().sort((a, b) => a.d.localeCompare(b.d)); return [c.nr, c.name, speciesOf(c), c.ring, c.sex, c.age, fmtD(c.admitted), c.foundPlace, AMPEL[ampelOf(c).k]?.n || '', [...(c.findings || []), c.findingsText].filter(Boolean).join('; '), c.vet?.diagnosis, STATUS[c.status], fmtD(c.outDate), c.outNote, ws[0]?.g, ws[ws.length - 1]?.g, (c.meds || []).map(m => m.name).join('; ')]; });
  download('taubenakte-uebersicht-' + today() + '.csv', '﻿' + [head, ...rows].map(r => r.map(q).join(';')).join('\r\n'), 'text/csv');
});

/* ================= Start ================= */
(async () => {
  try { await load(); } catch { toast('Speicher nicht verfügbar – bitte nicht im privaten Modus öffnen.'); }
  show('heute', true);
  try { navigator.storage?.persist?.(); } catch {}
  const lb = localStorage.getItem('ta_lastbackup');
  if (CASES.length >= 3 && (!lb || (Date.now() - new Date(lb).getTime()) > 14 * 864e5)) setTimeout(() => toast('Tipp: Unter „Daten“ mal wieder eine Sicherung speichern.'), 1500);
})();
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded && cur !== 'akte') { reloaded = true; location.reload(); } });
}
}
