/* Biblioteca — gestor de catálogo inspirado en Libib.
 * SPA sin dependencias: los datos se guardan en localStorage.
 * Búsqueda de metadatos por ISBN / palabras clave mediante Open Library. */
(() => {
  'use strict';

  // ---------------------------------------------------------------- constantes
  const UI_KEY = 'biblioteca.ui.v1';
  const TYPES = {
    book: { label: 'Libro', plural: 'Libros', icon: '📚', creator: 'Autor/es', length: 'Páginas' },
    boardgame: { label: 'Juego de mesa', plural: 'Juegos de mesa', icon: '🎲', creator: 'Diseñador/es', length: 'Duración (min)' },
    movie: { label: 'Película', plural: 'Películas', icon: '🎬', creator: 'Director/es', length: 'Duración (min)' },
    music: { label: 'Música', plural: 'Música', icon: '🎵', creator: 'Artista/banda', length: 'Duración (min)' },
    videogame: { label: 'Videojuego', plural: 'Videojuegos', icon: '🎮', creator: 'Plataforma', length: 'Duración (h)' },
  };
  const STATUSES = {
    notbegun: 'No empezado',
    inprogress: 'En curso',
    completed: 'Completado',
    abandoned: 'Abandonado',
  };
  const SORTS = {
    title: 'Título',
    creators: 'Creador',
    added: 'Fecha de alta',
    publishDate: 'Fecha de publicación',
    rating: 'Valoración',
    status: 'Estado',
  };
  const LOAN_DAYS = 14;

  // ---------------------------------------------------------------- utilidades
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const today = () => new Date().toISOString().slice(0, 10);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const cleanIsbn = (s) => String(s ?? '').replace(/[^0-9Xx]/g, '').toUpperCase();
  const addDays = (iso, n) => { const d = new Date(iso); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const fmtDate = (iso) => iso ? new Date(iso + (iso.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const stars = (r) => r ? '★'.repeat(Math.floor(r)) + (r % 1 ? '½' : '') + '<span style="color:#cfd6de">' + '★'.repeat(5 - Math.ceil(r)) + '</span>' : '';

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (t.hidden = true), 2600);
  }

  function download(name, text, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: mime }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------------------------------------------------------- estado
  // Los datos viven en la base de datos SQLite del servidor (server.py).
  // `state` es una copia en memoria; en localStorage solo se guardan las
  // preferencias de vista (orden, filtros, colección activa…).
  const DEFAULT_UI = { collectionId: '', view: 'cover', sort: 'title', dir: 1, type: '', status: '', tag: '', letter: '', q: '', allCollections: false };
  let state = { collections: [], items: [], patrons: [], loans: [], ui: loadUi() };

  function loadUi() {
    try { return { ...DEFAULT_UI, ...JSON.parse(localStorage.getItem(UI_KEY) || '{}') }; } catch (e) { return { ...DEFAULT_UI }; }
  }
  function save() {
    try { localStorage.setItem(UI_KEY, JSON.stringify(state.ui)); } catch (e) { /* ignorar */ }
  }

  async function api(method, path, body) {
    let r;
    try {
      // location.origin no incluye usuario:contraseña@, que fetch() rechazaría.
      r = await fetch(location.origin + '/api' + path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      toast('Sin conexión con el servidor');
      throw e;
    }
    const data = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) {
      const msg = data?.error || `Error ${r.status}`;
      toast(msg);
      throw new Error(msg);
    }
    return data;
  }

  async function reload() {
    const d = await api('GET', '/state');
    Object.assign(state, d);
    if (!collection(state.ui.collectionId)) state.ui.collectionId = state.collections[0]?.id || '';
  }

  const upsert = (list, obj) => {
    const i = list.findIndex((x) => x.id === obj.id);
    if (i >= 0) list[i] = obj; else list.unshift(obj);
    return obj;
  };

  const ui = () => state.ui;
  const collection = (id) => state.collections.find((c) => c.id === id);
  const item = (id) => state.items.find((i) => i.id === id);
  const patron = (id) => state.patrons.find((p) => p.id === id);
  const activeLoan = (itemId) => state.loans.find((l) => l.itemId === itemId && !l.returned);
  const coverUrl = (it) => it.cover || (it.isbn ? `https://covers.openlibrary.org/b/isbn/${cleanIsbn(it.isbn)}-M.jpg?default=false` : '');

  // ---------------------------------------------------------------- router
  const routes = { library: renderLibrary, add: renderAdd, collections: renderCollections, lending: renderLending, patrons: renderPatrons, dashboard: renderDashboard, settings: renderSettings };

  function route() {
    const name = (location.hash.replace(/^#\/?/, '').split('/')[0]) || 'library';
    const fn = routes[name] || renderLibrary;
    $$('.mainnav a').forEach((a) => a.classList.toggle('active', a.dataset.route === name));
    $('#mainnav').classList.remove('open');
    fn($('#app'));
  }
  window.addEventListener('hashchange', route);
  $('#menuToggle').addEventListener('click', () => $('#mainnav').classList.toggle('open'));

  // ---------------------------------------------------------------- portadas
  function coverHtml(it, extra = '') {
    const url = coverUrl(it);
    const loan = activeLoan(it.id) ? '<span class="loan-flag">Prestado</span>' : '';
    return `<div class="cover-img">${loan}
      <div class="cover-fallback">${esc(it.title)}<small>${esc(it.creators)}</small></div>
      ${url ? `<img src="${esc(url)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      ${extra}</div>`;
  }

  // ---------------------------------------------------------------- búsqueda / filtros
  function parseQuery(q) {
    // Operadores: title: author: tag: isbn: status: type: group: publisher: notes:
    const ops = [];
    const free = [];
    const re = /(\w+):("([^"]*)"|\S+)|"([^"]*)"|(\S+)/g;
    let m;
    while ((m = re.exec(q))) {
      if (m[1]) ops.push([m[1].toLowerCase(), norm(m[3] ?? m[2])]);
      else free.push(norm(m[4] ?? m[5]));
    }
    return { ops, free };
  }

  function matches(it, { ops, free }) {
    const fields = {
      title: it.title, author: it.creators, creator: it.creators, tag: it.tags.join(' '), isbn: cleanIsbn(it.isbn),
      status: STATUSES[it.status], type: TYPES[it.type].label + ' ' + it.type, group: it.group, publisher: it.publisher, notes: it.notes,
    };
    for (const [k, v] of ops) {
      if (!(k in fields)) continue;
      if (!norm(fields[k]).includes(k === 'isbn' ? cleanIsbn(v) : v)) return false;
    }
    if (free.length) {
      const hay = norm([it.title, it.creators, it.notes, it.tags.join(' '), it.group, it.publisher, it.isbn].join(' '));
      if (!free.every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  function sortKey(it, key) {
    if (key === 'rating') return it.rating || 0;
    if (key === 'status') return Object.keys(STATUSES).indexOf(it.status);
    if (key === 'title') return norm(it.title).replace(/^(el|la|los|las|the|a|an|un|una) /, '');
    return norm(it[key]);
  }

  function letterOf(it, key) {
    if (key === 'rating') return it.rating ? String(Math.floor(it.rating)) : '0';
    if (key === 'status') return STATUSES[it.status];
    if (key === 'added' || key === 'publishDate') return (it[key] || '').slice(0, 4) || '?';
    const s = String(sortKey(it, key)).trim();
    const c = s.charAt(0).toUpperCase();
    return /[A-ZÑ]/.test(c) ? c : '#';
  }

  function visibleItems({ ignoreLetter = false } = {}) {
    const u = ui();
    const q = parseQuery(u.q);
    let list = state.items.filter((it) =>
      (u.allCollections || it.collectionId === u.collectionId) &&
      (!u.type || it.type === u.type) &&
      (!u.status || it.status === u.status) &&
      (!u.tag || it.tags.includes(u.tag)) &&
      matches(it, q));
    list.sort((a, b) => {
      const ka = sortKey(a, u.sort), kb = sortKey(b, u.sort);
      return (ka < kb ? -1 : ka > kb ? 1 : 0) * u.dir;
    });
    if (!ignoreLetter && u.letter) list = list.filter((it) => letterOf(it, u.sort) === u.letter);
    return list;
  }

  // ---------------------------------------------------------------- vista Biblioteca
  function renderLibrary(root) {
    const u = ui();
    if (!collection(u.collectionId)) u.collectionId = state.collections[0]?.id;
    if (!state.collections.length) {
      root.innerHTML = `<div class="card empty"><div class="big">🗂️</div><h2>No tienes colecciones</h2>
        <p>Crea tu primera colección para empezar a catalogar.</p><a class="btn" href="#/collections">Crear colección</a></div>`;
      return;
    }
    const scope = state.items.filter((it) => u.allCollections || it.collectionId === u.collectionId);
    const allTags = [...new Set(scope.flatMap((it) => it.tags))].sort((a, b) => a.localeCompare(b, 'es'));
    const preLetter = visibleItems({ ignoreLetter: true });
    const list = visibleItems();
    const copies = list.reduce((s, it) => s + (+it.copies || 1), 0);

    let letters;
    if (u.sort === 'title' || u.sort === 'creators') letters = ['#', ...'ABCDEFGHIJKLMNÑOPQRSTUVWXYZ'];
    else letters = [...new Set(preLetter.map((it) => letterOf(it, u.sort)))];
    const present = new Set(preLetter.map((it) => letterOf(it, u.sort)));

    root.innerHTML = `
      <div class="toolbar">
        <div class="search-wrap">
          <input class="input" id="q" type="search" placeholder="Buscar en ${u.allCollections ? 'todas las colecciones' : 'la colección'}…" value="${esc(u.q)}" autocomplete="off">
          <div class="search-help" id="searchHelp" hidden>
            <b>Operadores de búsqueda</b>
            <div><code>title:dune</code> título · <code>author:orwell</code> autor/creador</div>
            <div><code>tag:fantasía</code> etiqueta · <code>isbn:978…</code> ISBN/UPC</div>
            <div><code>status:completado</code> · <code>type:película</code> · <code>group:saga</code></div>
            <div class="muted">Usa comillas para frases: <code>title:"el nombre"</code></div>
          </div>
        </div>
        <div class="collection-title" title="Cambiar de colección">
          📁 <select id="collSel">${state.collections.map((c) => `<option value="${c.id}" ${c.id === u.collectionId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        </div>
        <span class="count-badge" title="${copies} copias en total">${list.length} ítem${list.length === 1 ? '' : 's'}</span>
        <div class="seg" id="viewSeg">
          ${['cover', 'list', 'summary'].map((v) => `<button data-view="${v}" class="${u.view === v ? 'on' : ''}">${{ cover: '▦ Portadas', list: '☰ Lista', summary: '▤ Resumen' }[v]}</button>`).join('')}
        </div>
        <div class="sort">
          <select id="sortSel">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${u.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <button class="icon-btn" id="sortDir" title="Invertir orden">${u.dir === 1 ? '↑' : '↓'}</button>
        </div>
      </div>
      <div class="filters-row">
        <select id="fType"><option value="">Todos los tipos</option>${Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${u.type === k ? 'selected' : ''}>${t.icon} ${t.plural}</option>`).join('')}</select>
        <select id="fStatus"><option value="">Todos los estados</option>${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}" ${u.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <select id="fTag"><option value="">Todas las etiquetas</option>${allTags.map((t) => `<option ${u.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <label class="muted" style="font-size:13px;display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="allColl" ${u.allCollections ? 'checked' : ''}> Buscar en todas las colecciones</label>
        ${u.type ? `<span class="chip">${TYPES[u.type].plural}<button data-clear="type">×</button></span>` : ''}
        ${u.status ? `<span class="chip">${STATUSES[u.status]}<button data-clear="status">×</button></span>` : ''}
        ${u.tag ? `<span class="chip">#${esc(u.tag)}<button data-clear="tag">×</button></span>` : ''}
        ${u.letter ? `<span class="chip">Letra: ${esc(u.letter)}<button data-clear="letter">×</button></span>` : ''}
        <span style="flex:1"></span>
        <a class="btn small" href="#/add">+ Añadir ítems</a>
      </div>
      <div class="alpha">
        <button data-letter="" class="${!u.letter ? 'on' : ''}">Todo</button>
        ${letters.map((l) => `<button data-letter="${esc(l)}" class="${u.letter === l ? 'on' : ''}" ${present.has(l) ? '' : 'disabled'}>${esc(l)}</button>`).join('')}
      </div>
      <div id="items">${itemsHtml(list)}</div>`;

    // eventos
    const q = $('#q', root), help = $('#searchHelp', root);
    let t;
    q.addEventListener('focus', () => (help.hidden = false));
    q.addEventListener('blur', () => setTimeout(() => (help.hidden = true), 150));
    q.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        u.q = q.value; u.letter = ''; save();
        $('#items', root).innerHTML = itemsHtml(visibleItems());
        const n = visibleItems().length;
        $('.count-badge', root).textContent = `${n} ítem${n === 1 ? '' : 's'}`;
      }, 150);
    });
    const set = (k, v) => { u[k] = v; if (k !== 'letter' && k !== 'view') u.letter = ''; save(); renderLibrary(root); };
    $('#collSel', root).onchange = (e) => { u.tag = ''; set('collectionId', e.target.value); };
    $('#sortSel', root).onchange = (e) => set('sort', e.target.value);
    $('#sortDir', root).onclick = () => set('dir', -u.dir);
    $('#fType', root).onchange = (e) => set('type', e.target.value);
    $('#fStatus', root).onchange = (e) => set('status', e.target.value);
    $('#fTag', root).onchange = (e) => set('tag', e.target.value);
    $('#allColl', root).onchange = (e) => set('allCollections', e.target.checked);
    $$('#viewSeg button', root).forEach((b) => (b.onclick = () => set('view', b.dataset.view)));
    $$('[data-clear]', root).forEach((b) => (b.onclick = () => set(b.dataset.clear, '')));
    $$('.alpha button', root).forEach((b) => (b.onclick = () => set('letter', b.dataset.letter)));
    $('#items', root).addEventListener('click', (e) => {
      const el = e.target.closest('[data-item]');
      if (el) openItem(el.dataset.item);
    });
  }

  function itemsHtml(list) {
    if (!list.length) {
      return `<div class="empty"><div class="big">📭</div><h2>No hay ítems que mostrar</h2>
        <p>Prueba a cambiar los filtros o <a href="#/add">añade ítems</a> a esta colección.</p></div>`;
    }
    const v = ui().view;
    if (v === 'list') {
      return `<table class="list-table"><thead><tr><th></th><th>Título</th><th>Creador</th><th class="hide-sm">Tipo</th><th class="hide-sm">Publicado</th><th class="hide-sm">Valoración</th><th>Estado</th></tr></thead><tbody>
        ${list.map((it) => `<tr class="row" data-item="${it.id}">
          <td>${coverUrl(it) ? `<img class="thumb" src="${esc(coverUrl(it))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<div class="thumb"></div>'}</td>
          <td><b>${esc(it.title)}</b>${activeLoan(it.id) ? ' <span class="status" style="background:#fdf1dc;color:#a8701a">Prestado</span>' : ''}</td>
          <td>${esc(it.creators)}</td>
          <td class="hide-sm">${TYPES[it.type].icon} ${TYPES[it.type].label}</td>
          <td class="hide-sm">${esc(it.publishDate)}</td>
          <td class="hide-sm"><span class="stars">${stars(it.rating)}</span></td>
          <td><span class="status status-${it.status}">${STATUSES[it.status]}</span></td></tr>`).join('')}
        </tbody></table>`;
    }
    if (v === 'summary') {
      return `<div class="summary-list">${list.map((it) => `<div class="summary-item" data-item="${it.id}">
          ${coverHtml(it)}
          <div style="min-width:0">
            <h3>${esc(it.title)}</h3>
            <div class="muted">${esc(it.creators)}${it.publishDate ? ' · ' + esc(it.publishDate) : ''} · ${TYPES[it.type].icon} ${TYPES[it.type].label}</div>
            <div style="margin-top:6px"><span class="status status-${it.status}">${STATUSES[it.status]}</span> <span class="stars">${stars(it.rating)}</span></div>
            ${it.description ? `<p>${esc(it.description)}</p>` : ''}
            ${it.tags.length ? `<div class="tags">${it.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
          </div></div>`).join('')}</div>`;
    }
    return `<div class="covers">${list.map((it) => `<div class="cover-item" data-item="${it.id}">
        ${coverHtml(it, it.type !== 'book' ? `<span class="type-flag">${TYPES[it.type].icon}</span>` : '')}
        <div class="cover-title">${esc(it.title)}</div>
        <div class="cover-sub">${esc(it.creators)}</div></div>`).join('')}</div>`;
  }

  // ---------------------------------------------------------------- modal
  function openModal(html) {
    $('#modalBody').innerHTML = html;
    $('#modal').hidden = false;
  }
  function closeModal() { $('#modal').hidden = true; $('#modalBody').innerHTML = ''; }
  $('#modalClose').onclick = closeModal;
  $('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

  // ---------------------------------------------------------------- ficha de ítem
  function openItem(id) {
    const it = item(id);
    if (!it) return;
    const T = TYPES[it.type];
    const loan = activeLoan(it.id);
    const row = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : '';
    openModal(`
      <div class="detail">
        <div>${coverHtml(it)}</div>
        <div>
          <span class="muted">${T.icon} ${T.label} · ${esc(collection(it.collectionId)?.name)}</span>
          <h2>${esc(it.title)}</h2>
          <div style="font-size:16px">${esc(it.creators)}</div>
          <div style="margin-top:10px"><span class="status status-${it.status}">${STATUSES[it.status]}</span> <span class="stars" style="font-size:18px">${stars(it.rating)}</span></div>
          ${loan ? `<p style="background:#fdf1dc;padding:10px;border-radius:6px;margin:12px 0 0">📤 Prestado a <b>${esc(patron(loan.patronId)?.name)}</b> · devolver antes del ${fmtDate(loan.due)}</p>` : ''}
          <dl>
            ${row('ISBN / UPC', esc(it.isbn))}
            ${row('Editorial', esc(it.publisher))}
            ${row('Publicado', esc(it.publishDate))}
            ${row(T.length, esc(it.length))}
            ${row('Serie / grupo', esc(it.group))}
            ${row('Copias', esc(it.copies))}
            ${row('Añadido', fmtDate(it.added))}
            ${row('Etiquetas', it.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(' '))}
            ${row('Notas', esc(it.notes))}
          </dl>
          ${it.description ? `<p style="line-height:1.55">${esc(it.description)}</p>` : ''}
          <div class="detail-actions">
            <button class="btn" data-act="edit">✏️ Editar</button>
            ${loan ? '<button class="btn secondary" data-act="return">📥 Registrar devolución</button>' : '<button class="btn secondary" data-act="lend">📤 Prestar</button>'}
            <button class="btn danger" data-act="delete">🗑 Eliminar</button>
          </div>
        </div>
      </div>`);
    $('#modalBody').onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'edit') openEditor(it);
      if (act === 'lend') openLend(it.id);
      if (act === 'return') {
        upsert(state.loans, await api('PUT', `/loans/${loan.id}`, { returned: today() }));
        toast('Devolución registrada'); openItem(it.id); route();
      }
      if (act === 'delete' && confirm(`¿Eliminar «${it.title}»?`)) {
        await api('DELETE', `/items/${it.id}`);
        state.items = state.items.filter((x) => x.id !== it.id);
        state.loans = state.loans.filter((l) => l.itemId !== it.id);
        closeModal(); route(); toast('Ítem eliminado');
      }
    };
  }

  function openEditor(it, { isNew = false, onSave } = {}) {
    it = it || { id: uid(), collectionId: ui().collectionId, type: 'book', title: '', creators: '', isbn: '', publisher: '', publishDate: '', length: '', description: '', cover: '', tags: [], status: 'notbegun', rating: 0, notes: '', copies: 1, group: '', added: today() };
    let rating = it.rating || 0;
    openModal(`
      <h2>${isNew ? 'Nuevo ítem' : 'Editar ítem'}</h2>
      <form id="editForm">
        <div class="grid-2">
          <label class="field"><span>Colección</span><select class="input" name="collectionId">${state.collections.map((c) => `<option value="${c.id}" ${c.id === it.collectionId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
          <label class="field"><span>Tipo</span><select class="input" name="type">${Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${k === it.type ? 'selected' : ''}>${t.icon} ${t.label}</option>`).join('')}</select></label>
        </div>
        <label class="field"><span>Título *</span><input class="input" name="title" required value="${esc(it.title)}"></label>
        <div class="grid-2">
          <label class="field"><span id="creatorLbl">${TYPES[it.type].creator}</span><input class="input" name="creators" value="${esc(it.creators)}"></label>
          <label class="field"><span>ISBN / UPC / EAN</span><input class="input" name="isbn" value="${esc(it.isbn)}"></label>
          <label class="field"><span>Editorial / estudio</span><input class="input" name="publisher" value="${esc(it.publisher)}"></label>
          <label class="field"><span>Fecha de publicación</span><input class="input" name="publishDate" value="${esc(it.publishDate)}" placeholder="AAAA o AAAA-MM-DD"></label>
          <label class="field"><span id="lengthLbl">${TYPES[it.type].length}</span><input class="input" name="length" value="${esc(it.length)}"></label>
          <label class="field"><span>Serie / grupo</span><input class="input" name="group" value="${esc(it.group)}"></label>
          <label class="field"><span>Estado</span><select class="input" name="status">${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}" ${k === it.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="field"><span>Copias</span><input class="input" type="number" min="1" name="copies" value="${esc(it.copies)}"></label>
        </div>
        <label class="field"><span>Valoración</span><span class="rating-input" id="ratingInput">${[1, 2, 3, 4, 5].map((n) => `<span data-n="${n}">★</span>`).join('')}</span> <button type="button" class="icon-btn muted" id="ratingClear">borrar</button></label>
        <label class="field"><span>Etiquetas (separadas por comas)</span><input class="input" name="tags" value="${esc(it.tags.join(', '))}"></label>
        <label class="field"><span>URL de portada</span><input class="input" name="cover" value="${esc(it.cover)}" placeholder="Opcional — se usa Open Library por ISBN si se deja vacío"></label>
        <label class="field"><span>Descripción</span><textarea class="input" name="description" rows="3" maxlength="5000">${esc(it.description)}</textarea></label>
        <label class="field"><span>Notas</span><textarea class="input" name="notes" rows="2">${esc(it.notes)}</textarea></label>
        <div class="detail-actions"><button class="btn" type="submit">Guardar</button><button class="btn secondary" type="button" id="cancelEdit">Cancelar</button></div>
      </form>`);
    const f = $('#editForm');
    const paint = () => $$('#ratingInput span').forEach((s) => s.classList.toggle('on', +s.dataset.n <= rating));
    paint();
    $('#ratingInput').onclick = (e) => { const n = +e.target.dataset.n; if (n) { rating = rating === n ? n - 0.5 : n; paint(); } };
    $('#ratingClear').onclick = () => { rating = 0; paint(); };
    f.type.onchange = () => { $('#creatorLbl').textContent = TYPES[f.type.value].creator; $('#lengthLbl').textContent = TYPES[f.type.value].length; };
    $('#cancelEdit').onclick = () => (isNew ? closeModal() : openItem(it.id));
    f.onsubmit = async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      const payload = { ...it, ...d, tags: d.tags.split(',').map((s) => s.trim()).filter(Boolean), copies: Math.max(1, +d.copies || 1), rating };
      const exists = state.items.some((x) => x.id === it.id);
      const btn = f.querySelector('[type=submit]');
      btn.disabled = true;
      let saved;
      try {
        saved = await api(exists ? 'PUT' : 'POST', exists ? `/items/${it.id}` : '/items', payload);
      } finally { btn.disabled = false; }
      upsert(state.items, saved);
      toast(exists ? 'Cambios guardados' : 'Ítem añadido');
      if (onSave) { closeModal(); onSave(saved); } else { openItem(saved.id); route(); }
    };
  }

  function openLend(itemId) {
    const it = item(itemId);
    if (!state.patrons.length) { toast('Primero crea un usuario'); location.hash = '#/patrons'; closeModal(); return; }
    openModal(`
      <h2>Prestar «${esc(it.title)}»</h2>
      <form id="lendForm">
        <label class="field"><span>Usuario</span><select class="input" name="patronId">${state.patrons.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
        <div class="grid-2">
          <label class="field"><span>Fecha de préstamo</span><input class="input" type="date" name="out" value="${today()}"></label>
          <label class="field"><span>Fecha de devolución</span><input class="input" type="date" name="due" value="${addDays(today(), LOAN_DAYS)}"></label>
        </div>
        <div class="detail-actions"><button class="btn" type="submit">Registrar préstamo</button></div>
      </form>`);
    $('#lendForm').onsubmit = async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      state.loans.push(await api('POST', '/loans', { itemId, patronId: d.patronId, out: d.out, due: d.due }));
      toast('Préstamo registrado'); openItem(itemId); route();
    };
  }

  // ---------------------------------------------------------------- Añadir ítems
  let addTab = 'search';
  let recentlyAdded = [];

  function renderAdd(root) {
    const u = ui();
    root.innerHTML = `
      <h1>Añadir ítems</h1>
      <div class="card">
        <div class="tabs">
          ${[['search', '🔍 Buscar'], ['manual', '✏️ Entrada manual'], ['csv', '📄 Importar CSV']].map(([k, l]) => `<button data-tab="${k}" class="${addTab === k ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <div class="grid-2" style="max-width:640px">
          <label class="field"><span>Colección destino</span><select class="input" id="addColl">${state.collections.map((c) => `<option value="${c.id}" ${c.id === u.collectionId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
          <label class="field"><span>Tipo de ítem</span><select class="input" id="addType">${Object.entries(TYPES).map(([k, t]) => `<option value="${k}">${t.icon} ${t.label}</option>`).join('')}</select></label>
        </div>
        <div id="addPane"></div>
      </div>
      <div class="recent" id="recent"></div>`;
    $$('.tabs button', root).forEach((b) => (b.onclick = () => { addTab = b.dataset.tab; renderAdd(root); }));
    $('#addColl', root).onchange = (e) => { u.collectionId = e.target.value; save(); };
    const pane = $('#addPane', root);
    if (addTab === 'search') addSearchPane(pane);
    if (addTab === 'manual') addManualPane(pane);
    if (addTab === 'csv') addCsvPane(pane);
    renderRecent();
  }

  function renderRecent() {
    const el = $('#recent');
    if (!el || !recentlyAdded.length) return;
    el.innerHTML = `<h2>Añadidos en esta sesión (${recentlyAdded.length})</h2>
      <div class="covers">${recentlyAdded.slice(0, 24).map((it) => `<div class="cover-item" data-item="${it.id}">${coverHtml(it)}<div class="cover-title">${esc(it.title)}</div><div class="cover-sub">${esc(it.creators)}</div></div>`).join('')}</div>`;
    el.onclick = (e) => { const c = e.target.closest('[data-item]'); if (c) openItem(c.dataset.item); };
  }

  async function addItem(data) {
    const it = await api('POST', '/items', { collectionId: $('#addColl').value, type: $('#addType').value, ...data });
    state.items.unshift(it);
    recentlyAdded.unshift(it);
    renderRecent();
    toast(`«${it.title}» añadido`);
    return it;
  }

  async function addItemsBulk(list) {
    const collectionId = $('#addColl').value, type = $('#addType').value;
    const { items } = await api('POST', '/items/bulk', { items: list.map((it) => ({ collectionId, type, ...it })) });
    state.items.unshift(...items);
    recentlyAdded.unshift(...items);
    renderRecent();
    return items;
  }

  function addSearchPane(pane) {
    pane.innerHTML = `
      <p class="muted" style="margin-top:0">Escanea o escribe un <b>ISBN / UPC</b> para añadirlo al instante, o busca por <b>palabras clave</b> (título, autor…).
      Con un lector de códigos de barras, deja el cursor en la caja y escanea.</p>
      <div class="add-row">
        <input class="input" id="isbnIn" placeholder="ISBN / UPC — p. ej. 9780141036144" inputmode="numeric" autofocus>
        <button class="btn" id="isbnBtn">Añadir por ISBN</button>
      </div>
      <div class="add-row">
        <input class="input" id="kwIn" placeholder="Palabras clave — p. ej. sombra del viento ruiz zafón">
        <button class="btn secondary" id="kwBtn">Buscar</button>
      </div>
      <div class="results" id="results"></div>`;
    const isbnIn = $('#isbnIn'), kwIn = $('#kwIn'), results = $('#results');

    const doIsbn = async () => {
      const code = cleanIsbn(isbnIn.value);
      if (!code) return;
      if ($('#addType').value !== 'book') {
        await addItem({ isbn: code, title: `Ítem ${code}` });
        isbnIn.value = '';
        toast('Sin búsqueda automática para este tipo: edita el ítem para completar sus datos');
        return;
      }
      results.innerHTML = '<p class="muted">Buscando…</p>';
      let data;
      try {
        data = await lookupIsbn(code);
      } catch (e) {
        results.innerHTML = `<p class="overdue">Error de red al consultar Open Library.</p>`;
        return;
      }
      results.innerHTML = '';
      if (!data) { results.innerHTML = `<p>No se encontró el ISBN <b>${esc(code)}</b>. <a href="#" id="manualFromIsbn">Añadirlo manualmente</a>.</p>`; $('#manualFromIsbn').onclick = (e) => { e.preventDefault(); openEditor({ ...blankFromAdd(), isbn: code }, { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } }); }; return; }
      if (state.items.some((x) => cleanIsbn(x.isbn) === code && x.collectionId === $('#addColl').value) && !confirm(`Ya tienes un ítem con el ISBN ${code} en esta colección. ¿Añadir otra entrada?`)) return;
      await addItem(data);
      isbnIn.value = '';
      isbnIn.focus();
    };
    const doKw = async () => {
      const q = kwIn.value.trim();
      if (!q) return;
      if ($('#addType').value !== 'book') { results.innerHTML = '<p class="muted">La búsqueda por palabras clave solo está disponible para libros. Usa la entrada manual para otros tipos.</p>'; return; }
      results.innerHTML = '<p class="muted">Buscando…</p>';
      try {
        const found = await searchBooks(q);
        if (!found.length) { results.innerHTML = '<p>Sin resultados.</p>'; return; }
        results.innerHTML = found.map((b, i) => `<div class="result">
          ${b.cover ? `<img src="${esc(b.cover.replace('-M.', '-S.'))}" alt="">` : '<div class="ph"></div>'}
          <div class="info"><b>${esc(b.title)}</b><span class="muted">${esc(b.creators)}${b.publishDate ? ' · ' + esc(b.publishDate) : ''}${b.isbn ? ' · ISBN ' + esc(b.isbn) : ''}</span></div>
          <button class="btn small" data-add="${i}">+ Añadir</button></div>`).join('');
        results.onclick = async (e) => {
          const b = e.target.closest('[data-add]');
          if (!b || b.disabled) return;
          b.disabled = true;
          try {
            await addItem(found[+b.dataset.add]);
            b.textContent = '✓ Añadido'; b.classList.add('secondary');
          } catch (err) { b.disabled = false; }
        };
      } catch (e) {
        results.innerHTML = `<p class="overdue">Error de red al consultar Open Library.</p>`;
      }
    };
    $('#isbnBtn').onclick = doIsbn;
    isbnIn.onkeydown = (e) => { if (e.key === 'Enter') doIsbn(); };
    $('#kwBtn').onclick = doKw;
    kwIn.onkeydown = (e) => { if (e.key === 'Enter') doKw(); };
  }

  function blankFromAdd() {
    return { id: uid(), collectionId: $('#addColl').value, type: $('#addType').value, title: '', creators: '', isbn: '', publisher: '', publishDate: '', length: '', description: '', cover: '', tags: [], status: 'notbegun', rating: 0, notes: '', copies: 1, group: '', added: today() };
  }

  function addManualPane(pane) {
    pane.innerHTML = `<p class="muted" style="margin-top:0">Para antigüedades, ediciones raras o cualquier ítem que no aparezca en la búsqueda.</p>
      <button class="btn" id="openManual">✏️ Abrir formulario</button>`;
    $('#openManual').onclick = () => openEditor(blankFromAdd(), { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } });
  }

  function addCsvPane(pane) {
    pane.innerHTML = `
      <p class="muted" style="margin-top:0">Archivo CSV en UTF-8 con cabecera. Columnas reconocidas:
      <code>title, creators, ean_isbn13, upc_isbn10, publisher, publish_date, length_of, description, tags, status, rating, notes, copies, group</code>.
      Todos los ítems se importan con el tipo seleccionado arriba.</p>
      <div class="add-row"><input class="input" type="file" id="csvFile" accept=".csv,text/csv"><button class="btn secondary" id="csvTpl">Descargar plantilla</button></div>
      <div id="csvPreview"></div>`;
    $('#csvTpl').onclick = () => download('plantilla.csv', 'title,creators,ean_isbn13,publisher,publish_date,length_of,tags,status,rating,notes,copies,group\n"Ejemplo","Autora Ejemplo",9780000000000,Editorial,2020,250,"etiqueta1, etiqueta2",notbegun,4,,1,\n', 'text/csv');
    $('#csvFile').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const rows = parseCsv(await file.text());
      const items = csvToItems(rows);
      $('#csvPreview').innerHTML = items.length
        ? `<p><b>${items.length}</b> ítems listos para importar. Vista previa:</p>
           <table class="list-table"><thead><tr><th>Título</th><th>Creador</th><th>ISBN</th><th>Etiquetas</th></tr></thead><tbody>
           ${items.slice(0, 5).map((it) => `<tr><td>${esc(it.title)}</td><td>${esc(it.creators)}</td><td>${esc(it.isbn)}</td><td>${esc(it.tags.join(', '))}</td></tr>`).join('')}</tbody></table>
           <div class="detail-actions"><button class="btn" id="csvGo">Importar ${items.length} ítems</button></div>`
        : '<p class="overdue">No se encontraron filas con título o ISBN.</p>';
      const go = $('#csvGo');
      if (go) go.onclick = async () => {
        go.disabled = true;
        try {
          await addItemsBulk(items);
          toast(`${items.length} ítems importados`); $('#csvPreview').innerHTML = '';
        } catch (err) { go.disabled = false; }
      };
    };
  }

  // ---------------------------------------------------------------- Open Library
  async function lookupIsbn(isbn) {
    const r = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
    const j = await r.json();
    const b = j[`ISBN:${isbn}`];
    if (!b) return null;
    return {
      title: b.title + (b.subtitle ? ': ' + b.subtitle : ''),
      creators: (b.authors || []).map((a) => a.name).join(', '),
      isbn,
      publisher: (b.publishers || []).map((p) => p.name).join(', '),
      publishDate: b.publish_date || '',
      length: b.number_of_pages ? String(b.number_of_pages) : '',
      cover: b.cover?.medium || '',
      tags: (b.subjects || []).slice(0, 3).map((s) => s.name.toLowerCase()),
      description: typeof b.notes === 'string' ? b.notes : '',
    };
  }

  async function searchBooks(q) {
    const r = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=12&fields=title,author_name,first_publish_year,isbn,cover_i,publisher,number_of_pages_median`);
    const j = await r.json();
    return (j.docs || []).map((d) => ({
      title: d.title,
      creators: (d.author_name || []).join(', '),
      isbn: (d.isbn || []).find((x) => x.length === 13) || (d.isbn || [])[0] || '',
      publisher: (d.publisher || [])[0] || '',
      publishDate: d.first_publish_year ? String(d.first_publish_year) : '',
      length: d.number_of_pages_median ? String(d.number_of_pages_median) : '',
      cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
    }));
  }

  // ---------------------------------------------------------------- CSV
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    text = text.replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim()));
  }

  function csvToItems(rows) {
    if (rows.length < 2) return [];
    const head = rows[0].map((h) => norm(h).trim().replace(/\s+/g, '_'));
    const get = (r, ...keys) => { for (const k of keys) { const i = head.indexOf(k); if (i >= 0 && r[i]) return r[i].trim(); } return ''; };
    const statusMap = Object.fromEntries(Object.entries(STATUSES).flatMap(([k, v]) => [[k, k], [norm(v), k], [norm(v).replace(/\s/g, ''), k]]));
    statusMap['not begun'] = 'notbegun'; statusMap['in progress'] = 'inprogress';
    return rows.slice(1).map((r) => ({
      title: get(r, 'title', 'titulo'),
      creators: get(r, 'creators', 'author', 'authors', 'autor'),
      isbn: get(r, 'ean_isbn13', 'upc_isbn10', 'isbn', 'upc', 'ean'),
      publisher: get(r, 'publisher', 'editorial'),
      publishDate: get(r, 'publish_date', 'fecha'),
      length: get(r, 'length_of', 'pages', 'paginas'),
      description: get(r, 'description', 'descripcion').slice(0, 5000),
      tags: get(r, 'tags', 'etiquetas').split(',').map((s) => s.trim()).filter(Boolean),
      status: statusMap[norm(get(r, 'status', 'estado'))] || 'notbegun',
      rating: Math.min(5, Math.max(0, Math.round((+get(r, 'rating') || 0) * 2) / 2)),
      notes: get(r, 'notes', 'notas'),
      copies: +get(r, 'copies', 'copias') || 1,
      group: get(r, 'group', 'serie'),
    })).filter((it) => it.title || it.isbn).map((it) => ({ ...it, title: it.title || `ISBN ${it.isbn}` }));
  }

  function toCsv(items) {
    const cols = ['type', 'title', 'creators', 'isbn', 'publisher', 'publishDate', 'length', 'group', 'tags', 'status', 'rating', 'copies', 'notes', 'description', 'added', 'collection'];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    return [cols.join(','), ...items.map((it) => cols.map((c) => q(c === 'tags' ? it.tags.join(', ') : c === 'collection' ? collection(it.collectionId)?.name : it[c])).join(','))].join('\n');
  }

  // ---------------------------------------------------------------- Colecciones
  function renderCollections(root) {
    root.innerHTML = `
      <div class="page-head"><h1>Colecciones</h1>
        <form id="newColl" style="display:flex;gap:8px"><input class="input" name="name" placeholder="Nombre de la nueva colección" required maxlength="80"><button class="btn">+ Crear</button></form>
      </div>
      ${state.collections.length ? `<table class="list-table"><thead><tr><th>Nombre</th><th>Ítems</th><th class="hide-sm">Tipos</th><th></th></tr></thead><tbody>
        ${state.collections.map((c) => {
          const its = state.items.filter((i) => i.collectionId === c.id);
          const types = [...new Set(its.map((i) => TYPES[i.type].icon))].join(' ');
          return `<tr><td><a href="#/library" data-open="${c.id}"><b>${esc(c.name)}</b></a></td><td>${its.length}</td><td class="hide-sm">${types}</td>
            <td style="text-align:right;white-space:nowrap"><button class="btn small secondary" data-rename="${c.id}">Renombrar</button>
            <button class="btn small secondary" data-export="${c.id}">Exportar CSV</button>
            <button class="btn small danger" data-del="${c.id}">Eliminar</button></td></tr>`;
        }).join('')}</tbody></table>` : '<div class="card empty">Aún no hay colecciones.</div>'}
      <p class="muted">Puedes crear hasta 100 colecciones con cualquier mezcla de libros, juegos de mesa, películas, música y videojuegos.</p>`;
    $('#newColl', root).onsubmit = async (e) => {
      e.preventDefault();
      const c = await api('POST', '/collections', { name: e.target.name.value.trim() });
      state.collections.push(c); ui().collectionId = c.id; save(); renderCollections(root); toast('Colección creada');
    };
    root.onclick = async (e) => {
      const t = e.target.closest('[data-open],[data-rename],[data-export],[data-del]');
      if (!t) return;
      const { open, rename, export: exp, del } = t.dataset;
      if (open) { ui().collectionId = open; ui().letter = ''; ui().tag = ''; save(); }
      if (rename) {
        const c = collection(rename); const n = prompt('Nuevo nombre', c.name);
        if (n?.trim()) { upsert(state.collections, await api('PUT', `/collections/${rename}`, { name: n.trim() })); renderCollections(root); }
      }
      if (exp) { const c = collection(exp); download(`${c.name}.csv`, toCsv(state.items.filter((i) => i.collectionId === exp)), 'text/csv'); }
      if (del) {
        const c = collection(del); const n = state.items.filter((i) => i.collectionId === del).length;
        if (confirm(`¿Eliminar la colección «${c.name}» y sus ${n} ítems?`)) {
          await api('DELETE', `/collections/${del}`);
          await reload(); save(); renderCollections(root); toast('Colección eliminada');
        }
      }
    };
  }

  // ---------------------------------------------------------------- Préstamos
  function renderLending(root) {
    const active = state.loans.filter((l) => !l.returned).sort((a, b) => a.due.localeCompare(b.due));
    const history = state.loans.filter((l) => l.returned).sort((a, b) => b.returned.localeCompare(a.returned)).slice(0, 30);
    const available = state.items.filter((it) => !activeLoan(it.id)).sort((a, b) => a.title.localeCompare(b.title, 'es'));
    const t = today();
    root.innerHTML = `
      <div class="page-head"><h1>Préstamos</h1></div>
      <div class="two-col">
        <div class="card">
          <h2>Nuevo préstamo</h2>
          ${state.patrons.length && available.length ? `<form id="loanForm">
            <label class="field"><span>Ítem</span><select class="input" name="itemId">${available.map((it) => `<option value="${it.id}">${esc(it.title)} — ${esc(it.creators)}</option>`).join('')}</select></label>
            <label class="field"><span>Usuario</span><select class="input" name="patronId">${state.patrons.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
            <div class="grid-2"><label class="field"><span>Préstamo</span><input class="input" type="date" name="out" value="${t}"></label>
            <label class="field"><span>Devolución</span><input class="input" type="date" name="due" value="${addDays(t, LOAN_DAYS)}"></label></div>
            <button class="btn">Registrar préstamo</button></form>`
            : `<p class="muted">${state.patrons.length ? 'No hay ítems disponibles.' : 'Necesitas al menos un <a href="#/patrons">usuario</a>.'}</p>`}
        </div>
        <div class="card">
          <h2>Resumen</h2>
          <div class="stats" style="margin:0">
            <div class="stat"><div class="n">${active.length}</div><div class="l">Prestados</div></div>
            <div class="stat"><div class="n overdue">${active.filter((l) => l.due < t).length}</div><div class="l">Vencidos</div></div>
            <div class="stat"><div class="n">${state.patrons.length}</div><div class="l">Usuarios</div></div>
          </div>
        </div>
      </div>
      <h2 style="margin-top:24px">Préstamos activos</h2>
      ${active.length ? `<table class="list-table"><thead><tr><th>Ítem</th><th>Usuario</th><th class="hide-sm">Desde</th><th>Vence</th><th></th></tr></thead><tbody>
        ${active.map((l) => `<tr><td><a href="#" data-item="${l.itemId}">${esc(item(l.itemId)?.title)}</a></td><td>${esc(patron(l.patronId)?.name ?? '—')}</td>
          <td class="hide-sm">${fmtDate(l.out)}</td><td class="${l.due < t ? 'overdue' : ''}">${fmtDate(l.due)}${l.due < t ? ' (vencido)' : ''}</td>
          <td style="text-align:right;white-space:nowrap"><button class="btn small secondary" data-renew="${l.id}">Renovar</button> <button class="btn small" data-ret="${l.id}">Devolver</button></td></tr>`).join('')}
        </tbody></table>` : '<div class="card empty">No hay préstamos activos.</div>'}
      <h2 style="margin-top:24px">Historial reciente</h2>
      ${history.length ? `<table class="list-table"><thead><tr><th>Ítem</th><th>Usuario</th><th class="hide-sm">Prestado</th><th>Devuelto</th></tr></thead><tbody>
        ${history.map((l) => `<tr><td>${esc(item(l.itemId)?.title ?? '(eliminado)')}</td><td>${esc(patron(l.patronId)?.name ?? '—')}</td><td class="hide-sm">${fmtDate(l.out)}</td><td>${fmtDate(l.returned)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted">Sin historial todavía.</p>'}`;
    const f = $('#loanForm', root);
    if (f) f.onsubmit = async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      state.loans.push(await api('POST', '/loans', d)); toast('Préstamo registrado'); renderLending(root);
    };
    root.onclick = async (e) => {
      const el = e.target.closest('[data-ret],[data-renew],[data-item]');
      if (!el) return;
      if (el.dataset.item) { e.preventDefault(); openItem(el.dataset.item); return; }
      const l = state.loans.find((x) => x.id === (el.dataset.ret || el.dataset.renew));
      const change = el.dataset.ret ? { returned: today() } : { due: addDays(l.due > today() ? l.due : today(), LOAN_DAYS) };
      upsert(state.loans, await api('PUT', `/loans/${l.id}`, change));
      toast(el.dataset.ret ? 'Devolución registrada' : 'Préstamo renovado');
      renderLending(root);
    };
  }

  // ---------------------------------------------------------------- Usuarios (patrons)
  function renderPatrons(root) {
    root.innerHTML = `
      <div class="page-head"><h1>Usuarios</h1></div>
      <div class="two-col">
        <div>
          ${state.patrons.length ? `<table class="list-table"><thead><tr><th>Nombre</th><th class="hide-sm">Email</th><th>Préstamos</th><th></th></tr></thead><tbody>
            ${state.patrons.map((p) => {
              const n = state.loans.filter((l) => l.patronId === p.id && !l.returned).length;
              return `<tr><td><b>${esc(p.name)}</b>${p.phone ? `<div class="muted" style="font-size:12px">${esc(p.phone)}</div>` : ''}</td><td class="hide-sm">${esc(p.email)}</td><td>${n}</td>
              <td style="text-align:right"><button class="btn small danger" data-del="${p.id}">Eliminar</button></td></tr>`;
            }).join('')}</tbody></table>` : '<div class="card empty">Aún no hay usuarios.</div>'}
        </div>
        <div class="card">
          <h2>Nuevo usuario</h2>
          <form id="patronForm">
            <label class="field"><span>Nombre *</span><input class="input" name="name" required></label>
            <label class="field"><span>Email</span><input class="input" type="email" name="email"></label>
            <label class="field"><span>Teléfono</span><input class="input" name="phone"></label>
            <button class="btn">+ Añadir usuario</button>
          </form>
        </div>
      </div>`;
    $('#patronForm', root).onsubmit = async (e) => {
      e.preventDefault();
      state.patrons.push(await api('POST', '/patrons', Object.fromEntries(new FormData(e.target))));
      state.patrons.sort((a, b) => a.name.localeCompare(b.name, 'es'));
      toast('Usuario añadido'); renderPatrons(root);
    };
    root.onclick = async (e) => {
      const d = e.target.closest('[data-del]')?.dataset.del;
      if (!d) return;
      if (state.loans.some((l) => l.patronId === d && !l.returned)) { toast('Tiene préstamos activos'); return; }
      if (confirm('¿Eliminar este usuario?')) {
        await api('DELETE', `/patrons/${d}`);
        state.patrons = state.patrons.filter((p) => p.id !== d);
        state.loans.forEach((l) => { if (l.patronId === d) l.patronId = ''; });
        renderPatrons(root);
      }
    };
  }

  // ---------------------------------------------------------------- Panel
  function renderDashboard(root) {
    const items = state.items;
    const count = (fn) => items.filter(fn).length;
    const byType = Object.entries(TYPES).map(([k, t]) => [`${t.icon} ${t.plural}`, count((i) => i.type === k)]);
    const byStatus = Object.entries(STATUSES).map(([k, v]) => [v, count((i) => i.status === k)]);
    const tagCount = {};
    items.forEach((i) => i.tags.forEach((t) => (tagCount[t] = (tagCount[t] || 0) + 1)));
    const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const rated = items.filter((i) => i.rating);
    const bars = (rows) => { const max = Math.max(1, ...rows.map((r) => r[1])); return rows.map(([l, n]) => `<div class="bar-row"><span>${esc(l)}</span><div class="bar"><div style="width:${(n / max) * 100}%"></div></div><b>${n}</b></div>`).join(''); };
    root.innerHTML = `
      <h1>Panel</h1>
      <div class="stats">
        <div class="stat"><div class="n">${items.length}</div><div class="l">Ítems</div></div>
        <div class="stat"><div class="n">${items.reduce((s, i) => s + (+i.copies || 1), 0)}</div><div class="l">Copias</div></div>
        <div class="stat"><div class="n">${state.collections.length}</div><div class="l">Colecciones</div></div>
        <div class="stat"><div class="n">${state.loans.filter((l) => !l.returned).length}</div><div class="l">Prestados</div></div>
        <div class="stat"><div class="n">${rated.length ? (rated.reduce((s, i) => s + i.rating, 0) / rated.length).toFixed(1) : '—'}</div><div class="l">Valoración media</div></div>
      </div>
      <div class="two-col">
        <div class="card"><h2>Por tipo</h2>${bars(byType)}</div>
        <div class="card"><h2>Por estado</h2>${bars(byStatus)}</div>
        <div class="card"><h2>Etiquetas más usadas</h2>${topTags.length ? bars(topTags) : '<p class="muted">Sin etiquetas.</p>'}</div>
        <div class="card"><h2>Últimos añadidos</h2>${items.slice().sort((a, b) => b.added.localeCompare(a.added)).slice(0, 6).map((i) => `<div style="padding:5px 0;border-bottom:1px solid var(--line)"><a href="#" data-item="${i.id}">${esc(i.title)}</a> <span class="muted">· ${fmtDate(i.added)}</span></div>`).join('')}</div>
      </div>`;
    root.onclick = (e) => { const el = e.target.closest('[data-item]'); if (el) { e.preventDefault(); openItem(el.dataset.item); } };
  }

  // ---------------------------------------------------------------- Ajustes
  function renderSettings(root) {
    root.innerHTML = `
      <h1>Ajustes</h1>
      <div class="two-col">
        <div class="card">
          <h2>Copia de seguridad</h2>
          <p class="muted">Los datos se guardan en la base de datos SQLite del servidor (<code>data/biblioteca.db</code>). Exporta una copia para llevártelos a otro equipo.</p>
          <div class="detail-actions">
            <button class="btn" id="expJson">Exportar JSON</button>
            <button class="btn secondary" id="expCsv">Exportar todo a CSV</button>
            <label class="btn secondary">Importar JSON<input type="file" id="impJson" accept=".json,application/json" hidden></label>
          </div>
        </div>
        <div class="card">
          <h2>Zona de peligro</h2>
          <p class="muted">Restablece la biblioteca con los datos de ejemplo o bórrala por completo.</p>
          <div class="detail-actions">
            <button class="btn secondary" id="resetDemo">Cargar datos de ejemplo</button>
            <button class="btn danger" id="wipe">Borrar todo</button>
          </div>
        </div>
      </div>`;
    const afterReplace = async (msg) => {
      ui().collectionId = ''; ui().letter = ''; ui().tag = ''; ui().q = '';
      await reload(); save(); toast(msg);
    };
    $('#expJson', root).onclick = async () => download(`biblioteca-${today()}.json`, JSON.stringify(await api('GET', '/export'), null, 2), 'application/json');
    $('#expCsv', root).onclick = () => download(`biblioteca-${today()}.csv`, toCsv(state.items), 'text/csv');
    $('#impJson', root).onchange = async (e) => {
      let data;
      try { data = JSON.parse(await e.target.files[0].text()); } catch { toast('Archivo no válido'); return; }
      e.target.value = '';
      if (!confirm('Importar reemplaza TODOS los datos actuales. ¿Continuar?')) return;
      await api('POST', '/import', data);
      await afterReplace('Biblioteca importada');
    };
    $('#resetDemo', root).onclick = async () => {
      if (confirm('Esto reemplaza todos tus datos por los de ejemplo. ¿Continuar?')) { await api('POST', '/reset'); await afterReplace('Datos de ejemplo cargados'); }
    };
    $('#wipe', root).onclick = async () => {
      if (confirm('¿Borrar TODA la biblioteca? No se puede deshacer.')) { await api('POST', '/wipe'); await afterReplace('Biblioteca borrada'); }
    };
  }

  // ---------------------------------------------------------------- arranque
  $('#app').innerHTML = '<p class="muted">Cargando biblioteca…</p>';
  // Migración: la versión anterior guardaba todo en localStorage.
  async function migrateLegacy() {
    const LEGACY_KEY = 'biblioteca.v1';
    let legacy;
    try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null'); } catch (e) { return; }
    if (!legacy?.items?.length) return;
    if (confirm(`Se han encontrado ${legacy.items.length} ítems guardados en este navegador por la versión anterior.\n¿Pasarlos a la base de datos? (Reemplaza su contenido actual)`)) {
      try {
        await api('POST', '/import', legacy);
        await reload();
        toast('Datos migrados a la base de datos');
      } catch (e) { return; /* se conserva para reintentar */ }
    }
    try { localStorage.removeItem(LEGACY_KEY); } catch (e) { /* ignorar */ }
  }

  reload().then(migrateLegacy).then(() => { save(); route(); }).catch(() => {
    $('#app').innerHTML = `<div class="card empty"><div class="big">🔌</div><h2>No se puede conectar con el servidor</h2>
      <p>Arranca la aplicación con <code>python3 server.py</code> y abre <a href="http://localhost:8000">http://localhost:8000</a>.</p></div>`;
  });
})();
