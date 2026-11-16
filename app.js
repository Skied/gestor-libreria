/* Biblioteca — gestor de catálogo inspirado en Libib.
 * SPA sin dependencias: los datos se guardan en SQLite a través de server.py.
 * Se organiza en tres grupos (librería, juegos de mesa y videojuegos), cada uno
 * con su catálogo, alta de ítems, colecciones, préstamos y panel.
 * Búsqueda de metadatos de libros por ISBN / palabras clave mediante Open Library. */
(() => {
  'use strict';

  // ---------------------------------------------------------------- constantes
  const UI_KEY = 'biblioteca.ui.v1';
  // Grupos del menú superior: cada uno tiene un único tipo de ítem.
  const TYPES = {
    book: { slug: 'libros', group: 'Librería', label: 'Libro', plural: 'Libros', icon: '📚', creator: 'Autor/es', length: 'Páginas', code: 'ISBN', published: 'Publicación original' },
    boardgame: { slug: 'juegos-de-mesa', group: 'Juegos de mesa', label: 'Juego de mesa', plural: 'Juegos de mesa', icon: '🎲', creator: 'Diseñador/es', length: 'Duración (min)', code: 'EAN / UPC', published: 'Publicado' },
    videogame: { slug: 'videojuegos', group: 'Videojuegos', label: 'Videojuego', plural: 'Videojuegos', icon: '🎮', creator: 'Plataforma', length: 'Duración (h)', code: 'EAN / UPC', published: 'Publicado' },
  };
  const typeBySlug = (slug) => Object.keys(TYPES).find((k) => TYPES[k].slug === slug);
  // Libros: el estado no se elige, sale de las fechas de lectura (salvo «abandonado»)
  const BOOK_STATES = {
    notbegun: { label: 'Quiero leer', slug: 'quiero-leer', icon: '🔖' },
    inprogress: { label: 'Leyendo', slug: 'leyendo', icon: '📖' },
    completed: { label: 'Leído', slug: 'leido', icon: '✅' },
    abandoned: { label: 'Abandonado', slug: 'abandonado', icon: '🚫' },
  };
  // Submenú lateral de cada grupo. En la librería las colecciones se sustituyen
  // por colecciones predefinidas, una por estado de lectura.
  const SECTIONS = {
    catalogo: { label: 'Catálogo', icon: '▦' },
    anadir: { label: 'Añadir ítems', icon: '＋' },
    colecciones: { label: 'Colecciones', icon: '🗂' },
    prestamos: { label: 'Préstamos', icon: '📤' },
    panel: { label: 'Panel', icon: '📊' },
  };
  const BOOK_SECTIONS = {
    catalogo: SECTIONS.catalogo,
    anadir: SECTIONS.anadir,
    ...Object.fromEntries(Object.entries(BOOK_STATES).map(([k, st]) => [st.slug, { label: st.label, icon: st.icon, status: k }])),
    prestamos: SECTIONS.prestamos,
    panel: SECTIONS.panel,
  };
  // Tipo de libro: novela convencional, novela ligera, manga o cómic
  const BOOK_KINDS = { novel: 'Novela', light_novel: 'Novela ligera', manga: 'Manga', comic: 'Cómic' };
  const kindOf = (it) => (BOOK_KINDS[it.bookKind] ? it.bookKind : 'novel');
  const kindTag = (it) => `<span class="ktag k-${kindOf(it)}">${BOOK_KINDS[kindOf(it)]}</span>`;
  const sectionsFor = (g) => (g === 'book' ? BOOK_SECTIONS : SECTIONS);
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
  const BOOK_SORTS = {
    title: 'Título',
    creators: 'Autor',
    publishDate: 'Publicación original',
    length: 'Nº de páginas',
    added: 'Fecha añadido',
    readEnd: 'Fin de lectura',
    readStart: 'Inicio de lectura',
  };
  const sortsFor = (g) => (g === 'book' ? BOOK_SORTS : SORTS);
  const statusNames = (g) => (g === 'book' ? Object.fromEntries(Object.entries(BOOK_STATES).map(([k, st]) => [k, st.label])) : STATUSES);
  const statusLabel = (it) => statusNames(it.type)[it.status];
  const LOAN_DAYS = 14;

  // ---------------------------------------------------------------- utilidades
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const today = () => new Date().toISOString().slice(0, 10);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // misma clave que el servidor: «Crónica  del Asesino» = «cronica del asesino»
  const seriesKeyOf = (name) => norm(name).replace(/\s+/g, ' ').trim();
  const cleanIsbn = (s) => String(s ?? '').replace(/[^0-9Xx]/g, '').toUpperCase();
  const addDays = (iso, n) => { const d = new Date(iso); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  // Fechas en pantalla: dd/mm/aaaa (en la base de datos siguen en AAAA-MM-DD)
  const fmtDate = (iso) => {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : iso ? esc(iso) : '—';
  };
  // Fecha de publicación: puede ser AAAA-MM-DD, AAAA-MM o solo el año
  const fmtPub = (s) => {
    s = String(s || '').trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    m = s.match(/^(\d{4})-(\d{2})$/);
    return m ? `${m[2]}/${m[1]}` : s;
  };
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
  const DEFAULT_UI = { group: 'book', collections: {}, view: 'cover', sort: 'title', dir: 1, status: '', tag: '', letter: '', q: '', author: '', genre: '', kind: '', allCollections: false };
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
  // Nombre escrito a mano en el préstamo; los préstamos antiguos usaban un usuario
  const borrowerName = (l) => l.borrower || patron(l.patronId)?.name || '—';
  const coverUrl = (it) => it.cover || (it.isbn && it.type === 'book' ? `https://covers.openlibrary.org/b/isbn/${cleanIsbn(it.isbn)}-M.jpg?default=false` : '');

  // ---------------------------------------------------------------- grupo activo
  const group = () => ui().group;                       // 'book' | 'boardgame' | 'videogame'
  const T = () => TYPES[group()];
  const link = (section, g = group()) => `#/${TYPES[g].slug}${section && section !== 'catalogo' ? '/' + section : ''}`;
  const groupCollections = (g = group()) => state.collections.filter((c) => c.type === g);
  const groupItems = (g = group()) => state.items.filter((it) => it.type === g);
  // Colección activa del grupo (se recuerda una por grupo)
  function currentCollectionId(g = group()) {
    const u = ui();
    const id = u.collections[g];
    if (groupCollections(g).some((c) => c.id === id)) return id;
    return (u.collections[g] = groupCollections(g)[0]?.id || '');
  }
  function setCollection(id, g = group()) { ui().collections[g] = id; }

  // ---------------------------------------------------------------- router
  // #/libros, #/libros/anadir, #/juegos-de-mesa/prestamos… · #/ajustes, #/ajustes/usuarios
  const sections = { catalogo: renderLibrary, anadir: renderAdd, colecciones: renderCollections, prestamos: renderLending, panel: renderDashboard };

  function route() {
    const [first, second] = location.hash.replace(/^#\/?/, '').split('/');
    const root = $('#app');
    root.onclick = null;
    if (first === 'ajustes') {
      $$('.mainnav a').forEach((a) => a.classList.remove('active'));
      $('#gear').classList.add('active');
      renderSideNav(null, second === 'usuarios' ? 'usuarios' : 'general');
      renderSettings(root, second === 'usuarios' ? 'usuarios' : 'general');
      return;
    }
    const g = typeBySlug(first);
    const secs = sectionsFor(g);
    const section = secs[second] ? second : 'catalogo';
    if (!g || (second && !secs[second])) { location.replace(link(section, g || group())); return; }
    if (g !== group()) { const u = ui(); u.group = g; u.letter = ''; u.tag = ''; u.q = ''; u.status = ''; u.author = ''; u.genre = ''; u.kind = ''; }
    save();
    $('#gear').classList.remove('active');
    $$('.mainnav a').forEach((a) => a.classList.toggle('active', a.dataset.group === g));
    if (section !== currentSection) { ui().letter = ''; currentSection = section; if (section === 'anadir') { addPhysical = false; addKind = 'novel'; } }
    fixedStatus = secs[section].status || '';
    renderSideNav(g, section);
    (fixedStatus ? renderLibrary : sections[section])(root);
  }
  let currentSection = '';
  let fixedStatus = ''; // colección predefinida de la librería (Quiero leer, Leyendo…)
  window.addEventListener('hashchange', () => { closeModal(); route(); });

  function renderSideNav(g, active) {
    const nav = $('#sidenav');
    if (!g) {
      nav.innerHTML = `<div class="side-title">⚙ Ajustes</div>
        <a href="#/ajustes" class="${active === 'general' ? 'active' : ''}"><span class="side-icon">💾</span> Datos y copias</a>
        <a href="#/ajustes/usuarios" class="${active === 'usuarios' ? 'active' : ''}"><span class="side-icon">👥</span> Usuarios de préstamo</a>`;
      return;
    }
    const items = groupItems(g);
    const n = items.length;
    nav.innerHTML = `<div class="side-title">${TYPES[g].icon} ${TYPES[g].group}<small>${n} ítem${n === 1 ? '' : 's'}</small></div>
      ${Object.entries(sectionsFor(g)).map(([k, s]) => `${s.status && s.status === 'notbegun' ? '<div class="side-sep">Estado de lectura</div>' : ''}
        <a href="${link(k, g)}" class="${k === active ? 'active' : ''}"><span class="side-icon">${s.icon}</span> ${s.label}${s.status ? `<span class="side-count">${items.filter((i) => i.status === s.status).length}</span>` : ''}</a>`).join('')}`;
  }

  // ---------------------------------------------------------------- portadas
  function coverHtml(it, extra = '') {
    const url = coverUrl(it);
    const loan = activeLoan(it.id) ? '<span class="loan-flag">Prestado</span>' : '';
    return `<div class="cover-img">${loan}
      <div class="cover-fallback">${esc(it.title)}<small>${esc(it.creators)}</small></div>
      ${url ? `<img src="${esc(url)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      ${extra}</div>`;
  }

  // ---------------------------------------------------------------- autores
  // «Sarah J. Maas, Guiomar Manso» → cada nombre es un enlace que filtra el catálogo por él
  const authorsOf = (it) => String(it.creators || '').split(',').map((s) => s.trim()).filter(Boolean);
  const authorLinks = (it) => authorsOf(it).map((a) => `<a href="#" class="author-link" data-author="${esc(a)}" data-author-type="${it.type}" title="Ver todo de ${esc(a)}">${esc(a)}</a>`).join(', ');
  function showAuthor(name, g) {
    const u = ui();
    Object.assign(u, { author: name, q: '', status: '', tag: '', letter: '' });
    save();
    closeModal();
    const target = link('catalogo', g);
    if (location.hash === target) route(); else location.hash = target;
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', (e) => {
    const menu = $('#colsMenu');
    if (menu && !menu.hidden && !e.target.closest('.cols-wrap')) menu.hidden = true;
  });
  // en fase de captura: el clic en un autor no abre la ficha del libro que lo contiene
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-author]');
    if (!a) return;
    e.preventDefault(); e.stopPropagation();
    showAuthor(a.dataset.author, a.dataset.authorType || group());
  }, true);

  // ---------------------------------------------------------------- búsqueda / filtros
  function parseQuery(q) {
    // Operadores: title: author: tag: isbn: status: group: publisher: notes:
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
      title: it.title, author: it.creators, creator: it.creators, tag: it.tags.join(' '), genre: (it.genres || []).join(' '), genero: (it.genres || []).join(' '), kind: it.type === 'book' ? BOOK_KINDS[kindOf(it)] : '', tipo: it.type === 'book' ? BOOK_KINDS[kindOf(it)] : '', isbn: cleanIsbn(it.isbn),
      status: statusLabel(it), group: it.group, publisher: it.publisher, notes: it.notes,
    };
    for (const [k, v] of ops) {
      if (!(k in fields)) continue;
      if (!norm(fields[k]).includes(k === 'isbn' ? cleanIsbn(v) : v)) return false;
    }
    if (free.length) {
      const hay = norm([it.title, it.creators, it.notes, it.tags.join(' '), (it.genres || []).join(' '), it.group, it.publisher, it.isbn].join(' '));
      if (!free.every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  // '' = sin valor: esos ítems van siempre al final, sea cual sea el sentido
  function sortKey(it, key) {
    if (key === 'rating') return it.rating || 0;
    if (key === 'status') return Object.keys(STATUSES).indexOf(it.status);
    if (key === 'title') return norm(it.title).replace(/^(el|la|los|las|the|a|an|un|una) /, '');
    if (key === 'length') { const n = parseInt(it.length, 10); return Number.isNaN(n) ? '' : n; }
    return norm(it[key]);
  }

  function letterOf(it, key) {
    if (key === 'rating') return it.rating ? String(Math.floor(it.rating)) : '0';
    if (key === 'status') return statusLabel(it);
    if (['added', 'publishDate', 'readStart', 'readEnd'].includes(key)) return (it[key] || '').slice(0, 4) || '?';
    if (key === 'length') { const n = sortKey(it, key); return n === '' ? '?' : `${Math.floor(n / 100) * 100}+`; }
    const s = String(sortKey(it, key)).trim();
    const c = s.charAt(0).toUpperCase();
    return /[A-ZÑ]/.test(c) ? c : '#';
  }

  function visibleItems({ ignoreLetter = false } = {}) {
    const u = ui();
    const q = parseQuery(u.q);
    const isBook = group() === 'book';
    const cid = isBook ? '' : currentCollectionId();
    let list = groupItems().filter((it) =>
      (isBook || u.allCollections || it.collectionId === cid) &&
      (fixedStatus ? it.status === fixedStatus : !u.status || it.status === u.status) &&
      (!isBook || u.view !== 'summary' || it.physical) && // «Mi librería»: solo libros físicos
      (!u.tag || it.tags.includes(u.tag)) &&
      (!u.genre || (it.genres || []).includes(u.genre)) &&
      (!isBook || !u.kind || kindOf(it) === u.kind) &&
      (!u.author || authorsOf(it).some((a) => norm(a) === norm(u.author))) &&
      matches(it, q));
    list.sort((a, b) => {
      const ka = sortKey(a, u.sort), kb = sortKey(b, u.sort);
      if ((ka === '') !== (kb === '')) return ka === '' ? 1 : -1;
      return (ka < kb ? -1 : ka > kb ? 1 : 0) * u.dir || sortKey(a, 'title').localeCompare(sortKey(b, 'title'));
    });
    if (!ignoreLetter && u.letter) list = list.filter((it) => letterOf(it, u.sort) === u.letter);
    return list;
  }

  // ---------------------------------------------------------------- vista Biblioteca
  function renderLibrary(root) {
    const u = ui();
    const isBook = group() === 'book';
    const sorts = sortsFor(group());
    if (!sorts[u.sort]) u.sort = 'title';
    if (u.view === 'series' && !isBook) u.view = 'cover';
    const names = statusNames(group());
    const cid = currentCollectionId();
    if (!cid && !isBook) {
      root.innerHTML = `<div class="card empty"><div class="big">🗂️</div><h2>No tienes colecciones de ${T().plural.toLowerCase()}</h2>
        <p>Crea tu primera colección para empezar a catalogar.</p><a class="btn" href="${link('colecciones')}">Crear colección</a></div>`;
      return;
    }
    const scope = groupItems().filter((it) => (isBook || u.allCollections || it.collectionId === cid) && (!fixedStatus || it.status === fixedStatus) && (!u.author || authorsOf(it).some((a) => norm(a) === norm(u.author))));
    const allTags = [...new Set(scope.flatMap((it) => it.tags))].sort((a, b) => a.localeCompare(b, 'es'));
    const allGenres = [...new Set(scope.flatMap((it) => it.genres || []))].sort((a, b) => a.localeCompare(b, 'es'));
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
          <input class="input" id="q" type="search" placeholder="${isBook ? `Buscar en ${fixedStatus ? '«' + names[fixedStatus] + '»' : 'todos los libros'}` : `Buscar ${T().plural.toLowerCase()} en ${u.allCollections ? 'todas las colecciones' : 'la colección'}`}…" value="${esc(u.q)}" autocomplete="off">
          <div class="search-help" id="searchHelp" hidden>
            <b>Operadores de búsqueda</b>
            <div><code>title:dune</code> título · <code>author:orwell</code> autor/creador</div>
            <div><code>tag:fantasía</code> etiqueta · <code>isbn:978…</code> ${T().code}</div>
            <div><code>status:${isBook ? 'leyendo' : 'completado'}</code> · <code>group:saga</code> serie · <code>genre:fantasía</code></div>
            <div class="muted">Usa comillas para frases: <code>title:"el nombre"</code></div>
          </div>
        </div>
        ${isBook
          ? `<div class="collection-title">${u.author ? `✍️ ${esc(u.author)}${fixedStatus ? ` · ${names[fixedStatus]}` : ''}` : fixedStatus ? `${BOOK_STATES[fixedStatus].icon} ${names[fixedStatus]}` : '📚 Todos los libros'}</div>`
          : `<div class="collection-title" title="Cambiar de colección">
          📁 <select id="collSel">${groupCollections().map((c) => `<option value="${c.id}" ${c.id === cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        </div>`}
        <span class="count-badge" title="${copies} copias en total">${list.length} ítem${list.length === 1 ? '' : 's'}</span>
        <div class="seg" id="viewSeg">
          ${(isBook ? ['cover', 'list', 'series', 'summary'] : ['cover', 'list', 'summary']).map((v) => `<button data-view="${v}" class="${u.view === v ? 'on' : ''}" ${v === 'summary' && isBook ? 'title="Solo los libros físicos"' : ''}>${{ cover: '▦ Portadas', list: '☰ Lista', summary: isBook ? '🏠 Mi librería' : '▤ Resumen', series: '📚 Series' }[v]}</button>`).join('')}
        </div>
        ${u.view === 'list' ? `<div class="cols-wrap"><button class="btn small secondary" id="colsBtn" type="button">☷ Columnas ▾</button>
          <div class="cols-menu" id="colsMenu" hidden>
            <div class="muted" style="font-size:12px;margin-bottom:6px">Siempre: Título, ${esc(T().creator)}, Fecha añadido, Estado y Géneros</div>
            ${listColumns().filter((c) => c.opt).map((c) => `<label><input type="checkbox" data-col="${c.id}" ${c.show ? 'checked' : ''}> ${c.optLabel || c.label}</label>`).join('')}
          </div></div>` : ''}
        <div class="sort">
          <span class="muted">Ordenar:</span> <select id="sortSel">${Object.entries(sorts).map(([k, v]) => `<option value="${k}" ${u.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <button class="icon-btn" id="sortDir" title="Invertir orden">${u.dir === 1 ? '↑' : '↓'}</button>
        </div>
      </div>
      <div class="filters-row">
        ${fixedStatus ? '' : `<select id="fStatus"><option value="">Todos los estados</option>${Object.entries(names).map(([k, v]) => `<option value="${k}" ${u.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`}
        ${isBook ? `<select id="fKind"><option value="">Todos los tipos</option>${Object.entries(BOOK_KINDS).map(([k, v]) => `<option value="${k}" ${u.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select>` : ''}
        <select id="fGenre"><option value="">Todos los géneros</option>${allGenres.map((t) => `<option ${u.genre === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        ${allTags.length || u.tag ? `<select id="fTag"><option value="">Todas las etiquetas</option>${allTags.map((t) => `<option ${u.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}
        ${isBook ? '' : `<label class="muted" style="font-size:13px;display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="allColl" ${u.allCollections ? 'checked' : ''}> Buscar en todas las colecciones</label>`}
        ${u.status && !fixedStatus ? `<span class="chip">${names[u.status]}<button data-clear="status">×</button></span>` : ''}
        ${u.author ? `<span class="chip">${esc(T().creator.replace('/es', ''))}: ${esc(u.author)}<button data-clear="author" title="Quitar filtro">×</button></span>` : ''}
        ${isBook && u.kind ? `<span class="chip">Tipo: ${BOOK_KINDS[u.kind]}<button data-clear="kind">×</button></span>` : ''}
        ${u.genre ? `<span class="chip">Género: ${esc(u.genre)}<button data-clear="genre">×</button></span>` : ''}
        ${u.tag ? `<span class="chip">#${esc(u.tag)}<button data-clear="tag">×</button></span>` : ''}
        ${u.letter ? `<span class="chip">Letra: ${esc(u.letter)}<button data-clear="letter">×</button></span>` : ''}
        <span style="flex:1"></span>
        <a class="btn small" href="${link('anadir')}">+ Añadir ${T().plural.toLowerCase()}</a>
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
    if ($('#collSel', root)) $('#collSel', root).onchange = (e) => { u.tag = ''; setCollection(e.target.value); set('letter', ''); };
    $('#sortSel', root).onchange = (e) => set('sort', e.target.value);
    $('#sortDir', root).onclick = () => set('dir', -u.dir);
    if ($('#fStatus', root)) $('#fStatus', root).onchange = (e) => set('status', e.target.value);
    if ($('#fTag', root)) $('#fTag', root).onchange = (e) => set('tag', e.target.value);
    $('#fGenre', root).onchange = (e) => set('genre', e.target.value);
    if ($('#fKind', root)) $('#fKind', root).onchange = (e) => set('kind', e.target.value);
    if ($('#allColl', root)) $('#allColl', root).onchange = (e) => set('allCollections', e.target.checked);
    $$('#viewSeg button', root).forEach((b) => (b.onclick = () => set('view', b.dataset.view)));
    const colsBtn = $('#colsBtn', root);
    if (colsBtn) {
      const menu = $('#colsMenu', root);
      colsBtn.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
      menu.onclick = (e) => e.stopPropagation();
      menu.onchange = () => {
        u.listCols = { ...(u.listCols || {}), [group()]: $$('[data-col]', menu).filter((c) => c.checked).map((c) => c.dataset.col) };
        save();
        $('#items', root).innerHTML = itemsHtml(visibleItems());
      };
    }
    $$('[data-clear]', root).forEach((b) => (b.onclick = () => set(b.dataset.clear, '')));
    $$('.alpha button', root).forEach((b) => (b.onclick = () => set('letter', b.dataset.letter)));
    root.onclick = async (e) => {
      const tog = e.target.closest('#items [data-series-toggle]');
      if (tog) {
        const it = item(tog.dataset.seriesToggle);
        await api('PUT', `/items/${it.id}`, { seriesComplete: !it.seriesComplete });
        await reload();
        toast(`Serie «${it.group}» marcada como ${it.seriesComplete ? 'incompleta' : 'completa'}`);
        renderLibrary(root);
        return;
      }
      const el = e.target.closest('#items [data-item]');
      if (el) openItem(el.dataset.item);
    };
  }

  function itemsHtml(list) {
    if (!list.length) {
      if (group() === 'book' && ui().view === 'summary') {
        return `<div class="empty"><div class="big">🏠</div><h2>No hay libros físicos que mostrar</h2>
          <p>«Mi librería» solo muestra los libros marcados como <b>físicos</b>. Márcalos en su ficha con <b>Editar → Libro físico</b>.</p></div>`;
      }
      return `<div class="empty"><div class="big">📭</div><h2>No hay ítems que mostrar</h2>
        <p>Prueba a cambiar los filtros o <a href="${link('anadir')}">añade ${T().plural.toLowerCase()}</a> a esta colección.</p></div>`;
    }
    const v = ui().view;
    if (v === 'list') {
      const cols = listColumns().filter((c) => c.show);
      return `<div class="table-scroll"><table class="list-table"><thead><tr>${cols.map((c) => `<th class="${c.cls || ''}">${c.label}</th>`).join('')}</tr></thead><tbody>
        ${list.map((it) => `<tr class="row" data-item="${it.id}">${cols.map((c) => `<td class="${c.cls || ''}">${c.cell(it)}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>`;
    }
    if (v === 'summary') {
      return `<div class="summary-list">${list.map((it) => `<div class="summary-item" data-item="${it.id}">
          ${coverHtml(it)}
          <div style="min-width:0">
            <h3>${esc(it.title)}</h3>
            <div class="muted">${authorLinks(it)}${it.publishDate ? ' · ' + esc(fmtPub(it.publishDate)) : ''}</div>
            <div style="margin-top:6px"><span class="status status-${it.status}">${statusLabel(it)}</span> <span class="stars">${stars(it.rating)}</span></div>
            ${it.description ? `<p>${esc(it.description)}</p>` : ''}
            ${(it.genres || []).length || it.tags.length ? `<div class="tags">${(it.genres || []).map((t) => `<span class="tag genre">${esc(t)}</span>`).join('')}${it.tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}</div>` : ''}
          </div></div>`).join('')}</div>`;
    }
    if (v === 'series') return seriesHtml(list);
    return `<div class="covers">${list.map((it) => coverItemHtml(it)).join('')}</div>`;
  }

  // Columnas de la vista Lista. Fijas: Título, Autor/es, Fecha añadido, Estado, Géneros.
  // Opcionales (selector «Columnas», se recuerda por grupo), en el orden en que se muestran.
  const LIST_COLS = [
    { id: 'cover', label: '', optLabel: 'Portada', opt: true, cell: (it) => (coverUrl(it) ? `<img class="thumb" src="${esc(coverUrl(it))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<div class="thumb"></div>') },
    { id: 'title', label: 'Título', cell: (it) => `<b>${esc(it.title)}</b>${activeLoan(it.id) ? ' <span class="status" style="background:#fdf1dc;color:#a8701a">Prestado</span>' : ''}` },
    { id: 'creators', label: () => T().creator, cell: (it) => authorLinks(it) },
    { id: 'added', label: 'Fecha añadido', cls: 'nowrap', cell: (it) => fmtDate(it.added) },
    { id: 'status', label: 'Estado', cell: (it) => `<span class="status status-${it.status}">${statusLabel(it)}</span>` },
    { id: 'genres', label: 'Géneros', cell: (it) => (it.genres || []).map((g) => `<span class="tag genre">${esc(g)}</span>`).join(' ') },
    { id: 'kind', label: 'Tipo', opt: true, books: true, cell: (it) => kindTag(it) },
    { id: 'format', label: 'Formato', opt: true, books: true, cell: (it) => formatTag(it) },
    { id: 'readStart', label: 'Inicio de lectura', opt: true, books: true, cls: 'nowrap', cell: (it) => (it.readStart ? fmtDate(it.readStart) : '') },
    { id: 'readEnd', label: 'Fin de lectura', opt: true, books: true, cls: 'nowrap', cell: (it) => (it.readEnd ? fmtDate(it.readEnd) : '') },
    { id: 'length', label: () => T().length, opt: true, cls: 'num', cell: (it) => esc(it.length) },
    { id: 'publishDate', label: () => T().published, opt: true, cls: 'nowrap', cell: (it) => esc(fmtPub(it.publishDate)) },
    { id: 'publisher', label: () => (group() === 'book' ? 'Editorial' : 'Editorial / estudio'), opt: true, cell: (it) => esc(it.publisher) },
    { id: 'rating', label: 'Valoración', opt: true, cls: 'nowrap', cell: (it) => `<span class="stars">${stars(it.rating)}</span>` },
  ];
  function listColumns() {
    const chosen = (ui().listCols || {})[group()] || [];
    return LIST_COLS.filter((c) => !c.books || group() === 'book')
      .map((c) => ({ ...c, label: typeof c.label === 'function' ? c.label() : c.label, show: !c.opt || chosen.includes(c.id) }));
  }

  const coverItemHtml = (it, extra = '') => `<div class="cover-item" data-item="${it.id}">
      ${coverHtml(it, extra + (it.type === 'book' && kindOf(it) !== 'novel' ? `<span class="kind-flag k-${kindOf(it)}">${BOOK_KINDS[kindOf(it)]}</span>` : ''))}
      <div class="cover-title">${esc(it.title)}</div>
      <div class="cover-sub">${authorLinks(it)}</div></div>`;

  const formatTag = (it) => (it.physical ? '<span class="ftag physical">📕 Físico</span>' : '<span class="ftag digital">📱 Digital</span>');

  // Etiqueta de serie: completa (verde), incompleta (rojo) o standalone (azul)
  function seriesTag(it, { toggle = false } = {}) {
    if (!it.group) return '<span class="stag standalone">Standalone</span>';
    const label = it.seriesComplete ? 'Completa' : 'Incompleta';
    return toggle
      ? `<button class="stag ${it.seriesComplete ? 'complete' : 'incomplete'}" data-series-toggle="${it.id}" title="Pulsa para marcarla como ${it.seriesComplete ? 'incompleta' : 'completa'}">${label}</button>`
      : `<span class="stag ${it.seriesComplete ? 'complete' : 'incomplete'}">${label}</span>`;
  }

  // Número de orden dentro de la serie al principio del título: «1-Trono de cristal», «2.5 - …»
  // «Nº en la serie»: 0, 0.5, 8.5, 100.100… hasta 3 cifras enteras y 3 decimales (coma o punto).
  // Se conserva tal cual se escribe. Devuelve '' si está vacío, null si no es válido.
  function parseSeriesOrder(v) {
    const t = String(v ?? '').trim().replace(',', '.');
    if (!t) return '';
    const m = t.match(/^(\d{1,3})(\.\d{1,3})?$/);
    return m ? String(parseInt(m[1], 10)) + (m[2] || '') : null;
  }
  const seriesIndex = (it) => {
    if (it.seriesOrder !== '' && it.seriesOrder != null) return parseFloat(it.seriesOrder);
    const m = it.title.match(/^\s*(\d+(?:[.,]\d+)?)\s*[-.:)]/); // «1-Trono de cristal»
    return m ? parseFloat(m[1].replace(',', '.')) : null;
  };

  // Vista «Por serie»: agrupa los libros de la misma serie; los que no tienen
  // serie aparecen solos, con su título como nombre de serie.
  function seriesHtml(list) {
    const groups = new Map();
    for (const it of list) {
      const k = it.group ? 's:' + seriesKeyOf(it.group) : 'i:' + it.id;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    }
    return `<div class="series-list">${[...groups.values()].map((its) => {
      its.sort((a, b) => {
        const ia = seriesIndex(a), ib = seriesIndex(b);
        if (ia !== null && ib !== null && ia !== ib) return ia - ib;
        return String(a.publishDate).localeCompare(String(b.publishDate)) || a.title.localeCompare(b.title, 'es', { numeric: true });
      });
      const first = its[0];
      return `<section class="series">
        <div class="series-head"><h3>${esc(first.group || first.title)}</h3>${seriesTag(first, { toggle: true })}
          <span class="muted">${its.length} libro${its.length === 1 ? '' : 's'}</span></div>
        <div class="covers">${its.map((it) => coverItemHtml(it, it.seriesOrder !== '' && it.seriesOrder != null ? `<span class="order-flag">#${esc(it.seriesOrder)}</span>` : '')).join('')}</div></section>`;
    }).join('')}</div>`;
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
    const IT = TYPES[it.type];
    const loan = activeLoan(it.id);
    const row = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : '';
    openModal(`
      <div class="detail">
        <div>${coverHtml(it)}</div>
        <div>
          <span class="muted">${IT.icon} ${IT.label} · ${esc(collection(it.collectionId)?.name)}</span>
          <h2>${esc(it.title)}</h2>
          <div style="font-size:16px">${authorLinks(it)}</div>
          <div style="margin-top:10px"><span class="status status-${it.status}">${statusLabel(it)}</span> <span class="stars" style="font-size:18px">${stars(it.rating)}</span></div>
          ${loan ? `<p style="background:#fdf1dc;padding:10px;border-radius:6px;margin:12px 0 0">📤 Prestado a <b>${esc(borrowerName(loan))}</b> · devolver antes del ${fmtDate(loan.due)}</p>` : ''}
          <dl>
            ${row(IT.code, esc(it.isbn))}
            ${row('Editorial', esc(it.publisher))}
            ${row(IT.published, esc(fmtPub(it.publishDate)))}
            ${row(IT.length, esc(it.length))}
            ${it.type === 'book' ? `<dt>Serie</dt><dd>${esc(it.group || it.title)}${it.group && it.seriesOrder !== '' ? ` · nº ${esc(it.seriesOrder)}` : ''} ${seriesTag(it)}</dd>` : row('Serie / grupo', esc(it.group))}
            ${it.type === 'book' ? row('Tipo', kindTag(it)) + row('Formato', formatTag(it)) + row('Inicio de lectura', it.readStart && fmtDate(it.readStart)) + row('Fin de lectura', it.readEnd && fmtDate(it.readEnd)) : ''}
            ${row('Copias', esc(it.copies))}
            ${row('Añadido', fmtDate(it.added))}
            ${row('Géneros', (it.genres || []).map((t) => `<span class="tag genre">${esc(t)}</span>`).join(' '))}
            ${row('Etiquetas', it.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(' '))}
            ${row('Notas', esc(it.notes))}
          </dl>
          ${it.description ? `<p style="line-height:1.55">${esc(it.description)}</p>` : ''}
          <div class="detail-actions">
            <button class="btn" data-act="edit">✏️ Editar</button>
            ${it.type === 'book' ? '<button class="btn secondary" data-act="meta">🔎 Completar metadatos</button>' : ''}
            ${loan ? '<button class="btn secondary" data-act="return">📥 Registrar devolución</button>'
              : it.type === 'book' && !it.physical ? '<button class="btn secondary" disabled title="Solo se prestan libros físicos">📤 Prestar</button>'
              : '<button class="btn secondary" data-act="lend">📤 Prestar</button>'}
            <button class="btn danger" data-act="delete">🗑 Eliminar</button>
          </div>
        </div>
      </div>`);
    $('#modalBody').onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'edit') openEditor(it);
      if (act === 'meta') openMetadata(it.id);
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
    it = it || { id: uid(), collectionId: currentCollectionId(), type: group(), title: '', creators: '', isbn: '', publisher: '', publishDate: '', length: '', description: '', cover: '', tags: [], status: 'notbegun', rating: 0, notes: '', copies: 1, group: '', added: today(), readStart: '', readEnd: '', seriesComplete: false, physical: false, seriesOrder: '', genres: [], bookKind: group() === 'book' ? addKind : '' };
    let rating = it.rating || 0;
    const isBook = it.type === 'book';
    // series ya existentes: sugerencias y valor de «serie completa»
    const seriesOf = new Map();
    state.items.forEach((x) => { if (x.type === 'book' && x.group && x.id !== it.id) seriesOf.set(seriesKeyOf(x.group), x); });
    const bookFields = `
        <input type="hidden" name="collectionId" value="${esc(it.collectionId)}">
        <div class="grid-2">
          <label class="field"><span>Serie</span><input class="input" name="group" list="seriesNames" value="${esc(it.group)}" placeholder="Vacío = standalone">
            <datalist id="seriesNames">${[...seriesOf.values()].map((x) => `<option value="${esc(x.group)}">`).join('')}</datalist></label>
          <label class="field"><span>Nº en la serie</span><input class="input" name="seriesOrder" value="${esc(it.seriesOrder ?? '')}" inputmode="decimal" maxlength="7" placeholder="p. ej. 1, 0.5, 8.5" ${it.group ? '' : 'disabled'}>
            <small class="muted" id="orderHint" style="display:block;margin-top:4px">${it.group ? 'Orden dentro de la serie: hasta 3 cifras enteras y 3 decimales.' : 'Pon primero el nombre de la serie.'}</small></label>
          <div class="field"><span class="field-lbl">Serie completa</span><label class="switch"><input type="checkbox" name="seriesComplete" ${it.seriesComplete ? 'checked' : ''}><i></i><b>${it.seriesComplete ? 'Sí' : 'No'}</b></label></div>
          <label class="field"><span>Inicio de lectura</span><input class="input" type="date" name="readStart" value="${esc(it.readStart)}"></label>
          <label class="field"><span>Fin de lectura</span><input class="input" type="date" name="readEnd" value="${esc(it.readEnd)}"></label>
          <label class="field"><span>Tipo de libro</span><select class="input" name="bookKind">${Object.entries(BOOK_KINDS).map(([k, v]) => `<option value="${k}" ${kindOf(it) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <div class="field"><span class="field-lbl">Libro físico</span><label class="switch"><input type="checkbox" name="physical" ${it.physical ? 'checked' : ''}><i></i><b>${it.physical ? 'Sí' : 'No'}</b></label>
            <small class="muted" style="display:block;margin-top:4px">No = digital. Solo se prestan los físicos.</small></div>
          <div class="field"><span class="field-lbl">Abandonado</span><label class="switch"><input type="checkbox" name="abandoned" ${it.status === 'abandoned' ? 'checked' : ''}><i></i><b>${it.status === 'abandoned' ? 'Sí' : 'No'}</b></label></div>
          <div class="field"><span class="field-lbl">Estado</span><div id="stateHint" style="padding-top:8px"></div></div>
        </div>`;
    openModal(`
      <h2>${isNew ? 'Nuevo ítem' : 'Editar ítem'}</h2>
      <form id="editForm">
        ${isBook ? '' : `<label class="field"><span>Colección (${TYPES[it.type].plural.toLowerCase()})</span><select class="input" name="collectionId">${groupCollections(it.type).map((c) => `<option value="${c.id}" ${c.id === it.collectionId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`}
        <label class="field"><span>Título *</span><input class="input" name="title" required value="${esc(it.title)}"></label>
        <div class="grid-2">
          <label class="field"><span>${TYPES[it.type].creator}</span><input class="input" name="creators" value="${esc(it.creators)}"></label>
          <label class="field"><span>${TYPES[it.type].code}</span><input class="input" name="isbn" value="${esc(it.isbn)}"></label>
          <label class="field"><span>Editorial / estudio</span><input class="input" name="publisher" value="${esc(it.publisher)}"></label>
          <label class="field"><span>${TYPES[it.type].published}</span><input class="input" name="publishDate" value="${esc(it.publishDate)}" placeholder="AAAA o AAAA-MM-DD"></label>
          <label class="field"><span>${TYPES[it.type].length}</span><input class="input" name="length" value="${esc(it.length)}" ${isBook ? 'inputmode="numeric"' : ''}></label>
          ${isBook ? '' : `<label class="field"><span>Serie / grupo</span><input class="input" name="group" value="${esc(it.group)}"></label>
          <label class="field"><span>Estado</span><select class="input" name="status">${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}" ${k === it.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`}
          <label class="field"><span>Copias</span><input class="input" type="number" min="1" name="copies" value="${esc(it.copies)}"></label>
        </div>
        ${isBook ? bookFields : ''}
        <label class="field"><span>Valoración</span><span class="rating-input" id="ratingInput">${[1, 2, 3, 4, 5].map((n) => `<span data-n="${n}">★</span>`).join('')}</span> <button type="button" class="icon-btn muted" id="ratingClear">borrar</button></label>
        <label class="field"><span>Géneros (separados por comas)</span><input class="input" name="genres" value="${esc((it.genres || []).join(', '))}" placeholder="p. ej. Fantasía, Romance"></label>
        <label class="field"><span>Etiquetas (separadas por comas)</span><input class="input" name="tags" value="${esc(it.tags.join(', '))}"></label>
        <label class="field"><span>URL de portada</span><input class="input" name="cover" value="${esc(it.cover)}" placeholder="${it.type === 'book' ? 'Opcional — se usa Open Library por ISBN si se deja vacío' : 'Opcional — dirección de una imagen'}"></label>
        <label class="field"><span>Descripción</span><textarea class="input" name="description" rows="3" maxlength="5000">${esc(it.description)}</textarea></label>
        <label class="field"><span>Notas</span><textarea class="input" name="notes" rows="2">${esc(it.notes)}</textarea></label>
        <div class="detail-actions"><button class="btn" type="submit">Guardar</button><button class="btn secondary" type="button" id="cancelEdit">Cancelar</button></div>
      </form>`);
    const f = $('#editForm');
    const paint = () => $$('#ratingInput span').forEach((s) => s.classList.toggle('on', +s.dataset.n <= rating));
    paint();
    $('#ratingInput').onclick = (e) => { const n = +e.target.dataset.n; if (n) { rating = rating === n ? n - 0.5 : n; paint(); } };
    $('#ratingClear').onclick = () => { rating = 0; paint(); };
    if (isBook) {
      const hint = () => {
        const st = f.abandoned.checked ? 'abandoned' : f.readEnd.value ? 'completed' : f.readStart.value ? 'inprogress' : 'notbegun';
        $('#stateHint').innerHTML = `<span class="status status-${st}">${BOOK_STATES[st].label}</span>`;
        $$('.switch', f).forEach((sw) => (sw.querySelector('b').textContent = sw.querySelector('input').checked ? 'Sí' : 'No'));
      };
      hint();
      [f.readStart, f.readEnd, f.abandoned, f.seriesComplete, f.physical].forEach((el) => el.addEventListener('change', hint));
      // «Nº en la serie»: solo con serie; se valida mientras se escribe
      const checkOrder = () => {
        const hasSeries = !!f.group.value.trim();
        f.seriesOrder.disabled = !hasSeries;
        const ok = !hasSeries || parseSeriesOrder(f.seriesOrder.value) !== null;
        f.seriesOrder.setCustomValidity(ok ? '' : 'Número como 1, 0.5, 8.5 o 100.100 (máx. 3 cifras enteras y 3 decimales)');
        $('#orderHint').textContent = !hasSeries ? 'Pon primero el nombre de la serie.' : ok ? 'Orden dentro de la serie: hasta 3 cifras enteras y 3 decimales.' : '⚠ Número no válido: usa por ejemplo 1, 0.5, 8.5 o 100.100 (máx. 3 cifras enteras y 3 decimales).';
        $('#orderHint').classList.toggle('overdue', !ok);
      };
      f.seriesOrder.addEventListener('input', checkOrder);
      f.group.addEventListener('input', checkOrder);
      // al elegir una serie existente se toma su valor de «serie completa»
      f.group.addEventListener('change', () => { const x = seriesOf.get(seriesKeyOf(f.group.value)); if (x) { f.seriesComplete.checked = x.seriesComplete; hint(); } });
    }
    $('#cancelEdit').onclick = () => (isNew ? closeModal() : openItem(it.id));
    f.onsubmit = async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      delete d.abandoned; delete d.seriesComplete; delete d.physical;
      if (isBook) {
        if (d.readStart && d.readEnd && d.readEnd < d.readStart) { toast('El fin de lectura no puede ser anterior al inicio'); return; }
        d.status = f.abandoned.checked ? 'abandoned' : 'notbegun'; // el resto lo calcula el servidor
        d.seriesComplete = f.seriesComplete.checked;
        d.physical = f.physical.checked;
        const order = d.group.trim() ? parseSeriesOrder(f.seriesOrder.value) : '';
        if (order === null) { toast('Nº en la serie no válido: usa por ejemplo 1, 0.5, 8.5 o 100.100 (máx. 3 cifras enteras y 3 decimales)'); f.seriesOrder.focus(); return; }
        d.seriesOrder = order;
        if (!d.physical && activeLoan(it.id)) { toast('Está prestado: registra la devolución antes de marcarlo como digital'); return; }
      }
      const payload = { ...it, ...d, tags: d.tags.split(',').map((s) => s.trim()).filter(Boolean), genres: d.genres.split(',').map((s) => s.trim()).filter(Boolean), copies: Math.max(1, +d.copies || 1), rating };
      const exists = state.items.some((x) => x.id === it.id);
      const btn = f.querySelector('[type=submit]');
      btn.disabled = true;
      let saved;
      try {
        saved = await api(exists ? 'PUT' : 'POST', exists ? `/items/${it.id}` : '/items', payload);
      } finally { btn.disabled = false; }
      upsert(state.items, saved);
      if (isBook && saved.group) { await reload(); saved = item(saved.id); } // otros libros de la serie
      toast(exists ? 'Cambios guardados' : 'Ítem añadido');
      if (onSave) { closeModal(); onSave(saved); } else { openItem(saved.id); route(); }
    };
  }

  // Préstamo: se busca el ítem en toda la lista del grupo y se escribe a quién se presta.
  function openLend(itemId) { openLoanDialog({ itemId, fromDetail: true }); }

  function openLoanDialog({ itemId = '', fromDetail = false } = {}) {
    const g = itemId ? item(itemId).type : group();
    // los libros digitales no se prestan
    const all = groupItems(g).filter((it) => g !== 'book' || it.physical).sort((a, b) => a.title.localeCompare(b.title, 'es'));
    const names = [...new Set([...state.loans.map((l) => l.borrower), ...state.patrons.map((p) => p.name)].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    let picked = itemId;
    openModal(`
      <h2>Nuevo préstamo</h2>
      <form id="loanForm" autocomplete="off">
        <div class="field"><span class="field-lbl">${TYPES[g].label}</span>
          <input class="input" id="loanSearch" type="search" placeholder="Buscar por título, ${TYPES[g].creator.replace('/es', '').toLowerCase()}, ${TYPES[g].code} o serie…">
          <div class="pick-hint muted" id="pickHint"></div>
          <div class="pick-list" id="pickList"></div>
        </div>
        <label class="field"><span>Prestado a</span><input class="input" name="borrower" required maxlength="120" list="borrowerNames" placeholder="Nombre de la persona">
          <datalist id="borrowerNames">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist></label>
        <div class="grid-2">
          <label class="field"><span>Fecha de préstamo</span><input class="input" type="date" name="out" value="${today()}" required></label>
          <label class="field"><span>Fecha de devolución</span><input class="input" type="date" name="due" value="${addDays(today(), LOAN_DAYS)}" required></label>
        </div>
        <div class="detail-actions"><button class="btn" type="submit">Registrar préstamo</button></div>
      </form>`);
    const search = $('#loanSearch'), listEl = $('#pickList'), f = $('#loanForm');
    const MIN_CHARS = 3;
    const paint = () => {
      const q = norm(search.value).trim();
      const words = q.split(/\s+/).filter(Boolean);
      // No se muestra la lista completa: se busca a partir de 3 letras.
      // Mientras tanto solo se ve el ítem ya elegido (si lo hay).
      const searching = q.replace(/\s/g, '').length >= MIN_CHARS;
      const found = searching
        ? all.filter((it) => { const hay = norm([it.title, it.creators, it.isbn, it.group].join(' ')); return words.every((w) => hay.includes(w)); })
        : all.filter((it) => it.id === picked);
      $('#pickHint').textContent = searching ? '' : picked ? '' : `Escribe al menos ${MIN_CHARS} letras para buscar.${g === 'book' ? ' Solo aparecen los libros físicos.' : ''}`;
      listEl.hidden = !searching && !picked;
      listEl.innerHTML = found.length ? found.slice(0, 100).map((it) => {
        const lent = activeLoan(it.id);
        const thumb = coverUrl(it) ? `<img src="${esc(coverUrl(it))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<span class="ph"></span>';
        return `<button type="button" class="pick ${it.id === picked ? 'on' : ''}" data-pick="${it.id}" ${lent ? 'disabled' : ''}>
          ${thumb}<span class="pick-info"><b>${esc(it.title)}</b><span class="muted">${esc(it.creators)}${it.group ? ' · ' + esc(it.group) : ''}</span></span>
          ${lent ? `<span class="pick-flag">Prestado a ${esc(borrowerName(lent))}</span>` : it.id === picked ? '<span class="pick-ok">✓</span>' : ''}</button>`;
      }).join('') + (found.length > 100 ? `<p class="muted" style="padding:8px 10px;margin:0">${found.length - 100} más: afina la búsqueda.</p>` : '')
        : `<p class="muted" style="padding:8px 10px;margin:0">Sin resultados${g === 'book' ? ' entre los libros físicos' : ''}.</p>`;
    };
    paint();
    search.addEventListener('input', paint);
    listEl.onclick = (e) => {
      const b = e.target.closest('[data-pick]');
      if (!b || b.disabled) return;
      picked = b.dataset.pick; paint();
      f.borrower.focus();
    };
    (itemId ? f.borrower : search).focus();
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!picked) { toast(`Elige el ${TYPES[g].label.toLowerCase()} que prestas`); search.focus(); return; }
      const d = Object.fromEntries(new FormData(f));
      if (d.due < d.out) { toast('La devolución no puede ser anterior al préstamo'); return; }
      const btn = f.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        state.loans.push(await api('POST', '/loans', { itemId: picked, borrower: d.borrower.trim(), out: d.out, due: d.due }));
      } finally { btn.disabled = false; }
      toast(`«${item(picked).title}» prestado a ${d.borrower.trim()}`);
      if (fromDetail) openItem(picked); else closeModal();
      route();
    };
  }

  // ---------------------------------------------------------------- Añadir ítems
  let addTab = 'search';
  let recentlyAdded = [];
  let addPhysical = false; // interruptor «Libro físico» de Añadir ítems (digital por defecto)
  let addKind = 'novel';   // tipo de libro de lo que se añade (novela por defecto)

  function renderAdd(root) {
    const cid = currentCollectionId();
    root.innerHTML = `
      <h1>Añadir ${T().plural.toLowerCase()}</h1>
      <div class="card">
        <div class="tabs">
          ${[['search', group() === 'book' ? '🔍 Buscar' : '🔍 Código de barras'], ['manual', '✏️ Entrada manual'], ['csv', '📄 Importar CSV']].map(([k, l]) => `<button data-tab="${k}" class="${addTab === k ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        ${group() === 'book' ? `<input type="hidden" id="addColl" value="${esc(cid)}">
          <div class="add-format">
            <label class="switch"><input type="checkbox" id="addPhysical" ${addPhysical ? 'checked' : ''}><i></i><b>📕 Libro físico</b></label>
            <span class="muted" id="addPhysicalHint">${addPhysical ? 'Los libros que añadas se marcarán como <b>físicos</b>.' : 'Desactivado: los libros que añadas serán <b>digitales</b>.'}</span>
            <span class="add-kind"><b>Tipo:</b> <select id="addKind">${Object.entries(BOOK_KINDS).map(([k, v]) => `<option value="${k}" ${addKind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></span>
          </div>
          <p class="muted" style="margin-top:0">Los libros nuevos van a <b>🔖 Quiero leer</b>. Al poner las fechas de lectura pasan a Leyendo o Leído.</p>` : `<div style="max-width:320px">
          <label class="field"><span>Colección destino</span><select class="input" id="addColl">${groupCollections().map((c) => `<option value="${c.id}" ${c.id === cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
        </div>`}
        <div id="addPane"></div>
      </div>
      <div class="recent" id="recent"></div>`;
    $$('.tabs button', root).forEach((b) => (b.onclick = () => { addTab = b.dataset.tab; renderAdd(root); }));
    $('#addColl', root).onchange = (e) => { setCollection(e.target.value); save(); };
    const phys = $('#addPhysical', root);
    if (phys) phys.onchange = () => {
      addPhysical = phys.checked;
      $('#addPhysicalHint', root).innerHTML = addPhysical ? 'Los libros que añadas se marcarán como <b>físicos</b>.' : 'Desactivado: los libros que añadas serán <b>digitales</b>.';
    };
    if ($('#addKind', root)) $('#addKind', root).onchange = (e) => { addKind = e.target.value; };
    const pane = $('#addPane', root);
    if (addTab === 'search') addSearchPane(pane);
    if (addTab === 'manual') addManualPane(pane);
    if (addTab === 'csv') addCsvPane(pane);
    renderRecent();
  }

  function renderRecent() {
    const el = $('#recent');
    const mine = recentlyAdded.filter((it) => it.type === group());
    if (!el || !mine.length) return;
    el.innerHTML = `<h2>Añadidos en esta sesión (${mine.length})</h2>
      <div class="covers">${mine.slice(0, 24).map((it) => `<div class="cover-item" data-item="${it.id}">${coverHtml(it)}<div class="cover-title">${esc(it.title)}</div><div class="cover-sub">${authorLinks(it)}</div></div>`).join('')}</div>`;
    el.onclick = (e) => { const c = e.target.closest('[data-item]'); if (c) openItem(c.dataset.item); };
  }

  async function addItem(data) {
    const it = await api('POST', '/items', { collectionId: $('#addColl').value, type: group(), physical: group() === 'book' && addPhysical, ...(group() === 'book' ? { bookKind: addKind } : {}), ...data });
    state.items.unshift(it);
    recentlyAdded.unshift(it);
    renderRecent();
    toast(`«${it.title}» añadido`);
    return it;
  }

  async function addItemsBulk(list, collectionId = $('#addColl').value) {
    const { items } = await api('POST', '/items/bulk', { items: list.map((it) => ({ ...it, collectionId })) });
    state.items.unshift(...items);
    recentlyAdded.unshift(...items);
    renderRecent();
    return items;
  }

  function addSearchPane(pane) {
    if (group() !== 'book') {
      pane.innerHTML = `
        <p class="muted" style="margin-top:0">Escanea o escribe el <b>código de barras (EAN / UPC)</b>. Se crea el ítem con ese código y se abre la ficha para completar el resto de datos.
        No hay búsqueda automática de ${T().plural.toLowerCase()}.</p>
        <div class="add-row">
          <input class="input" id="isbnIn" placeholder="EAN / UPC — p. ej. 0045496590420" inputmode="numeric" autofocus>
          <button class="btn" id="isbnBtn">Añadir</button>
        </div>`;
      const isbnIn = $('#isbnIn');
      const go = () => {
        const code = cleanIsbn(isbnIn.value);
        if (!code) return;
        if (state.items.some((x) => cleanIsbn(x.isbn) === code && x.collectionId === $('#addColl').value) && !confirm(`Ya tienes un ítem con el código ${code} en esta colección. ¿Añadir otra entrada?`)) return;
        isbnIn.value = '';
        openEditor({ ...blankFromAdd(), isbn: code }, { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } });
      };
      $('#isbnBtn').onclick = go;
      isbnIn.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      return;
    }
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
      results.innerHTML = `<p class="muted">Buscando en ${esc(metaSourceNames())}…</p>`;
      let data;
      try {
        const res = await metaLookup({ isbn: code });
        data = res.data.title ? { ...res.data, isbn: code } : null;
        if (!data) results.dataset.report = sourcesReport(res.sources);
      } catch (e) {
        results.innerHTML = `<p class="overdue">No se pudo consultar el servidor.</p>`;
        return;
      }
      results.innerHTML = '';
      if (!data) { results.innerHTML = `<p class="muted" style="font-size:13px">${results.dataset.report || ''}</p><p>No se encontró el ISBN <b>${esc(code)}</b>. <a href="#" id="manualFromIsbn">Añadirlo manualmente</a>.</p>`; $('#manualFromIsbn').onclick = (e) => { e.preventDefault(); openEditor({ ...blankFromAdd(), isbn: code }, { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } }); }; return; }
      if (state.items.some((x) => cleanIsbn(x.isbn) === code && x.collectionId === $('#addColl').value) && !confirm(`Ya tienes un ítem con el ISBN ${code} en esta colección. ¿Añadir otra entrada?`)) return;
      await addItem(data);
      isbnIn.value = '';
      isbnIn.focus();
    };
    const doKw = async () => {
      const q = kwIn.value.trim();
      if (!q) return;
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
            await addItem(await enrich(found[+b.dataset.add]));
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
    return { id: uid(), collectionId: $('#addColl').value, type: group(), title: '', creators: '', isbn: '', publisher: '', publishDate: '', length: '', description: '', cover: '', tags: [], status: 'notbegun', rating: 0, notes: '', copies: 1, group: '', added: today(), readStart: '', readEnd: '', seriesComplete: false, physical: group() === 'book' && addPhysical, seriesOrder: '', genres: [], bookKind: group() === 'book' ? addKind : '' };
  }

  function addManualPane(pane) {
    pane.innerHTML = `<p class="muted" style="margin-top:0">${group() === 'book' ? 'Para antigüedades, ediciones raras o cualquier libro que no aparezca en la búsqueda.' : `Rellena a mano los datos del ${T().label.toLowerCase()}.`}</p>
      <button class="btn" id="openManual">✏️ Abrir formulario</button>`;
    $('#openManual').onclick = () => openEditor(blankFromAdd(), { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } });
  }

  function addCsvPane(pane) {
    pane.innerHTML = `
      <p class="muted" style="margin-top:0">Admite la <b>exportación CSV de Libib</b> tal cual: cada fila va a su grupo según <code>item_type</code> y se omiten las que ya tienes (mismo ISBN).
      También vale cualquier CSV en UTF-8 con cabecera. Columnas reconocidas:
      <code>title, creators, ean_isbn13, upc_isbn10, publisher, publish_date, length_of, description, tags, ${group() === 'book' ? 'abandoned, read_start, read_end, series_order, series_complete, physical, book_kind' : 'status'}, genres, rating, notes, copies, group</code>.
      ${group() === 'book' ? '<code>book_kind</code>: novela, novela ligera, manga o cómic (vacío = el tipo elegido arriba).' : ''}
      ${group() === 'book' ? 'Fechas en formato AAAA-MM-DD. El estado sale de las fechas de lectura.' : ''}
      Las filas sin <code>item_type</code> se importan como ${T().plural.toLowerCase()}.</p>
      <div class="add-row"><input class="input" type="file" id="csvFile" accept=".csv,text/csv"><button class="btn secondary" id="csvTpl">Descargar plantilla</button></div>
      <div id="csvPreview"></div>`;
    $('#csvTpl').onclick = () => download('plantilla.csv', group() === 'book'
      ? 'title,creators,ean_isbn13,publisher,publish_date,length_of,tags,read_start,read_end,abandoned,rating,notes,copies,group,series_order,series_complete,physical\n"Ejemplo","Autora Ejemplo",9780000000000,Editorial,2020,250,"etiqueta1, etiqueta2",2026-01-05,2026-01-20,no,4,,1,"Mi saga",1.5,no,sí\n'
      : 'title,creators,ean_isbn13,publisher,publish_date,length_of,tags,status,rating,notes,copies,group\n"Ejemplo","Creador Ejemplo",0000000000000,Editorial,2020,60,"etiqueta1, etiqueta2",notbegun,4,,1,\n', 'text/csv');
    $('#csvFile').onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = ''; // así se puede volver a elegir el mismo archivo
      if (!file) return;
      csvImport(file, $('#csvPreview'), {
        defaultType: group(),
        defaultPhysical: () => addPhysical,
        defaultKind: () => addKind,
        collectionFor: (t) => (t === group() ? $('#addColl').value : currentCollectionId(t)),
        onDone: () => renderSideNav(group(), 'anadir'),
      });
    };
  }

  // Importación CSV (Libib, la exportación de esta app o un CSV propio): vista previa y alta.
  // Cada fila va a su grupo según item_type; sin esa columna, a defaultType.
  async function csvImport(file, previewEl, { defaultType, collectionFor, onDone, defaultPhysical = () => false, defaultKind = () => 'novel' }) {
    const all = csvToItems(parseCsv(await file.text()), defaultType);
    // duplicado = mismo ISBN; sin ISBN, mismo título y autor
    const keyOf = (t, x) => t + ':' + (cleanIsbn(x.isbn) || norm(x.title).trim() + '|' + norm(x.creators).trim());
    const known = new Set(state.items.map((x) => keyOf(x.type, x)));
    const plan = {}; let dup = 0, unknown = 0;
    for (const it of all) {
      if (it.type === null) { unknown++; continue; }
      const t = it.type || defaultType;
      if (known.has(keyOf(t, it))) { dup++; continue; }
      known.add(keyOf(t, it));
      (plan[t] = plan[t] || []).push({ ...it, type: t, physical: it.physical ?? (t === 'book' && defaultPhysical()), bookKind: t === 'book' ? (it.bookKind || defaultKind()) : '' });
    }
    const total = Object.values(plan).reduce((n, l) => n + l.length, 0);
    const byState = (l) => Object.entries(BOOK_STATES).map(([k, st]) => [st.label, l.filter((x) => x.bookState === k).length]).filter(([, n]) => n);
    previewEl.innerHTML = total
      ? `<p><b>${total}</b> ítem${total === 1 ? '' : 's'} listo${total === 1 ? '' : 's'} para importar de <b>${esc(file.name)}</b>:</p>
         <ul class="import-plan">${Object.entries(plan).map(([t, l]) => `<li>${TYPES[t].icon} <b>${l.length}</b> ${(l.length === 1 ? TYPES[t].label : TYPES[t].plural).toLowerCase()}${t === 'book' ? ` (${byState(l).map(([lbl, n]) => `${n} ${lbl.toLowerCase()}`).join(', ')})` : ` → colección «${esc(collection(collectionFor(t))?.name)}»`}</li>`).join('')}
           ${dup ? `<li class="muted">${dup} omitidos: ya están en la biblioteca (mismo ISBN, o mismo título y autor)</li>` : ''}
           ${unknown ? `<li class="muted">${unknown} omitidos: tipo no admitido (películas, música…)</li>` : ''}</ul>
         <p class="muted" style="margin-bottom:6px">Vista previa:</p>
         <table class="list-table"><thead><tr><th>Título</th><th>Creador</th><th class="hide-sm">Serie</th><th class="hide-sm">Páginas</th><th class="hide-sm">Tipo</th><th class="hide-sm">Formato</th><th>Estado</th></tr></thead><tbody>
         ${Object.values(plan).flat().slice(0, 5).map((it) => `<tr><td>${esc(it.title)}</td><td>${esc(it.creators)}</td><td class="hide-sm">${esc(it.group)}</td><td class="hide-sm">${esc(it.length)}</td><td class="hide-sm">${it.type === 'book' ? kindTag(it) : ''}</td><td class="hide-sm">${it.type === 'book' ? formatTag(it) : ''}</td><td>${esc(statusNames(it.type)[it.type === 'book' ? it.bookState : it.status])}</td></tr>`).join('')}</tbody></table>
         <div class="detail-actions"><button class="btn" data-csv-go>Importar ${total} ítem${total === 1 ? '' : 's'}</button><button class="btn secondary" data-csv-cancel>Cancelar</button></div>`
      : `<p class="overdue">No hay nada que importar de <b>${esc(file.name)}</b>${dup ? `: los ${dup} ítems ya están en la biblioteca` : ''}.</p>`;
    const cancel = previewEl.querySelector('[data-csv-cancel]');
    if (cancel) cancel.onclick = () => (previewEl.innerHTML = '');
    const go = previewEl.querySelector('[data-csv-go]');
    if (go) go.onclick = async () => {
      go.disabled = true;
      try {
        for (const [t, l] of Object.entries(plan)) await addItemsBulk(l.map(({ bookState, ...it }) => it), collectionFor(t));
        toast(`${total} ítems importados`); previewEl.innerHTML = '';
        if (onDone) onDone();
      } catch (err) { go.disabled = false; }
    };
  }

  // ---------------------------------------------------------------- Metadatos (cascada en el servidor)
  // Open Library → Google Books → Hardcover → Calibre-Web: solo los configurados y solo si falta algo.
  let metaSources = null;
  const META_FIELDS = { cover: 'Portada', title: 'Título', creators: 'Autor/es', publisher: 'Editorial', publishDate: 'Publicación', length: 'Páginas', description: 'Descripción', genres: 'Géneros', group: 'Serie', bookKind: 'Tipo de libro' };
  const metaSourceNames = () => (metaSources || [{ name: 'Open Library', configured: true }]).filter((s) => s.configured).map((s) => s.name).join(', ');
  async function loadMetaSources() { try { metaSources = await api('GET', '/metadata/sources'); } catch (e) { /* se reintenta luego */ } }
  const metaLookup = (q) => api('POST', '/metadata/lookup', q);
  const STATUS_TXT = { found: 'encontrado', not_found: 'sin resultados', skipped: 'no hacía falta', not_configured: 'no configurado', error: 'error' };
  const sourcesReport = (list) => list.filter((s) => s.status !== 'not_configured')
    .map((s) => `${s.name}: ${STATUS_TXT[s.status]}${s.status === 'found' && s.fields?.length ? ` (${s.fields.map((f) => META_FIELDS[f] || f).join(', ').toLowerCase()})` : ''}${s.error ? ` — ${esc(s.error)}` : ''}`).join(' · ');
  // completa un resultado de búsqueda (Open Library) con lo que falte
  async function enrich(data) {
    try {
      const have = Object.keys(data).filter((k) => (Array.isArray(data[k]) ? data[k].length : data[k]));
      const res = await metaLookup({ isbn: data.isbn, title: data.title, author: (data.creators || '').split(',')[0], have });
      const out = { ...data };
      for (const [k, v] of Object.entries(res.data)) if (!out[k] || (Array.isArray(out[k]) && !out[k].length)) out[k] = v;
      return out;
    } catch (e) { return data; }
  }

  // Ficha → «Completar metadatos»: muestra lo encontrado y aplica lo elegido
  async function openMetadata(id) {
    const it = item(id);
    openModal(`<h2>Completar metadatos</h2><p class="muted">Buscando «${esc(it.title)}» en ${esc(metaSourceNames())}…</p>`);
    const localCover = String(it.cover || '').startsWith('/covers/');
    // el tipo «novela» es el valor por defecto: se ofrece cambiarlo, desmarcado
    const has = (k) => (k === 'bookKind' ? true : k === 'cover' ? localCover : Array.isArray(it[k]) ? it[k].length : !!it[k]);
    let res;
    try {
      res = await metaLookup({ isbn: it.isbn, title: it.title, author: (it.creators || '').split(',')[0], have: Object.keys(META_FIELDS).filter(has) });
    } catch (e) { $('#modalBody').innerHTML = '<h2>Completar metadatos</h2><p class="overdue">No se pudo consultar el servidor.</p>'; return; }
    const d = res.data;
    const show = (k, v) => (k === 'cover' ? `<img class="meta-cover" src="${esc(v)}" alt="" onerror="this.replaceWith('—')">`
      : k === 'genres' ? v.map((g) => `<span class="tag genre">${esc(g)}</span>`).join(' ')
      : k === 'description' ? `<span class="meta-desc">${esc(v)}</span>`
      : k === 'bookKind' ? kindTag({ bookKind: v })
      : k === 'group' ? esc(v) + (d.seriesOrder ? ` · nº ${esc(d.seriesOrder)}` : '') : esc(v));
    const current = (k) => (k === 'bookKind' ? kindTag(it) : k === 'cover' ? (it.cover ? `<img class="meta-cover" src="${esc(coverUrl(it))}" alt="">${localCover ? '' : '<br><small class="muted">sin guardar</small>'}` : '—')
      : k === 'group' ? (it.group ? esc(it.group) + (it.seriesOrder ? ` · nº ${esc(it.seriesOrder)}` : '') : '—')
      : has(k) ? show(k, it[k]) : '—');
    // solo lo que aporta algo: se ocultan los valores iguales a los actuales («Nova» = «NOVA»)
    const same = (k) => has(k) && k !== 'cover' && norm([].concat(it[k]).join(',')).trim() === norm([].concat(d[k]).join(',')).trim();
    const rows = Object.keys(META_FIELDS).filter((k) => (Array.isArray(d[k]) ? d[k].length : d[k]) && !(k === 'group' && it.group) && !same(k));
    $('#modalBody').innerHTML = `<h2>Completar metadatos</h2>
      <p class="muted" style="font-size:13px">${sourcesReport(res.sources)}</p>
      ${rows.length ? `<form id="metaForm"><table class="list-table meta-table"><thead><tr><th></th><th>Campo</th><th>Ahora</th><th>Encontrado</th></tr></thead><tbody>
        ${rows.map((k) => `<tr><td><input type="checkbox" name="${k}" ${has(k) ? '' : 'checked'}></td><td><b>${META_FIELDS[k]}</b><br><small class="muted">${esc(res.from[k] || '')}</small></td>
          <td>${current(k)}</td><td>${show(k, d[k])}</td></tr>`).join('')}
        </tbody></table>
        <p class="muted" style="font-size:13px">Marcados: los campos vacíos. Marca los demás si quieres reemplazarlos. La portada se guarda en el servidor.</p>
        <div class="detail-actions"><button class="btn" type="submit">Aplicar</button><button class="btn secondary" type="button" id="metaBack">Volver</button></div></form>`
        : `<p>No se ha encontrado nada nuevo para este libro.</p><div class="detail-actions"><button class="btn secondary" type="button" id="metaBack">Volver</button></div>`}`;
    $('#metaBack').onclick = () => openItem(id);
    const f = $('#metaForm');
    if (f) f.onsubmit = async (e) => {
      e.preventDefault();
      const patch = {};
      rows.forEach((k) => { if (f[k].checked) patch[k] = d[k]; });
      if (patch.group && d.seriesOrder) patch.seriesOrder = d.seriesOrder;
      if (!Object.keys(patch).length) { openItem(id); return; }
      const btn = f.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'Guardando…';
      try {
        upsert(state.items, await api('PUT', `/items/${id}`, patch));
        if (patch.group) await reload();
        toast('Metadatos actualizados'); openItem(id); route();
      } finally { btn.disabled = false; }
    };
  }

  // ---------------------------------------------------------------- Open Library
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

  function csvToItems(rows, defaultType = group()) {
    if (rows.length < 2) return [];
    const head = rows[0].map((h) => norm(h).trim().replace(/\s+/g, '_'));
    const get = (r, ...keys) => { for (const k of keys) { const i = head.indexOf(k); if (i >= 0 && r[i]) return r[i].trim(); } return ''; };
    const statusMap = Object.fromEntries(Object.entries(STATUSES).flatMap(([k, v]) => [[k, k], [norm(v), k], [norm(v).replace(/\s/g, ''), k]]));
    statusMap['not begun'] = 'notbegun'; statusMap['in progress'] = 'inprogress';
    // AAAA-MM-DD, o DD/MM/AAAA y DD-MM-AAAA (día primero)
    const iso = (v) => {
      v = v.trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
      const m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
      return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
    };
    // item_type de Libib → grupo de esta app ('' = sin columna, null = no admitido)
    const typeOf = (v) => {
      const k = norm(v).replace(/[^a-z]/g, '');
      if (!k) return '';
      return { book: 'book', libro: 'book', boardgame: 'boardgame', juegodemesa: 'boardgame', videogame: 'videogame', game: 'videogame', videojuego: 'videogame' }[k] || null;
    };
    const yes = (v) => /^(1|true|s[ií]|yes|y)$/i.test(v.trim());
    const seriesCols = ['series_complete', 'seriescomplete', 'serie_completa'];
    const hasSeriesCol = seriesCols.some((c) => head.includes(c));
    const physCols = ['physical', 'fisico', 'formato', 'format'];
    return rows.slice(1).map((r) => {
      const type = typeOf(get(r, 'item_type', 'type', 'tipo'));
      const added = iso(get(r, 'added', 'fecha_alta'));  // (exportación propia: mismas columnas en camelCase)
      const status = yes(get(r, 'abandoned', 'abandonado')) ? 'abandoned' : statusMap[norm(get(r, 'status', 'estado')).trim()] || 'notbegun';
      let readStart = iso(get(r, 'read_start', 'readstart', 'began', 'inicio_lectura'));
      let readEnd = iso(get(r, 'read_end', 'readend', 'completed', 'fin_lectura'));
      if (type === 'book' || (type === '' && defaultType === 'book')) {
        // El estado de los libros sale de las fechas: si el CSV dice «completado» o
        // «en curso» sin fecha, se usa la fecha de alta para no perder el estado.
        const fallback = added || today();
        if (status === 'completed' && !readEnd) readEnd = readStart && readStart > fallback ? readStart : fallback;
        if (status === 'inprogress' && !readStart && !readEnd) readStart = fallback;
      }
      const review = get(r, 'review', 'resena');
      return {
      type,
      bookState: status === 'abandoned' ? 'abandoned' : readEnd ? 'completed' : readStart ? 'inprogress' : 'notbegun',
      added,
      title: get(r, 'title', 'titulo'),
      creators: get(r, 'creators', 'author', 'authors', 'autor'),
      isbn: get(r, 'ean_isbn13', 'upc_isbn10', 'isbn', 'upc', 'ean'),
      publisher: get(r, 'publisher', 'editorial'),
      publishDate: get(r, 'publish_date', 'publishdate', 'fecha'),
      length: get(r, 'length_of', 'length', 'pages', 'paginas'),
      // las descripciones copiadas de tiendas web suelen acabar en «Leer más»
      description: get(r, 'description', 'descripcion').replace(/\s*(Leer más|Read more)\.?\s*$/i, '').slice(0, 5000),
      tags: get(r, 'tags', 'etiquetas').split(',').map((s) => s.trim()).filter(Boolean),
      genres: get(r, 'genres', 'generos', 'genre', 'genero').split(',').map((s) => s.trim()).filter(Boolean),
      // tipo de libro: novel/novela, light_novel/novela ligera, manga, comic/cómic (vacío = el de por defecto)
      bookKind: ({ novel: 'novel', novela: 'novel', light_novel: 'light_novel', lightnovel: 'light_novel', novela_ligera: 'light_novel', light: 'light_novel', manga: 'manga', comic: 'comic', comics: 'comic' })[norm(get(r, 'book_kind', 'bookkind', 'tipo_libro', 'tipo_de_libro')).trim().replace(/[\s-]+/g, '_')] || '',
      status,
      readStart,
      readEnd,
      // solo si el CSV trae la columna: si no, cada libro hereda el valor de su serie
      ...(hasSeriesCol ? { seriesComplete: yes(get(r, ...seriesCols)) } : {}),
      seriesOrder: (() => { const o = parseSeriesOrder(get(r, 'series_order', 'seriesorder', 'orden_serie', 'numero_serie')); return o === null ? '' : o; })(),
      // físico/digital: solo si el CSV trae la columna (sí/no, o «físico»/«digital»)
      ...(physCols.some((c) => head.includes(c)) ? { physical: /^(1|true|s[ií]|yes|y|f[ií]sico|physical|papel|paper)$/i.test(get(r, ...physCols).trim()) } : {}),
      rating: Math.min(5, Math.max(0, Math.round((+get(r, 'rating') || 0) * 2) / 2)),
      notes: [get(r, 'notes', 'notas'), review && `Reseña: ${review}`].filter(Boolean).join('\n\n'),
      copies: +get(r, 'copies', 'copias') || 1,
      group: get(r, 'group', 'serie'),
      };
    }).filter((it) => it.title || it.isbn).map((it) => ({ ...it, title: it.title || `ISBN ${it.isbn}` }));
  }

  function toCsv(items) {
    const cols = ['type', 'title', 'creators', 'isbn', 'publisher', 'publishDate', 'length', 'group', 'seriesOrder', 'seriesComplete', 'physical', 'bookKind', 'genres', 'tags', 'status', 'readStart', 'readEnd', 'rating', 'copies', 'notes', 'description', 'added', 'collection'];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    return [cols.join(','), ...items.map((it) => cols.map((c) => q(c === 'tags' || c === 'genres' ? (it[c] || []).join(', ') : c === 'collection' ? collection(it.collectionId)?.name : it[c])).join(','))].join('\n');
  }

  // ---------------------------------------------------------------- Colecciones
  function renderCollections(root) {
    const cols = groupCollections();
    root.innerHTML = `
      <div class="page-head"><h1>Colecciones de ${T().plural.toLowerCase()}</h1>
        <form id="newColl" style="display:flex;gap:8px"><input class="input" name="name" placeholder="Nombre de la nueva colección" required maxlength="80"><button class="btn">+ Crear</button></form>
      </div>
      ${cols.length ? `<table class="list-table"><thead><tr><th>Nombre</th><th>Ítems</th><th></th></tr></thead><tbody>
        ${cols.map((c) => {
          const its = state.items.filter((i) => i.collectionId === c.id);
          return `<tr><td><a href="${link('catalogo')}" data-open="${c.id}"><b>${esc(c.name)}</b></a></td><td>${its.length}</td>
            <td style="text-align:right;white-space:nowrap"><button class="btn small secondary" data-rename="${c.id}">Renombrar</button>
            <button class="btn small secondary" data-export="${c.id}">Exportar CSV</button>
            ${cols.length > 1 ? `<button class="btn small danger" data-del="${c.id}">Eliminar</button>` : ''}</td></tr>`;
        }).join('')}</tbody></table>` : '<div class="card empty">Aún no hay colecciones.</div>'}
      <p class="muted">Las colecciones de este grupo solo contienen ${T().plural.toLowerCase()}. Cada grupo conserva al menos una colección. Máximo 100 colecciones en total.</p>`;
    $('#newColl', root).onsubmit = async (e) => {
      e.preventDefault();
      const c = await api('POST', '/collections', { name: e.target.name.value.trim(), type: group() });
      state.collections.push(c); setCollection(c.id); save(); renderCollections(root); toast('Colección creada');
    };
    root.onclick = async (e) => {
      const t = e.target.closest('[data-open],[data-rename],[data-export],[data-del]');
      if (!t) return;
      const { open, rename, export: exp, del } = t.dataset;
      if (open) { setCollection(open); ui().letter = ''; ui().tag = ''; save(); }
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
    const g = group();
    const loans = state.loans.filter((l) => item(l.itemId)?.type === g);
    const active = loans.filter((l) => !l.returned).sort((a, b) => a.due.localeCompare(b.due));
    const history = loans.filter((l) => l.returned).sort((a, b) => b.returned.localeCompare(a.returned)).slice(0, 30);
    const t = today();
    root.innerHTML = `
      <div class="page-head"><h1 class="title-add">Préstamos de ${T().plural.toLowerCase()}
        <button class="btn round" id="newLoan" title="Nuevo préstamo" aria-label="Nuevo préstamo">+</button></h1></div>
      <div class="stats">
        <div class="stat"><div class="n">${active.length}</div><div class="l">Prestados</div></div>
        <div class="stat"><div class="n overdue">${active.filter((l) => l.due < t).length}</div><div class="l">Vencidos</div></div>
        <div class="stat"><div class="n">${new Set(active.map(borrowerName)).size}</div><div class="l">Personas con préstamos</div></div>
        <div class="stat"><div class="n">${groupItems().filter((it) => (g !== 'book' || it.physical) && !activeLoan(it.id)).length}</div><div class="l">Disponibles${g === 'book' ? ' (físicos)' : ''}</div></div>
      </div>
      <h2 style="margin-top:24px">Préstamos activos</h2>
      ${active.length ? `<table class="list-table"><thead><tr><th>${T().label}</th><th>Prestado a</th><th class="hide-sm">Desde</th><th>Vence</th><th></th></tr></thead><tbody>
        ${active.map((l) => `<tr><td><a href="#" data-item="${l.itemId}">${esc(item(l.itemId)?.title)}</a></td><td>${esc(borrowerName(l))}</td>
          <td class="hide-sm">${fmtDate(l.out)}</td><td class="${l.due < t ? 'overdue' : ''}">${fmtDate(l.due)}${l.due < t ? ' (vencido)' : ''}</td>
          <td style="text-align:right;white-space:nowrap"><button class="btn small secondary" data-renew="${l.id}">Renovar</button> <button class="btn small" data-ret="${l.id}">Devolver</button></td></tr>`).join('')}
        </tbody></table>` : `<div class="card empty">No hay préstamos activos. Pulsa <b>+</b> para registrar uno.</div>`}
      <h2 style="margin-top:24px">Historial reciente</h2>
      ${history.length ? `<table class="list-table"><thead><tr><th>${T().label}</th><th>Prestado a</th><th class="hide-sm">Prestado</th><th>Devuelto</th></tr></thead><tbody>
        ${history.map((l) => `<tr><td>${esc(item(l.itemId)?.title ?? '(eliminado)')}</td><td>${esc(borrowerName(l))}</td><td class="hide-sm">${fmtDate(l.out)}</td><td>${fmtDate(l.returned)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted">Sin historial todavía.</p>'}`;
    $('#newLoan', root).onclick = () => openLoanDialog();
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
      <div class="page-head"><h1>Usuarios de préstamo</h1></div>
      <p class="muted" style="margin-top:-8px">Opcional: al registrar un préstamo el nombre se escribe a mano. Los nombres de esta lista se sugieren al escribirlo.</p>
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
    const items = groupItems();
    const count = (fn) => items.filter(fn).length;
    const byCollection = groupCollections().map((c) => [c.name, count((i) => i.collectionId === c.id)]);
    const byStatus = Object.entries(statusNames(group())).map(([k, v]) => [v, count((i) => i.status === k)]);
    const isBook = group() === 'book';
    const series = new Map();
    items.forEach((i) => { if (i.group) series.set(seriesKeyOf(i.group), i.seriesComplete); });
    const bySeries = [['Completas', [...series.values()].filter(Boolean).length], ['Incompletas', [...series.values()].filter((v) => !v).length], ['Standalone', count((i) => !i.group)]];
    const tagCount = {};
    items.forEach((i) => (i.genres || []).forEach((t) => (tagCount[t] = (tagCount[t] || 0) + 1)));
    const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const rated = items.filter((i) => i.rating);
    const bars = (rows) => { const max = Math.max(1, ...rows.map((r) => r[1])); return rows.map(([l, n]) => `<div class="bar-row"><span>${esc(l)}</span><div class="bar"><div style="width:${(n / max) * 100}%"></div></div><b>${n}</b></div>`).join(''); };
    root.innerHTML = `
      <h1>Panel · ${T().group}</h1>
      <div class="stats">
        <div class="stat"><div class="n">${items.length}</div><div class="l">Ítems</div></div>
        <div class="stat"><div class="n">${items.reduce((s, i) => s + (+i.copies || 1), 0)}</div><div class="l">Copias</div></div>
        ${isBook ? `<div class="stat"><div class="n">${count((i) => i.status === 'completed')}</div><div class="l">Leídos</div></div>` : `<div class="stat"><div class="n">${groupCollections().length}</div><div class="l">Colecciones</div></div>`}
        <div class="stat"><div class="n">${items.filter((i) => activeLoan(i.id)).length}</div><div class="l">Prestados</div></div>
        <div class="stat"><div class="n">${rated.length ? (rated.reduce((s, i) => s + i.rating, 0) / rated.length).toFixed(1) : '—'}</div><div class="l">Valoración media</div></div>
      </div>
      <div class="two-col">
        ${isBook ? `<div class="card"><h2>Por tipo de libro</h2>${bars(Object.entries(BOOK_KINDS).map(([k, v]) => [v, count((i) => kindOf(i) === k)]))}</div>` : ''}
        ${isBook ? `<div class="card"><h2>Series</h2>${bars(bySeries)}</div>` : `<div class="card"><h2>Por colección</h2>${bars(byCollection)}</div>`}
        <div class="card"><h2>Por estado</h2>${bars(byStatus)}</div>
        <div class="card"><h2>Géneros más frecuentes</h2>${topTags.length ? bars(topTags) : '<p class="muted">Sin géneros: usa «Completar metadatos».</p>'}</div>
        <div class="card"><h2>Últimos añadidos</h2>${items.length ? '' : '<p class="muted">Todavía no hay ítems.</p>'}${items.slice().sort((a, b) => b.added.localeCompare(a.added)).slice(0, 6).map((i) => `<div style="padding:5px 0;border-bottom:1px solid var(--line)"><a href="#" data-item="${i.id}">${esc(i.title)}</a> <span class="muted">· ${fmtDate(i.added)}</span></div>`).join('')}</div>
      </div>`;
    root.onclick = (e) => { const el = e.target.closest('[data-item]'); if (el) { e.preventDefault(); openItem(el.dataset.item); } };
  }

  // ---------------------------------------------------------------- Ajustes
  // Ajustes → «Completar toda la librería» (trabajo en segundo plano en el servidor)
  async function renderBulk(root) {
    await loadMetaSources();
    const box = $('#metaSources', root);
    if (!box) return;
    box.innerHTML = (metaSources || []).map((s) => `<span class="src ${s.configured ? 'on' : 'off'}">${s.configured ? '✓' : '✗'} ${esc(s.name)}</span>`).join('<span class="muted">→</span>')
      + `<div class="muted" style="font-size:12px;margin-top:6px;flex-basis:100%">Las fuentes se configuran en el archivo <code>.env</code> del servidor (ver README).</div>`;
    const paint = (st) => {
      if (!$('#bulkStatus', root)) return false;
      $('#bulkGo', root).hidden = st.running; $('#bulkStop', root).hidden = !st.running;
      const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
      $('#bulkStatus', root).innerHTML = st.running || st.finished ? `
        ${st.running ? `<div class="bar" style="margin-bottom:8px"><div style="width:${pct}%"></div></div>` : ''}
        <p style="margin:0">${st.running ? `Procesando ${st.done} de ${st.total}${st.current ? ` · <span class="muted">${esc(st.current)}</span>` : ''}` : st.finished === 'cancelled' ? `Detenido tras ${st.done} de ${st.total} libros.` : `Terminado: ${st.total} libros revisados.`}</p>
        <p class="muted" style="margin:4px 0 0">${st.updated} actualizados · ${st.covers} portadas guardadas · ${st.genres} con géneros nuevos${st.disabled.length ? ` · <span class="overdue">dejó de usar ${esc(st.disabled.join(', '))} por errores</span>` : ''}</p>
        ${st.errors.length ? `<details style="margin-top:6px"><summary class="muted">${st.errors.length} avisos</summary><ul class="muted" style="font-size:12px">${st.errors.slice(-15).map((e) => `<li>${esc(e)}</li>`).join('')}</ul></details>` : ''}` : '';
      return st.running;
    };
    const poll = async () => {
      let st;
      try { st = await api('GET', '/metadata/bulk'); } catch (e) { return; }
      if (paint(st)) setTimeout(poll, 2000);
      else if (st.finished) { await reload(); }
    };
    $('#bulkGo', root).onclick = async () => {
      if (!confirm('Se revisarán en segundo plano los libros a los que les falte algo. Puede tardar un rato (unos segundos por libro). Puedes seguir usando la web mientras tanto. ¿Empezar?')) return;
      paint(await api('POST', '/metadata/bulk')); setTimeout(poll, 1500);
    };
    $('#bulkStop', root).onclick = async () => { paint(await api('POST', '/metadata/bulk/cancel')); };
    poll();
  }

  function renderSettings(root, tab = 'general') {
    if (tab === 'usuarios') { renderPatrons(root); return; }
    root.innerHTML = `
      <h1>Datos y copias de seguridad</h1>
      <div class="two-col">
        <div class="card">
          <h2>Copia de seguridad</h2>
          <p class="muted">Los datos de los tres grupos se guardan en la base de datos SQLite del servidor (<code>biblioteca.db</code>). Exporta una copia para llevártelos a otro equipo.</p>
          <div class="detail-actions">
            <button class="btn" id="expJson">Exportar JSON</button>
            <button class="btn secondary" id="expCsv">Exportar todo a CSV</button>
            <label class="btn secondary">Importar JSON<input type="file" id="impJson" accept=".json,application/json" hidden></label>
          </div>
          <p class="muted" style="font-size:13px;margin-bottom:0">Importar JSON <b>reemplaza</b> toda la biblioteca por la copia.</p>
        </div>
        <div class="card">
          <h2>Zona de peligro</h2>
          <p class="muted">Restablece la biblioteca con los datos de ejemplo o bórrala por completo.</p>
          <div class="detail-actions">
            <button class="btn secondary" id="resetDemo">Cargar datos de ejemplo</button>
            <button class="btn danger" id="wipe">Borrar todo</button>
          </div>
        </div>
        <div class="card" style="grid-column:1 / -1">
          <h2>Metadatos y portadas</h2>
          <p class="muted">Busca en cascada lo que les falte a tus libros (portada, géneros, descripción, páginas, editorial, fecha) y guarda las portadas en el servidor. Nunca sobrescribe lo que ya tienen.</p>
          <div id="metaSources" class="meta-sources"></div>
          <div class="detail-actions" style="margin-top:0"><button class="btn" id="bulkGo">Completar toda la librería</button><button class="btn secondary" id="bulkStop" hidden>Detener</button></div>
          <div id="bulkStatus" style="margin-top:12px"></div>
        </div>
        <div class="card" style="grid-column:1 / -1">
          <h2>Importar CSV</h2>
          <p class="muted">Añade ítems desde un CSV sin borrar nada: la <b>exportación de Libib</b>, la de «Exportar todo a CSV» o uno propio.
          Cada fila va a su grupo según <code>item_type</code> (sin esa columna, a la librería) y se omiten los que ya tienes.</p>
          <div class="detail-actions" style="margin-top:0">
            <label class="btn">Importar CSV<input type="file" id="impCsv" accept=".csv,text/csv" hidden></label>
          </div>
          <div id="impCsvPreview" style="margin-top:14px"></div>
        </div>
      </div>`;
    const afterReplace = async (msg) => {
      ui().collections = {}; ui().letter = ''; ui().tag = ''; ui().q = '';
      await reload(); save(); toast(msg);
    };
    renderBulk(root);
    $('#expJson', root).onclick = async () => download(`biblioteca-${today()}.json`, JSON.stringify(await api('GET', '/export'), null, 2), 'application/json');
    $('#expCsv', root).onclick = () => download(`biblioteca-${today()}.csv`, toCsv(state.items), 'text/csv');
    $('#impCsv', root).onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) csvImport(file, $('#impCsvPreview', root), { defaultType: 'book', collectionFor: (t) => currentCollectionId(t) });
    };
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

  loadMetaSources();
  reload().then(migrateLegacy).then(() => { save(); if (!location.hash) location.replace(link('catalogo')); route(); }).catch(() => {
    $('#app').innerHTML = `<div class="card empty"><div class="big">🔌</div><h2>No se puede conectar con el servidor</h2>
      <p>Arranca la aplicación con <code>python3 server.py</code> y abre <a href="http://localhost:8000">http://localhost:8000</a>.</p></div>`;
  });
})();
