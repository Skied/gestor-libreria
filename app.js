/* Biblioteca — gestor de catálogo inspirado en Libib.
 * SPA sin dependencias: los datos se guardan en SQLite a través de server.py.
 * Se organiza en tres grupos (librería, juegos de mesa y videojuegos), cada uno
 * con su catálogo, alta de ítems, colecciones, préstamos y panel.
 * Búsqueda de metadatos de libros por ISBN / palabras clave mediante Open Library. */
(() => {
  'use strict';
  // lógica sin DOM (CSV, series…): está en logica.js para poder probarla (tests/logica.test.js)
  const { STATUSES, norm, parseSeriesOrder, seriesIndex, compareInSeries, parseCsv, csvToItems, lecturas, componerLecturas, finishedIn, yearsRead, yearSummary, pendingSummary, readDays, recomendar } = window.Logica;

  // ---------------------------------------------------------------- constantes
  const UI_KEY = 'biblioteca.ui.v1';
  // Grupos del menú superior: cada uno tiene un único tipo de ítem.
  const TYPES = {
    book: { slug: 'libros', group: 'Libros', label: 'Libro', plural: 'Libros', icon: '<i class="ic ic-book-open"></i>', creator: 'Autor/es', length: 'Páginas', code: 'ISBN', published: 'Publicación' },
    boardgame: { slug: 'juegos-de-mesa', group: 'Juegos de mesa', label: 'Juego de mesa', plural: 'Juegos de mesa', icon: '<i class="ic ic-meeple"></i>', creator: 'Diseñador/es', length: 'Duración (min)', code: 'EAN / UPC', published: 'Publicado' },
    videogame: { slug: 'videojuegos', group: 'Videojuegos', label: 'Videojuego', plural: 'Videojuegos', icon: '<i class="ic ic-gamepad"></i>', creator: 'Plataforma', length: 'Duración (h)', code: 'EAN / UPC', published: 'Publicado' },
  };
  const typeBySlug = (slug) => Object.keys(TYPES).find((k) => TYPES[k].slug === slug);
  // Libros: el estado no se elige, sale de las fechas de lectura (salvo «abandonado»)
  const BOOK_STATES = {
    notbegun: { label: 'Pendiente', slug: 'quiero-leer', icon: '<i class="dot dot-notbegun"></i>' },
    inprogress: { label: 'Leyendo', slug: 'leyendo', icon: '<i class="dot dot-inprogress"></i>' },
    completed: { label: 'Leído', slug: 'leido', icon: '<i class="dot dot-completed"></i>' },
    abandoned: { label: 'Abandonado', slug: 'abandonado', icon: '<i class="dot dot-abandoned"></i>' },
  };
  // Juegos de mesa y videojuegos: el estado se elige en la ficha (nombres de STATUSES)
  const GAME_STATES = Object.fromEntries(Object.entries({ notbegun: 'pendiente', inprogress: 'en-curso', completed: 'completado', abandoned: 'abandonado' })
    .map(([k, slug]) => [k, { label: STATUSES[k], slug, icon: `<i class="dot dot-${k}"></i>` }]));
  // una entrada del submenú por estado: { slug: { label, icon, status } }
  const stateSections = (states) => Object.fromEntries(Object.entries(states).map(([k, st]) => [st.slug, { label: st.label, icon: st.icon, status: k }]));
  // Submenú lateral, con el mismo orden en los tres grupos: catálogo, alta, lo propio del
  // grupo (deseados y próximos en libros, colecciones en juegos), estados, préstamos y panel.
  const SECTIONS = {
    catalogo: { label: 'Catálogo', icon: '<i class="ic ic-grid"></i>' },
    anadir: { label: 'Añadir ítems', icon: '<i class="ic ic-plus"></i>' },
    siguiente: { label: '¿A qué juego ahora?', icon: '<i class="ic ic-star"></i>' },
    colecciones: { label: 'Colecciones', icon: '<i class="ic ic-folders"></i>' },
    ...stateSections(GAME_STATES),
    prestamos: { label: 'Préstamos', icon: '<i class="ic ic-upload"></i>' },
    panel: { label: 'Panel', icon: '<i class="ic ic-chart"></i>' },
  };
  const BOOK_SECTIONS = {
    catalogo: SECTIONS.catalogo,
    anadir: SECTIONS.anadir,
    siguiente: { ...SECTIONS.siguiente, label: '¿Qué leo ahora?' },
    deseados: { label: 'Deseados', icon: '<i class="ic ic-wand"></i>', wish: true },
    proximos: { label: 'Próximos lanzamientos', icon: '<i class="ic ic-calendar"></i>', upcoming: true },
    ...stateSections(BOOK_STATES),
    'ya-leidos': { label: 'Marcar los que ya leí', hidden: true },   // se entra desde «Pendiente»
    prestamos: SECTIONS.prestamos,
    panel: SECTIONS.panel,
    resumen: { label: 'Resumen del año', icon: '<i class="ic ic-sparkles"></i>' },
  };
  // Tipo de libro: novela convencional, novela ligera, manga o cómic
  const BOOK_KINDS = { novel: 'Novela', light_novel: 'Novela ligera', manga: 'Manga', comic: 'Cómic' };
  const kindOf = (it) => (BOOK_KINDS[it.bookKind] ? it.bookKind : 'novel');
  const kindTag = (it) => `<span class="ktag k-${kindOf(it)}">${BOOK_KINDS[kindOf(it)]}</span>`;
  const sectionsFor = (g) => (g === 'book' ? BOOK_SECTIONS : SECTIONS);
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
    publishDate: 'Publicación',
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
  const stars = (r) => r ? '★'.repeat(Math.floor(r)) + (r % 1 ? '½' : '') + '<span style="color:var(--star-off)">' + '★'.repeat(5 - Math.ceil(r)) + '</span>' : '';

  // ---------------------------------------------------------------- tema claro / oscuro
  // «auto» sigue al sistema. index.html aplica el tema antes de pintar (sin destello).
  const THEMES = { auto: ['<i class="ic ic-contrast"></i>', 'Tema automático (según el sistema)'], claro: ['<i class="ic ic-sun"></i>', 'Tema claro'], oscuro: ['<i class="ic ic-moon"></i>', 'Tema oscuro'] };
  const THEME_KEY = 'biblioteca-tema';
  const darkMq = matchMedia('(prefers-color-scheme: dark)');
  let themePref = 'auto';
  try { if (THEMES[localStorage.getItem(THEME_KEY)]) themePref = localStorage.getItem(THEME_KEY); } catch (e) { /* sin almacenamiento */ }
  function applyTheme() {
    const dark = themePref === 'oscuro' || (themePref === 'auto' && darkMq.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e1319' : '#1f2a37');
    const b = $('#themeBtn');
    b.innerHTML = THEMES[themePref][0];
    b.title = `${THEMES[themePref][1]} · pulsa para cambiar`;
    b.setAttribute('aria-label', b.title);
  }
  $('#themeBtn').onclick = () => {
    const order = Object.keys(THEMES);
    themePref = order[(order.indexOf(themePref) + 1) % order.length];
    try { localStorage.setItem(THEME_KEY, themePref); } catch (e) { /* solo esta sesión */ }
    applyTheme();
    toast(THEMES[themePref][1]);
  };
  darkMq.addEventListener('change', applyTheme);
  applyTheme();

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
    // sin conexión, el service worker (sw.js) responde /state con la última copia guardada
    if (r.headers.get('X-Biblioteca-Cache')) toast('Sin conexión: se muestra la última copia (solo lectura)');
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
  // Ítems de la biblioteca (los «Deseados» —libros que aún no tienes— quedan fuera)
  const isOwned = (it) => it.type !== 'book' || it.owned !== false;
  const groupItems = (g = group()) => state.items.filter((it) => it.type === g && isOwned(it));
  const wishItems = () => state.items.filter((it) => it.type === 'book' && it.owned === false);
  const WISH_PRIORITIES = { high: 'Alta', medium: 'Media', low: 'Baja' };
  const priorityTag = (it) => (it.wishPriority ? `<span class="ptag p-${it.wishPriority}">${WISH_PRIORITIES[it.wishPriority]}</span>` : '');
  const fmtPrice = (v) => (v === '' || v == null ? '' : Number(v).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' }));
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
  const sections = { catalogo: renderLibrary, anadir: renderAdd, siguiente: renderNext, 'ya-leidos': renderAlreadyRead, deseados: renderWishlist, proximos: renderUpcoming, colecciones: renderCollections, prestamos: renderLending, panel: renderDashboard, resumen: renderYearSummary };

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
    if (section !== currentSection) { ui().letter = ''; ui().readPeriod = readPeriodNext || ''; readPeriodNext = null; currentSection = section; if (section === 'anadir') { addPhysical = false; addKind = 'novel'; addWish = addWishNext; addWishNext = false; } }
    fixedStatus = secs[section].status || '';
    renderSideNav(g, section);
    (fixedStatus ? renderLibrary : sections[section])(root);
  }
  let currentSection = '';
  let readPeriodNext = null; // periodo de lectura (AAAA o AAAA-MM) que pide el panel al ir a «Leído»
  let fixedStatus = ''; // vista de un estado (Pendiente, Leyendo… o, en juegos y videojuegos, En curso, Completado…)
  let filtersOpen = false; // en el móvil, el panel de filtros se pliega tras el botón junto al buscador
  window.addEventListener('hashchange', () => { closeModal(); setNav(false); route(); });

  // Móvil: el menú lateral (Catálogo, Añadir, Deseados…) se abre con el botón ☰
  function setNav(open) {
    $('#sidenav').classList.toggle('open', open);
    $('#navBackdrop').hidden = !open;
    $('#menuToggle').setAttribute('aria-expanded', String(open));
    $('#menuToggle').setAttribute('aria-label', open ? 'Cerrar menú' : 'Abrir menú');
    $('#menuToggle').textContent = open ? '✕' : '☰';
    document.body.classList.toggle('nav-open', open);
  }
  $('#menuToggle').addEventListener('click', () => setNav(!$('#sidenav').classList.contains('open')));
  $('#navBackdrop').addEventListener('click', () => setNav(false));
  $('#sidenav').addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#sidenav').classList.contains('open')) setNav(false); });
  window.matchMedia('(min-width: 901px)').addEventListener('change', (m) => { if (m.matches) setNav(false); });

  // Contadores de las pestañas de arriba: ítems de cada grupo (sin los deseados)
  function updateNavCounts() {
    $$('.mainnav a').forEach((a) => {
      let c = a.querySelector('.nav-count');
      if (!c) { c = document.createElement('span'); c.className = 'nav-count'; a.append(c); }
      c.textContent = groupItems(a.dataset.group).length;
    });
  }

  function renderSideNav(g, active) {
    updateNavCounts();
    const nav = $('#sidenav');
    if (!g) {
      nav.innerHTML = `<div class="side-title"><i class="ic ic-settings"></i> Ajustes</div>
        <a href="#/ajustes" class="${active === 'general' ? 'active' : ''}"><span class="side-icon"><i class="ic ic-save"></i></span> Datos y copias</a>
        <a href="#/ajustes/usuarios" class="${active === 'usuarios' ? 'active' : ''}"><span class="side-icon"><i class="ic ic-users"></i></span> Usuarios de préstamo</a>`;
      return;
    }
    const items = groupItems(g);
    const n = items.length;
    nav.innerHTML = `<div class="side-title">${TYPES[g].icon} ${TYPES[g].group}<small>${n} ítem${n === 1 ? '' : 's'}</small></div>
      ${Object.entries(sectionsFor(g)).filter(([, s]) => !s.hidden).map(([k, s]) => `${s.status && s.status === 'notbegun' ? '<div class="side-sep">Estados</div>' : ''}
        <a href="${link(k, g)}" class="${k === active ? 'active' : ''}"><span class="side-icon">${s.icon}</span> ${s.label}${s.status ? `<span class="side-count">${items.filter((i) => i.status === s.status).length}</span>` : s.wish ? `<span class="side-count">${wishItems().length}</span>` : s.upcoming ? `<span class="side-count">${upcomingList().length}</span>` : ''}</a>`).join('')}`;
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

  // nombre del filtro de la barra de letras según el orden («Año: 2026», no «Letra: 2026»)
  const letterLabel = (key) => (['added', 'publishDate', 'readStart', 'readEnd'].includes(key) ? 'Año'
    : { rating: 'Valoración', status: 'Estado', length: 'Páginas' }[key] || 'Letra');
  const SERIES_FILTER = { yes: 'Completas', no: 'Incompletas', unknown: 'Desconocidas' };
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
      (isBook || fixedStatus || u.allCollections || it.collectionId === cid) && // las vistas de estado abarcan todas las colecciones
      // al venir de una barra del panel se buscan lecturas de ese mes, aunque ahora se esté releyendo
      (fixedStatus ? it.status === fixedStatus || (fixedStatus === 'completed' && !!u.readPeriod) : !u.status || it.status === u.status) &&
      (!isBook || u.view !== 'summary' || it.physical) && // «Mi librería»: solo libros físicos
      (!u.tag || it.tags.includes(u.tag)) &&
      (!u.genre || (it.genres || []).includes(u.genre)) &&
      (!isBook || !u.kind || kindOf(it) === u.kind) &&
      (!u.author || authorsOf(it).some((a) => norm(a) === norm(u.author))) &&
      (!u.readPeriod || finishedIn([it], u.readPeriod).length > 0) &&
      (!isBook || u.view !== 'series' || !u.seriesState || (it.group && seriesStateOf(it) === u.seriesState)) &&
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
      root.innerHTML = `<div class="card empty"><div class="big"><i class="ic ic-folders"></i></div><h2>No tienes colecciones de ${T().plural.toLowerCase()}</h2>
        <p>Crea tu primera colección para empezar a catalogar.</p><a class="btn" href="${link('colecciones')}">Crear colección</a></div>`;
      return;
    }
    const scope = groupItems().filter((it) => (isBook || fixedStatus || u.allCollections || it.collectionId === cid) && (!fixedStatus || it.status === fixedStatus) && (!u.author || authorsOf(it).some((a) => norm(a) === norm(u.author))));
    const allTags = [...new Set(scope.flatMap((it) => it.tags))].sort((a, b) => a.localeCompare(b, 'es'));
    const allGenres = [...new Set(scope.flatMap((it) => it.genres || []))].sort((a, b) => a.localeCompare(b, 'es'));
    const preLetter = visibleItems({ ignoreLetter: true });
    const list = visibleItems();
    const copies = list.reduce((s, it) => s + (+it.copies || 1), 0);

    let letters;
    if (u.sort === 'title' || u.sort === 'creators') letters = ['#', ...'ABCDEFGHIJKLMNÑOPQRSTUVWXYZ'];
    else letters = [...new Set(preLetter.map((it) => letterOf(it, u.sort)))];
    const present = new Set(preLetter.map((it) => letterOf(it, u.sort)));

    const VIEWS = { cover: ['grid', 'Portadas'], list: ['list', 'Lista'], series: ['books', 'Series'], summary: isBook ? ['home', 'Mi librería'] : ['rows', 'Resumen'] };
    const activeFilters = [u.status && !fixedStatus, u.readPeriod, u.author, isBook && u.kind, isBook && u.view === 'series' && u.seriesState, u.genre, u.tag, u.letter].filter(Boolean).length;
    root.innerHTML = `
      <div class="toolbar">
        <div class="search-wrap">
          <input class="input" id="q" type="search" placeholder="${isBook || fixedStatus ? `Buscar en ${fixedStatus ? '«' + names[fixedStatus] + '»' : 'todos los libros'}` : `Buscar ${T().plural.toLowerCase()} en ${u.allCollections ? 'todas las colecciones' : 'la colección'}`}…" value="${esc(u.q)}" autocomplete="off">
          <div class="search-help" id="searchHelp" hidden>
            <b>Operadores de búsqueda</b>
            <div><code>title:dune</code> título · <code>author:orwell</code> autor/creador</div>
            <div><code>tag:fantasía</code> etiqueta · <code>isbn:978…</code> ${T().code}</div>
            <div><code>status:${isBook ? 'leyendo' : 'completado'}</code> · <code>group:saga</code> serie · <code>genre:fantasía</code></div>
            <div class="muted">Usa comillas para frases: <code>title:"el nombre"</code></div>
          </div>
        </div>
        <button class="filters-btn${activeFilters ? ' has' : ''}" id="filtersBtn" type="button" aria-controls="filtersPanel" aria-expanded="${filtersOpen}" title="Filtros y orden"><i class="ic ic-sliders"></i>${activeFilters ? `<span class="filters-n">${activeFilters}</span>` : ''}</button>
        ${isBook || fixedStatus
          ? `<div class="collection-title">${u.author ? `<i class="ic ic-pen"></i> ${esc(u.author)}${fixedStatus ? ` · ${names[fixedStatus]}` : ''}` : fixedStatus ? `<i class="dot dot-${fixedStatus}"></i> ${names[fixedStatus]}` : `<i class="ic ic-${VIEWS[u.view]?.[0] || 'grid'}"></i> <span class="ct-text">${VIEWS[u.view]?.[1] || 'Portadas'}</span>`}</div>`
          : `<div class="collection-title" title="Cambiar de colección">
          <i class="ic ic-folder"></i> <select id="collSel">${groupCollections().map((c) => `<option value="${c.id}" ${c.id === cid ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        </div>`}
        <span class="count-badge" title="${copies} copias en total">${list.length} ítem${list.length === 1 ? '' : 's'}</span>
        <div class="seg" id="viewSeg">
          ${(isBook ? ['cover', 'list', 'series', 'summary'] : ['cover', 'list', 'summary']).map((v) => `<button data-view="${v}" class="${u.view === v ? 'on' : ''}" title="${{ cover: 'Portadas', list: 'Lista', summary: isBook ? 'Mi librería: solo los libros físicos' : 'Resumen', series: 'Series' }[v]}"><i class="ic ic-${VIEWS[v][0]}"></i><span class="lbl"> ${VIEWS[v][1]}</span></button>`).join('')}
        </div>
      </div>
      ${isBook && fixedStatus === 'notbegun' && scope.length ? `<div class="toolbar-extra"><a class="btn small secondary" href="${link('ya-leidos')}"><i class="ic ic-check"></i> Marcar los que ya leí</a></div>` : ''}
      ${u.view === 'list' || (isBook && u.view === 'series') ? `<div class="toolbar-extra">
        ${isBook && u.view === 'series' ? '<button class="btn small secondary" id="checkSeries" type="button" title="Compara tus series con Hardcover"><i class="ic ic-check"></i> Comprobar series completas</button>' : ''}
        ${u.view === 'list' ? `<div class="cols-wrap"><button class="btn small secondary" id="colsBtn" type="button"><i class="ic ic-columns"></i> Columnas ▾</button>
          <div class="cols-menu" id="colsMenu" hidden>
            <div class="muted" style="font-size:12px;margin-bottom:6px">Siempre: Título, ${esc(T().creator)}, Fecha añadido, Estado y Géneros</div>
            ${listColumns().filter((c) => c.opt).map((c) => `<label><input type="checkbox" data-col="${c.id}" ${c.show ? 'checked' : ''}> ${c.optLabel || c.label}</label>`).join('')}
          </div></div>` : ''}
      </div>` : ''}
      <div class="filters-panel${filtersOpen ? ' open' : ''}" id="filtersPanel">
      <div class="filters-row">
        <div class="sort">
          <span class="muted">Ordenar:</span> <select id="sortSel">${Object.entries(sorts).map(([k, v]) => `<option value="${k}" ${u.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <button class="icon-btn" id="sortDir" title="Invertir orden">${u.dir === 1 ? '↑' : '↓'}</button>
        </div>
        ${fixedStatus ? '' : `<select id="fStatus"><option value="">Todos los estados</option>${Object.entries(names).map(([k, v]) => `<option value="${k}" ${u.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`}
        ${isBook ? `<select id="fKind"><option value="">Todos los tipos</option>${Object.entries(BOOK_KINDS).map(([k, v]) => `<option value="${k}" ${u.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select>` : ''}
        ${isBook && u.view === 'series' ? `<select id="fSeries"><option value="">Todas las series</option>${Object.entries(SERIES_FILTER).map(([k, v]) => `<option value="${k}" ${u.seriesState === k ? 'selected' : ''}>${v}</option>`).join('')}</select>` : ''}
        <select id="fGenre"><option value="">Todos los géneros</option>${allGenres.map((t) => `<option ${u.genre === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        ${allTags.length || u.tag ? `<select id="fTag"><option value="">Todas las etiquetas</option>${allTags.map((t) => `<option ${u.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}
        ${isBook || fixedStatus ? '' : `<label class="muted" style="font-size:13px;display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="allColl" ${u.allCollections ? 'checked' : ''}> Buscar en todas las colecciones</label>`}
        <span style="flex:1"></span>
        <a class="btn small" href="${link('anadir')}">+ Añadir ${T().plural.toLowerCase()}</a>
      </div>
      <div class="alpha">
        <button data-letter="" class="${!u.letter ? 'on' : ''}">Todo</button>
        ${letters.map((l) => `<button data-letter="${esc(l)}" class="${u.letter === l ? 'on' : ''}" ${present.has(l) ? '' : 'disabled'}>${esc(l)}</button>`).join('')}
      </div>
      </div>
      ${activeFilters ? `<div class="chips-row">
        ${u.status && !fixedStatus ? `<span class="chip">${names[u.status]}<button data-clear="status">×</button></span>` : ''}
        ${u.readPeriod ? `<span class="chip">Leídos en ${esc(periodLabel(u.readPeriod))}<button data-clear="readPeriod" title="Quitar filtro">×</button></span>` : ''}
        ${u.author ? `<span class="chip">${esc(T().creator.replace('/es', ''))}: ${esc(u.author)}<button data-clear="author" title="Quitar filtro">×</button></span>` : ''}
        ${isBook && u.kind ? `<span class="chip">Tipo: ${BOOK_KINDS[u.kind]}<button data-clear="kind">×</button></span>` : ''}
        ${isBook && u.view === 'series' && u.seriesState ? `<span class="chip">Series: ${SERIES_FILTER[u.seriesState].toLowerCase()}<button data-clear="seriesState">×</button></span>` : ''}
        ${u.genre ? `<span class="chip">Género: ${esc(u.genre)}<button data-clear="genre">×</button></span>` : ''}
        ${u.tag ? `<span class="chip">#${esc(u.tag)}<button data-clear="tag">×</button></span>` : ''}
        ${u.letter ? `<span class="chip">${letterLabel(u.sort)}: ${esc(u.letter)}<button data-clear="letter">×</button></span>` : ''}
      </div>` : ''}
      <div id="items">${itemsHtml(list)}</div>`;

    // eventos
    $('#filtersBtn', root).onclick = (e) => {
      filtersOpen = !filtersOpen;
      $('#filtersPanel', root).classList.toggle('open', filtersOpen);
      e.currentTarget.setAttribute('aria-expanded', String(filtersOpen));
    };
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
    if ($('#fSeries', root)) $('#fSeries', root).onchange = (e) => set('seriesState', e.target.value);
    if ($('#allColl', root)) $('#allColl', root).onchange = (e) => set('allCollections', e.target.checked);
    $$('#viewSeg button', root).forEach((b) => (b.onclick = () => set('view', b.dataset.view)));
    if ($('#checkSeries', root)) $('#checkSeries', root).onclick = () => openSeriesCheck(root);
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
        const next = SERIES_STATE[SERIES_STATE[seriesStateOf(it)].next];
        await api('PUT', `/items/${it.id}`, { seriesComplete: next.value });
        await reload();
        toast(`Serie «${it.group}» marcada como ${next.label.toLowerCase()}`);
        renderLibrary(root);
        return;
      }
      const el = e.target.closest('#items [data-item]');
      if (el) openItem(el.dataset.item, idsIn($('#items', root)));
    };
  }

  function itemsHtml(list) {
    if (!list.length) {
      if (group() === 'book' && ui().view === 'summary') {
        return `<div class="empty"><div class="big"><i class="ic ic-home"></i></div><h2>No hay libros físicos que mostrar</h2>
          <p>«Mi librería» solo muestra los libros marcados como <b>físicos</b>. Márcalos en su ficha con <b>Editar → Libro físico</b>.</p></div>`;
      }
      return `<div class="empty"><div class="big"><i class="ic ic-inbox"></i></div><h2>No hay ítems que mostrar</h2>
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
    { id: 'title', label: 'Título', cell: (it) => `<b>${esc(it.title)}</b>${activeLoan(it.id) ? ' <span class="status" style="background:var(--amber-bg);color:var(--amber-fg)">Prestado</span>' : ''}` },
    { id: 'creators', label: () => T().creator, cell: (it) => authorLinks(it) },
    { id: 'added', label: 'Fecha añadido', cls: 'nowrap', cell: (it) => fmtDate(it.added) },
    { id: 'status', label: 'Estado', cell: (it) => `<span class="status status-${it.status}">${statusLabel(it)}</span>` },
    { id: 'genres', label: 'Géneros', cell: (it) => (it.genres || []).map((g) => `<span class="tag genre">${esc(g)}</span>`).join(' ') },
    { id: 'kind', label: 'Tipo', opt: true, books: true, cell: (it) => kindTag(it) },
    { id: 'format', label: 'Formato', opt: true, books: true, cell: (it) => formatTag(it) },
    { id: 'readStart', label: 'Inicio de lectura', opt: true, books: true, cls: 'nowrap', cell: (it) => (it.readStart ? fmtDate(it.readStart) : '') },
    { id: 'readEnd', label: 'Fin de lectura', opt: true, books: true, cls: 'nowrap', cell: (it) => (it.readEnd ? fmtDate(it.readEnd) : it.readUndated ? '<span class="muted">sin fecha</span>' : '') },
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

  // Píldora de estado de las portadas: icono y color según el estado (Deseado si aún no se tiene)
  const STATUS_ICON = { completed: 'check-circle', inprogress: 'book-open', notbegun: 'clock', abandoned: 'ban' };
  // «Leído ×2» si se ha leído más de una vez; «Releyendo» si no es la primera
  const readLabel = (it) => {
    const n = it.type === 'book' ? lecturas(it).length : 0;
    return it.status === 'completed' && n > 1 ? `${statusLabel(it)} ×${n}` : it.status === 'inprogress' && n ? 'Releyendo' : esc(statusLabel(it) || '');
  };
  const statusPill = (it) => isOwned(it)
    ? `<span class="pill pill-${it.status}"><i class="ic ic-${STATUS_ICON[it.status] || 'clock'}"></i> ${readLabel(it)}</span>`
    : '<span class="pill pill-wish"><i class="ic ic-wand"></i> Deseado</span>';
  const ratingLine = (it) => (it.rating ? `<div class="cover-rating"><span class="star">★</span> ${String(it.rating).replace('.', ',')}</div>` : '');

  // Botón rápido de lectura: solo en libros propios sin las fechas rellenas (y no abandonados).
  // 'start' → pone hoy como inicio; 'end' → pone hoy como fin; '' → no se muestra.
  const readActOf = (it) => it.type !== 'book' || !isOwned(it) || it.status === 'abandoned' || it.readEnd || it.readUndated ? '' : it.readStart ? 'end' : 'start';
  async function markRead(id) {
    const act = readActOf(item(id));
    if (!act) return;
    upsert(state.items, await api('PUT', `/items/${id}`, act === 'start' ? { readStart: today() } : { readEnd: today() }));
    toast(act === 'start' ? 'Lectura empezada hoy' : 'Lectura terminada hoy');
    route();
  }
  // Otras acciones de lectura de la ficha
  async function setReading(id, patch, msg) {
    upsert(state.items, await api('PUT', `/items/${id}`, patch));
    toast(msg);
    route();
  }
  const markUndated = (it) => setReading(it.id, { readUndated: true }, 'Leído, sin fecha');
  // la lectura actual pasa a las anteriores y empieza otra hoy
  const startReread = (it) => setReading(it.id, { pastReads: lecturas(it), readStart: today(), readEnd: '', readUndated: false }, 'Relectura empezada hoy');
  // sin lectura actual, el servidor recupera la última terminada
  const cancelReread = (it) => setReading(it.id, { status: 'notbegun', readStart: '', readEnd: '', readUndated: false }, 'Relectura cancelada: vuelve a Leído');
  // Lecturas en la ficha: dos líneas si solo hay una; si hay más, una tabla
  function readingsHtml(it) {
    const rows = [...lecturas(it).map((l) => [l.start, l.end ? fmtDate(l.end) : 'sin fecha'])];
    if (it.status === 'abandoned') rows.push([it.readStart, 'abandonada']);
    else if (it.status === 'inprogress') rows.push([it.readStart, 'en curso']);
    if (rows.length < 2) {
      const line = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : '');
      return line('Inicio de lectura', it.readStart && fmtDate(it.readStart)) + line('Fin de lectura', it.readEnd ? fmtDate(it.readEnd) : it.readUndated ? 'Leído, sin fecha' : '');
    }
    return `<dt>Lecturas</dt><dd><table class="reads"><thead><tr><th></th><th>Inicio</th><th>Fin</th></tr></thead><tbody>
      ${rows.map(([a, b], i) => `<tr><td>${i + 1}.ª</td><td>${a ? fmtDate(a) : '–'}</td><td>${b}</td></tr>`).join('')}</tbody></table></dd>`;
  }
  const readBtnHtml = (it) => {
    const act = readActOf(it);
    return !act ? '' : act === 'start'
      ? `<button type="button" class="read-flag" data-read="${it.id}" title="Empezar: poner hoy como inicio de lectura" aria-label="Empezar a leer"><i class="ic ic-book-open"></i></button>`
      : `<button type="button" class="read-flag end" data-read="${it.id}" title="Terminado: poner hoy como fin de lectura" aria-label="Marcar como terminado"><i class="ic ic-check"></i></button>`;
  };
  // en captura para que el clic no llegue a la tarjeta y no abra la ficha
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-read]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    b.disabled = true;
    markRead(b.dataset.read).catch(() => { b.disabled = false; });
  }, true);

  const coverItemHtml = (it, extra = '') => `<div class="cover-item" data-item="${it.id}">
      ${coverHtml(it, extra + readBtnHtml(it) + (it.type === 'book' && kindOf(it) !== 'novel' ? `<span class="kind-flag k-${kindOf(it)}">${BOOK_KINDS[kindOf(it)]}</span>` : ''))}
      <div class="cover-title">${esc(it.title)}</div>
      <div class="cover-sub">${authorLinks(it)}</div>
      ${ratingLine(it)}
      <div class="cover-meta">${statusPill(it)}</div></div>`;

  // ---------------------------------------------------------------- ¿Qué leo ahora? / ¿A qué juego ahora?
  // Tres pendientes, cada uno por un motivo distinto (Logica.recomendar). Los descartados
  // no vuelven a salir hasta que se acaban o se recarga la web.
  const nextSkipped = new Set();
  const NEXT_KINDS = { serie: ['ic-books', 'Sigue la serie'], gusto: ['ic-star', 'A tu gusto'], espera: ['ic-clock', 'Lleva esperando'] };
  function pickNext() {
    const lists = recomendar(groupItems(), { hoy: today(), disponible: (it) => !activeLoan(it.id) });
    const choose = () => {
      const used = new Set(), out = [];
      // una de cada lista y, si alguna está vacía, se completa con las otras
      for (const kind of ['serie', 'gusto', 'espera', 'gusto', 'espera', 'serie', 'serie']) {
        const x = out.length < 3 && lists[kind].find(({ it }) => !used.has(it.id) && !nextSkipped.has(it.id));
        if (x) { used.add(x.it.id); out.push({ ...x, kind }); }
      }
      return out;
    };
    let picks = choose();
    if (!picks.length && nextSkipped.size) { nextSkipped.clear(); picks = choose(); }
    const total = new Set(Object.values(lists).flat().map((x) => x.it.id)).size;
    return { picks, more: total > picks.length };
  }
  // Calibre-Web antepone «TAGS: … SERIES: … [n]» a la sinopsis: ya se ve en la tarjeta
  function synopsis(it) {
    let t = String(it.description || '').trim();
    if (/^TAGS: /.test(t)) {
      t = t.slice(6);
      const tags = (it.genres || []).join(', ');
      if (tags && t.startsWith(tags)) t = t.slice(tags.length).trim();
    }
    return t.replace(/^.{0,200}?SERIES: .{1,120}?\[[\d.]+\]\s*/, '').trim();
  }
  function renderNext(root) {
    const isBook = group() === 'book';
    const { picks, more } = pickNext();
    const facts = (it) => [isBook || group() === 'boardgame' ? authorLinks(it) : esc(it.creators),
      it.length ? `${esc(it.length)} ${isBook ? 'páginas' : group() === 'videogame' ? 'horas' : 'min'}` : '', it.group ? `${esc(it.group)}${it.seriesOrder ? ` nº ${esc(it.seriesOrder)}` : ''}` : ''].filter(Boolean).join(' · ');
    root.innerHTML = `
      <div class="page-head"><h1>${sectionsFor(group()).siguiente.label}</h1>
        ${more && picks.length ? '<button class="btn secondary" type="button" id="nextAll"><i class="ic ic-refresh"></i> Otras propuestas</button>' : ''}</div>
      ${picks.length ? `<div class="next-list">${picks.map(({ it, motivos, kind }) => `<article class="next-card">
          <div class="next-kind"><i class="ic ${NEXT_KINDS[kind][0]}"></i> ${NEXT_KINDS[kind][1]}</div>
          <button type="button" class="next-cover" data-item="${it.id}" aria-label="Ver la ficha de ${esc(it.title)}">${coverHtml(it)}</button>
          <div class="next-body"><h2>${esc(it.title)}</h2><div class="muted next-facts">${facts(it)}</div>
            <ul>${motivos.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
            ${synopsis(it) ? `<p class="next-desc">${esc(synopsis(it))}</p>` : ''}</div>
          <div class="next-actions"><button class="btn" type="button" data-next-start="${it.id}"><i class="ic ${isBook ? 'ic-book-open' : 'ic-check'}"></i> Empezar</button>
            ${more ? `<button class="btn secondary" type="button" data-next-skip="${it.id}">Otro</button>` : ''}</div></article>`).join('')}</div>`
        : `<div class="card empty"><div class="big"><i class="ic ic-star"></i></div><h2>No hay pendientes que proponer</h2>
          <p>Aquí salen ${T().plural.toLowerCase()} en estado <b>Pendiente</b> que se puedan empezar ya. <a href="${link('anadir')}">Añadir ${T().plural.toLowerCase()}</a></p></div>`}`;
    const all = $('#nextAll', root);
    if (all) all.onclick = () => { picks.forEach(({ it }) => nextSkipped.add(it.id)); renderNext(root); };
    root.onclick = async (e) => {
      const start = e.target.closest('[data-next-start]'), skip = e.target.closest('[data-next-skip]'), card = e.target.closest('[data-item]');
      if (skip) { nextSkipped.add(skip.dataset.nextSkip); renderNext(root); return; }
      if (card) { openItem(card.dataset.item, picks.map(({ it }) => it.id)); return; }
      if (!start) return;
      start.disabled = true;
      try {
        const it = item(start.dataset.nextStart);
        upsert(state.items, await api('PUT', `/items/${it.id}`, isBook ? { readStart: today() } : { status: 'inprogress' }));
        toast(`«${it.title}» pasa a ${statusNames(group()).inprogress}`);
        route();
      } catch (err) { start.disabled = false; }
    };
  }

  // ---------------------------------------------------------------- marcar de golpe los que ya leí
  // Pendientes agrupados por autor o por serie, con casillas: pasan a «Leído, sin fecha».
  const already = { sel: new Set(), q: '', genre: '', by: 'autor', undo: [] };
  function renderAlreadyRead(root) {
    const A = already;
    const pending = groupItems('book').filter((it) => it.status === 'notbegun');
    const ids = new Set(pending.map((it) => it.id));
    A.sel.forEach((id) => { if (!ids.has(id)) A.sel.delete(id); });
    const genres = [...new Set(pending.flatMap((it) => it.genres || []))].sort((a, b) => a.localeCompare(b, 'es'));
    root.innerHTML = `
      <div class="page-head"><h1>Marcar los que ya leí</h1><a class="btn secondary" href="${link('quiero-leer')}">Volver a Pendiente</a></div>
      <p class="muted">Señala los libros que leíste hace tiempo. Pasan a <b>Leído, sin fecha</b>: cuentan como leídos, pero no en las gráficas por mes ni en el resumen del año.</p>
      <div id="alUndo"></div>
      <div class="al-tools">
        <input class="input" id="alQ" type="search" placeholder="Buscar título, autor o serie…" value="${esc(A.q)}" autocomplete="off">
        <select class="input" id="alBy" aria-label="Agrupar"><option value="autor">Por autor</option><option value="serie" ${A.by === 'serie' ? 'selected' : ''}>Por serie</option></select>
        <select class="input" id="alGenre" aria-label="Género"><option value="">Todos los géneros</option>${genres.map((g) => `<option ${g === A.genre ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
      </div>
      <div id="alList"></div>
      <div class="al-bar"><span id="alCount"></span><button class="btn secondary" type="button" id="alNone">Quitar selección</button><button class="btn" type="button" id="alGo">Marcar como leídos</button></div>`;
    if (A.undo.length) {
      $('#alUndo', root).innerHTML = `<div class="card al-undo"><span>${A.undo.length === 1 ? '1 libro marcado como leído.' : `${A.undo.length} libros marcados como leídos.`}</span> <button class="btn small secondary" type="button" id="alBack">Deshacer</button></div>`;
      $('#alBack', root).onclick = (e) => send(e.target, A.undo, true);
    }
    const paintBar = () => {
      const n = A.sel.size;
      $('#alCount', root).textContent = n === 1 ? '1 seleccionado' : `${n} seleccionados`;
      $('#alGo', root).disabled = $('#alNone', root).disabled = !n;
      $$('.al-group', root).forEach((g) => {
        const on = $$('[data-al]', g).filter((c) => c.checked).length, all = $('[data-al-all]', g);
        all.checked = on > 0 && on === $$('[data-al]', g).length; all.indeterminate = on > 0 && !all.checked;
      });
    };
    const paintList = () => {
      const q = parseQuery(A.q), groups = new Map();
      for (const it of pending) {
        if ((A.genre && !(it.genres || []).includes(A.genre)) || !matches(it, q)) continue;
        const name = A.by === 'serie' ? it.group || 'Sin serie' : authorsOf(it)[0] || 'Sin autor';
        const k = seriesKeyOf(name);
        if (!groups.has(k)) groups.set(k, { name, list: [] });
        groups.get(k).list.push(it);
      }
      const sorted = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
      sorted.forEach((g) => g.list.sort((a, b) => norm(a.group).localeCompare(norm(b.group)) || compareInSeries(a, b)));
      $('#alList', root).innerHTML = sorted.map((g) => `<section class="al-group"><label class="al-head"><input type="checkbox" data-al-all><b>${esc(g.name)}</b><span class="muted">${g.list.length}</span></label>
          ${g.list.map((it) => `<label class="al-row"><input type="checkbox" data-al="${it.id}" ${A.sel.has(it.id) ? 'checked' : ''}>
            ${coverUrl(it) ? `<img class="thumb" src="${esc(coverUrl(it))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<span class="thumb"></span>'}
            <span><b>${esc(it.title)}</b><small class="muted">${esc([A.by === 'serie' ? it.creators : '', it.group && `${it.group}${it.seriesOrder ? ` nº ${it.seriesOrder}` : ''}`].filter(Boolean).join(' · '))}</small></span></label>`).join('')}</section>`).join('')
        || `<div class="card empty"><p>${pending.length ? 'Ningún pendiente coincide con la búsqueda.' : 'No tienes libros pendientes.'}</p></div>`;
      paintBar();
    };
    async function send(btn, list, undo) {
      btn.disabled = true;
      try {
        const { items } = await api('POST', '/items/read-undated', { ids: list, undo });
        items.forEach((it) => upsert(state.items, it));
        A.undo = undo ? [] : items.map((it) => it.id);
        A.sel.clear();
        toast(undo ? 'Deshecho: vuelven a Pendiente' : `${items.length} marcado${items.length === 1 ? '' : 's'} como leído${items.length === 1 ? '' : 's'}`);
        route(); scrollTo(0, 0);
      } catch (e) { btn.disabled = false; }
    }
    paintList();
    let timer;
    $('#alQ', root).oninput = (e) => { A.q = e.target.value; clearTimeout(timer); timer = setTimeout(paintList, 150); };
    $('#alBy', root).onchange = (e) => { A.by = e.target.value; paintList(); };
    $('#alGenre', root).onchange = (e) => { A.genre = e.target.value; paintList(); };
    $('#alNone', root).onclick = () => { A.sel.clear(); paintList(); };
    $('#alGo', root).onclick = (e) => send(e.target, [...A.sel], false);
    $('#alList', root).onchange = (e) => {
      const boxes = e.target.dataset.al ? [e.target] : $$('[data-al]', e.target.closest('.al-group'));
      boxes.forEach((c) => { c.checked = e.target.checked; A.sel[c.checked ? 'add' : 'delete'](c.dataset.al); });
      paintBar();
    };
  }

  const formatTag = (it) => (it.physical ? '<span class="ftag physical"><i class="ic ic-book"></i> Físico</span>' : '<span class="ftag digital"><i class="ic ic-phone"></i> Digital</span>');

  // Etiqueta de serie: completa (verde), incompleta (rojo) o standalone (azul)
  // «Serie completa»: true, false o null (sin datos). Al pulsar la etiqueta: desconocido → completa → incompleta → desconocido
  const SERIES_STATE = {
    yes: { label: 'Completa', cls: 'complete', value: true, next: 'no' },
    no: { label: 'Incompleta', cls: 'incomplete', value: false, next: 'unknown' },
    unknown: { label: 'Desconocido', cls: 'unknown', value: null, next: 'yes' },
  };
  const seriesStateOf = (it) => (it.seriesComplete == null ? 'unknown' : it.seriesComplete ? 'yes' : 'no');
  function seriesTag(it, { toggle = false } = {}) {
    if (!it.group) return '<span class="stag standalone">Standalone</span>';
    const st = SERIES_STATE[seriesStateOf(it)];
    return toggle
      ? `<button class="stag ${st.cls}" data-series-toggle="${it.id}" title="Pulsa para marcarla como ${SERIES_STATE[st.next].label.toLowerCase()}">${st.label}</button>`
      : `<span class="stag ${st.cls}">${st.label}</span>`;
  }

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
      its.sort(compareInSeries);
      const first = its[0];
      return `<section class="series">
        <div class="series-head"><h3>${esc(first.group || first.title)}</h3>${seriesTag(first, { toggle: true })}
          <span class="muted">${its.length} libro${its.length === 1 ? '' : 's'}</span></div>
        <div class="covers">${its.map((it) => coverItemHtml(it, it.seriesOrder !== '' && it.seriesOrder != null ? `<span class="order-flag">#${esc(it.seriesOrder)}</span>` : '')).join('')}</div></section>`;
    }).join('')}</div>`;
  }

  // ------------------------------------------------- escáner de códigos de barras
  // Usa el BarcodeDetector nativo si lo hay (Chrome en Android); si no (Safari, Firefox),
  // carga bajo demanda un polyfill con ZXing en WebAssembly. La cámara exige HTTPS.
  const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
  const BARCODE_POLYFILL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3.2.2/dist/iife/ponyfill.js';
  let detectorPromise = null;
  const loadScript = (src) => new Promise((ok, ko) => {
    const el = document.createElement('script');
    el.src = src; el.onload = ok; el.onerror = () => ko(new Error('No se pudo cargar el lector de códigos (¿sin conexión a internet?).'));
    document.head.append(el);
  });
  function getDetector() {
    if (!detectorPromise) detectorPromise = (async () => {
      if (window.BarcodeDetector) {
        try {
          const supported = await window.BarcodeDetector.getSupportedFormats();
          const formats = BARCODE_FORMATS.filter((x) => supported.includes(x));
          if (formats.length) return new window.BarcodeDetector({ formats });
        } catch { /* sigue con el polyfill */ }
      }
      await loadScript(BARCODE_POLYFILL);
      return new window.BarcodeDetectionAPI.BarcodeDetector({ formats: BARCODE_FORMATS });
    })().catch((e) => { detectorPromise = null; throw e; });
    return detectorPromise;
  }

  /** Abre la cámara y devuelve el primer código EAN/UPC leído, o null si se cancela. */
  function scanBarcode() {
    return new Promise((resolve) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        alert('La cámara solo está disponible si abres la Biblioteca por HTTPS.');
        return resolve(null);
      }
      const dlg = document.createElement('dialog');
      dlg.className = 'scan-dlg';
      dlg.innerHTML = `<div class="scan-view"><video playsinline muted></video><div class="scan-guide"></div></div>
        <p class="scan-msg muted">Abriendo la cámara…</p>
        <div class="scan-actions"><button type="button" class="btn secondary">Cancelar</button></div>`;
      document.body.append(dlg);
      const video = $('video', dlg), msg = $('.scan-msg', dlg);
      let stream = null, done = false, timer = 0;
      const stop = (st) => st?.getTracks().forEach((t) => t.stop());
      const finish = (code) => {
        if (done) return;
        done = true; clearTimeout(timer); stop(stream);
        dlg.close(); dlg.remove(); resolve(code);
      };
      $('button', dlg).onclick = () => finish(null);
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
      dlg.addEventListener('keydown', (e) => e.stopPropagation()); // que Escape no cierre también la ficha
      dlg.showModal();
      (async () => {
        try {
          const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
          if (done) return stop(st);
          stream = st; video.srcObject = st;
          await video.play();
          msg.textContent = 'Cargando el lector…';
          const det = await getDetector();
          if (done) return;
          msg.textContent = 'Apunta al código de barras';
          const tick = async () => {
            if (done) return;
            try {
              if (video.readyState >= 2) {
                const hit = (await det.detect(video)).find((b) => /^\d{8,14}$/.test(b.rawValue));
                if (hit) { navigator.vibrate?.(80); return finish(hit.rawValue); }
              }
            } catch { /* fotograma ilegible: se reintenta */ }
            timer = setTimeout(tick, 120);
          };
          tick();
        } catch (e) {
          if (done) return;
          msg.textContent = e.name === 'NotAllowedError' ? 'Permiso de cámara denegado. Actívalo en los ajustes del navegador.'
            : e.name === 'NotFoundError' ? 'No se encontró ninguna cámara.' : (e.message || 'No se pudo abrir la cámara.');
          msg.classList.add('overdue');
        }
      })();
    });
  }
  const scanBtnHtml = (id) => `<button type="button" class="btn secondary scan-btn" id="${id}" title="Escanear con la cámara" aria-label="Escanear código de barras con la cámara"><i class="ic ic-camera"></i></button>`;

  // ---------------------------------------------------------------- modal
  function openModal(html) {
    detailId = null;
    $('#modalBody').innerHTML = html;
    $('#modalBody').scrollTop = 0;
    $('#modal').hidden = false;
    document.body.classList.add('modal-open');   // la página de detrás no se desplaza
  }
  function closeModal() { detailId = null; $('#modal').hidden = true; $('#modalBody').innerHTML = ''; document.body.classList.remove('modal-open'); }
  $('#modalClose').onclick = closeModal;
  $('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
    // en la ficha, ← y → pasan al anterior y al siguiente de la lista
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && detailId && !e.target.closest('input, select, textarea, dialog')) stepItem(e.key === 'ArrowRight' ? 1 : -1);
  });

  // Ficha: deslizar a la izquierda o a la derecha pasa al siguiente o al anterior de la lista desde la que se abrió
  let detailId = null, navList = [];
  const idsIn = (scope) => (scope ? [...new Set([...scope.querySelectorAll('[data-item]')].map((el) => el.dataset.item))] : []);
  function stepItem(dir) {
    const ids = navList.filter((id) => item(id));
    const i = ids.indexOf(detailId);
    const next = i < 0 ? null : ids[i + dir];
    const body = $('#modalBody');
    if (!next) {   // primero o último: un pequeño rebote
      body.classList.remove('swipe-edge'); void body.offsetWidth; body.classList.add('swipe-edge');
      return;
    }
    openItem(next);
    body.classList.remove('swipe-next', 'swipe-prev', 'swipe-edge'); void body.offsetWidth;
    body.classList.add(dir > 0 ? 'swipe-next' : 'swipe-prev');
  }
  (() => {
    let x0 = null, y0 = 0, t0 = 0;
    const m = $('#modal');
    m.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      x0 = e.touches.length === 1 && detailId && !e.target.closest('input, select, textarea, dialog, .detail-actions') ? t.clientX : null;
      y0 = t.clientY; t0 = Date.now();
    }, { passive: true });
    m.addEventListener('touchend', (e) => {
      if (x0 === null) return;
      const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 1.8 * Math.abs(dy) && Date.now() - t0 < 800) stepItem(dx < 0 ? 1 : -1);
    }, { passive: true });
  })();

  // ---------------------------------------------------------------- ficha de ítem
  function openItem(id, list) {
    const it = item(id);
    if (!it) return;
    if (list) navList = list;
    else if (!navList.includes(id)) navList = [id];
    const IT = TYPES[it.type], isBookItem = it.type === 'book';
    const loan = activeLoan(it.id);
    const row = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : '';
    const readAct = readActOf(it);
    openModal(`
      <div class="detail">
        <div class="detail-head">
          ${coverHtml(it)}
          <div class="detail-head-info">
            <h2>${esc(it.title)}</h2>
            <div class="detail-authors">${authorLinks(it)}</div>
            <div class="detail-state">${statusPill(it)}${isOwned(it) ? '' : ` ${priorityTag(it)}`}${it.rating ? ` <span class="stars">${stars(it.rating)}</span>` : ''}</div>
            ${isBookItem ? `<div class="detail-series"><i class="dot dot-series-${it.group ? SERIES_STATE[seriesStateOf(it)].cls : 'standalone'}" title="${it.group ? 'Serie ' + SERIES_STATE[seriesStateOf(it)].label.toLowerCase() : 'Standalone'}"></i>
              ${it.group ? `<button type="button" class="link-btn" data-act="series" title="Ver toda la serie">${esc(it.group)}${it.seriesOrder !== '' ? ` · nº ${esc(it.seriesOrder)}` : ''}</button>` : '<span class="muted">Standalone</span>'}</div>` : ''}
            ${isBookItem ? ((it.genres || []).length ? `<div class="detail-genres">${it.genres.slice(0, 5).map((t) => `<span class="tag genre">${esc(t)}</span>`).join('')}${it.genres.length > 5 ? `<span class="muted">+${it.genres.length - 5}</span>` : ''}</div>` : '')
              : `<div class="muted detail-where">${IT.icon} ${IT.label} · ${esc(collection(it.collectionId)?.name)}</div>`}
          </div>
        </div>
        <div>
          ${loan ? `<p style="background:var(--amber-bg);padding:10px;border-radius:6px;margin:12px 0 0"><i class="ic ic-upload"></i> Prestado a <b>${esc(borrowerName(loan))}</b> · devolver antes del ${fmtDate(loan.due)}</p>` : ''}
          <dl>
            ${isOwned(it) ? '' : row('Precio', fmtPrice(it.price)) + row('Fecha de salida', it.releaseDate && fmtDate(it.releaseDate) + (it.releaseDate > today() ? ' <span class="muted">(próximamente)</span>' : ''))}
            ${row(IT.code, esc(it.isbn))}
            ${row('Editorial', esc(it.publisher))}
            ${row(IT.published, esc(fmtPub(it.publishDate)))}
            ${row(IT.length, esc(it.length))}
            ${it.type === 'book' ? '' : row('Serie / grupo', esc(it.group))}
            ${it.type === 'book' ? row('Tipo', kindTag(it)) + (isOwned(it) ? row('Formato', formatTag(it)) : '') + readingsHtml(it) : ''}
            ${row('Añadido', fmtDate(it.added))}
            ${row('Copias', esc(it.copies))}
            ${isBookItem ? '' : row('Géneros', (it.genres || []).map((t) => `<span class="tag genre">${esc(t)}</span>`).join(' '))}
            ${row('Etiquetas', it.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(' '))}
            ${row('Notas', esc(it.notes))}
          </dl>
          ${isBookItem && it.status === 'notbegun' && isOwned(it) ? '<button type="button" class="btn small secondary" data-act="undated"><i class="ic ic-check"></i> Ya lo leí, no recuerdo cuándo</button>' : ''}
          ${isBookItem && isOwned(it) && it.status !== 'completed' && (it.pastReads || []).length ? '<button type="button" class="link-btn" style="margin-bottom:12px" data-act="unreread">Cancelar la relectura (vuelve a Leído)</button>' : ''}
          ${it.description ? `<div class="desc"><p class="desc-text clamp" id="descText">${esc(it.description)}</p><button type="button" class="link-btn desc-toggle" id="descToggle" data-act="desc" hidden>Ver descripción completa</button></div>` : ''}
          <div class="detail-actions tiles">
            ${isOwned(it) ? '' : '<button class="btn" data-act="own" title="Ya lo tengo: pasa a tu biblioteca"><i class="ic ic-check-circle"></i>Lo tengo</button>'}
            ${!readAct ? '' : readAct === 'start' ? '<button class="btn" data-act="read" title="Poner hoy como inicio de lectura"><i class="ic ic-book-open"></i>Empezar</button>'
              : '<button class="btn" data-act="read" title="Poner hoy como fin de lectura"><i class="ic ic-check-circle"></i>Terminado</button>'}
            ${isBookItem && isOwned(it) && it.status === 'completed' ? '<button class="btn secondary" data-act="reread" title="Volver a leer: empieza otra lectura hoy y conserva las anteriores"><i class="ic ic-refresh"></i>Releer</button>' : ''}
            <button class="btn ${isOwned(it) && !readAct ? '' : 'secondary'}" data-act="edit" title="Editar"><i class="ic ic-pencil"></i>Editar</button>
            ${it.type === 'book' || it.type === 'boardgame' || (it.type === 'videogame' && vgConfigured()) ? '<button class="btn secondary" data-act="meta" title="Completar metadatos"><i class="ic ic-search"></i>Metadatos</button>' : ''}
            ${!isOwned(it) ? '' : loan ? '<button class="btn secondary" data-act="return" title="Registrar devolución"><i class="ic ic-download"></i>Devuelto</button>'
              : it.type === 'book' && !it.physical ? '<button class="btn secondary" disabled title="Solo se prestan libros físicos"><i class="ic ic-upload"></i>Prestar</button>'
              : '<button class="btn secondary" data-act="lend" title="Prestar"><i class="ic ic-upload"></i>Prestar</button>'}
            <button class="btn danger" data-act="delete" title="Eliminar"><i class="ic ic-trash"></i>Eliminar</button>
          </div>
        </div>
      </div>`);
    detailId = it.id;
    // el botón de la descripción solo aparece si el texto pasa de cinco líneas
    const desc = $('#descText');
    if (desc && desc.scrollHeight > desc.clientHeight + 2) $('#descToggle').hidden = false;
    $('#modalBody').onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'desc') {
        const open = desc.classList.toggle('clamp') === false;
        $('#descToggle').textContent = open ? 'Ver menos' : 'Ver descripción completa';
      }
      if (act === 'series') openSeries(it.group, it.id);
      if (act === 'read') { await markRead(it.id); openItem(it.id); }
      if (act === 'undated') { await markUndated(it); openItem(it.id); }
      if (act === 'reread') { await startReread(it); openItem(it.id); }
      if (act === 'unreread') { await cancelReread(it); openItem(it.id); }
      if (act === 'edit') openEditor(it);
      if (act === 'meta') openMetadata(it.id);
      if (act === 'own') markOwned(it.id);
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

  // Toda la serie de un libro, en orden; al pulsar una portada se abre su ficha
  function openSeries(name, fromId) {
    const key = seriesKeyOf(name);
    const books = state.items.filter((x) => x.type === 'book' && x.group && seriesKeyOf(x.group) === key)
      .sort((a, b) => (seriesIndex(a) ?? 1e9) - (seriesIndex(b) ?? 1e9) || a.title.localeCompare(b.title, 'es'));
    const first = books[0] || {};
    const read = books.filter((b) => isOwned(b) && b.status === 'completed').length;
    openModal(`
      ${fromId ? '<button type="button" class="link-btn series-back" data-back>← Volver a la ficha</button>' : ''}
      <div class="series-head">
        <h2><i class="ic ic-books"></i> ${esc(first.group || name)}</h2>
        <div class="muted">${books.length} libro${books.length === 1 ? '' : 's'} · ${read} leído${read === 1 ? '' : 's'} ${seriesTag(first)}</div>
      </div>
      <div class="covers series-covers">${books.map((b) => coverItemHtml(b, b.seriesOrder !== '' && b.seriesOrder != null ? `<span class="order-flag">#${esc(b.seriesOrder)}</span>` : '')).join('')}</div>`);
    $('#modalBody').onclick = (e) => {
      if (e.target.closest('[data-back]')) return openItem(fromId);
      if (e.target.closest('.author-link')) return;
      const card = e.target.closest('[data-item]');
      if (card) openItem(card.dataset.item, idsIn($('#modalBody')));
    };
  }

  // fecha con botón para borrarla (el selector de fechas del móvil no tiene «borrar» en iOS)
  const dateField = (label, name, value) => `<div class="field"><span class="field-lbl">${esc(label)}</span>
      <div class="date-wrap"><input class="input" type="date" name="${name}" value="${esc(value || '')}">
      <button type="button" class="btn secondary date-clear" data-for="${name}" title="Borrar la fecha" aria-label="Borrar ${esc(label.toLowerCase())}">✕</button></div></div>`;

  function openEditor(it, { isNew = false, onSave } = {}) {
    it = it || { id: uid(), collectionId: currentCollectionId(), type: group(), title: '', creators: '', isbn: '', publisher: '', publishDate: '', length: '', description: '', cover: '', tags: [], status: 'notbegun', rating: 0, notes: '', copies: 1, group: '', added: today(), readStart: '', readEnd: '', seriesComplete: null, physical: false, seriesOrder: '', genres: [], bookKind: group() === 'book' ? addKind : '', owned: true, wishPriority: '', price: '', releaseDate: '' };
    let rating = it.rating || 0;
    const isBook = it.type === 'book';
    // series ya existentes: sugerencias y valor de «serie completa»
    const seriesOf = new Map();
    state.items.forEach((x) => { if (x.type === 'book' && x.group && x.id !== it.id) seriesOf.set(seriesKeyOf(x.group), x); });
    const bookFields = `
        <input type="hidden" name="collectionId" value="${esc(it.collectionId)}">
        <div class="wish-box">
          <label class="switch"><input type="checkbox" name="wish" ${isOwned(it) ? '' : 'checked'}><i></i><b><i class="ic ic-wand"></i> Deseado (aún no lo tengo)</b></label>
          <div class="grid-3" id="wishFields" ${isOwned(it) ? 'hidden' : ''}>
            <label class="field"><span>Prioridad</span><select class="input" name="wishPriority"><option value="">—</option>${Object.entries(WISH_PRIORITIES).map(([k, v]) => `<option value="${k}" ${it.wishPriority === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
            <label class="field"><span>Precio (€)</span><input class="input" name="price" inputmode="decimal" value="${esc(it.price ? String(it.price).replace('.', ',') : '')}" placeholder="p. ej. 18,95"></label>
            ${dateField('Fecha de salida', 'releaseDate', it.releaseDate)}
          </div>
        </div>
        <div class="grid-2">
          <label class="field"><span>Serie</span><input class="input" name="group" list="seriesNames" value="${esc(it.group)}" placeholder="Vacío = standalone">
            <datalist id="seriesNames">${[...seriesOf.values()].map((x) => `<option value="${esc(x.group)}">`).join('')}</datalist></label>
          <label class="field"><span>Nº en la serie</span><input class="input" name="seriesOrder" value="${esc(it.seriesOrder ?? '')}" inputmode="decimal" maxlength="7" placeholder="p. ej. 1, 0.5, 8.5" ${it.group ? '' : 'disabled'}>
            <small class="muted" id="orderHint" style="display:block;margin-top:4px">${it.group ? 'Orden dentro de la serie: hasta 3 cifras enteras y 3 decimales.' : 'Pon primero el nombre de la serie.'}</small></label>
          <label class="field"><span>Serie completa</span><select class="input" name="seriesComplete">${Object.entries({ unknown: 'Desconocido', yes: 'Sí', no: 'No' }).map(([k, v]) => `<option value="${k}" ${seriesStateOf(it) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <div class="field"><span class="field-lbl">Libro físico</span><label class="switch"><input type="checkbox" name="physical" ${it.physical ? 'checked' : ''}><i></i><b>${it.physical ? 'Sí' : 'No'}</b></label>
            <small class="muted" style="display:block;margin-top:4px">No = digital. Solo se prestan los físicos.</small></div>
          <label class="field"><span>Tipo de libro</span><select class="input" name="bookKind">${Object.entries(BOOK_KINDS).map(([k, v]) => `<option value="${k}" ${kindOf(it) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <div class="field"><span class="field-lbl">Abandonado</span><label class="switch"><input type="checkbox" name="abandoned" ${it.status === 'abandoned' ? 'checked' : ''}><i></i><b>${it.status === 'abandoned' ? 'Sí' : 'No'}</b></label></div>
        </div>
        <div class="field"><span class="field-lbl">Lecturas</span>
          <div id="readRows"></div>
          <button type="button" class="btn small secondary" id="readAdd"><i class="ic ic-plus"></i> Añadir otra lectura</button></div>`;
    // una fila por lectura; la vacía de un libro pendiente no cuenta
    const readRow = (l, i) => `<div class="read-row">
        <div class="read-row-head"><b></b><button type="button" class="link-btn" data-read-del>Quitar</button></div>
        <div class="grid-2">${dateField('Inicio', `rs${i}`, l.start)}${dateField('Fin', `re${i}`, l.end)}</div>
        <label class="check-row"><input type="checkbox" data-undated ${l.undated ? 'checked' : ''}> <span>Ya lo leí, no recuerdo cuándo lo terminé</span></label></div>`;
    openModal(`
      <h2>${isNew ? 'Nuevo ítem' : 'Editar ítem'}</h2>
      <form id="editForm">
        <div class="field"><span class="field-lbl">Portada</span>
          <div class="cover-edit">
            <div class="cover-prev" id="coverPrev"></div>
            <div class="cover-side">
              <div class="cover-btns">
                <label class="btn small secondary"><i class="ic ic-image"></i> Subir imagen<input type="file" accept="image/*" id="coverFile" hidden></label>
                <label class="btn small secondary cam-only"><i class="ic ic-camera"></i> Hacer foto<input type="file" accept="image/*" capture="environment" id="coverCam" hidden></label>
                <button type="button" class="btn small secondary" id="coverClear">Quitar</button>
              </div>
              <input class="input" name="cover" value="${esc(it.cover)}" placeholder="o pega la dirección de una imagen o un enlace de Amazon">
              <small class="muted" id="coverMsg"></small>
            </div>
          </div>
        </div>
        ${isBook ? '' : `<label class="field"><span>Colección (${TYPES[it.type].plural.toLowerCase()})</span><select class="input" name="collectionId">${groupCollections(it.type).map((c) => `<option value="${c.id}" ${c.id === it.collectionId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`}
        <label class="field"><span>Título *</span><input class="input" name="title" required value="${esc(it.title)}"></label>
        <div class="grid-2">
          <label class="field"><span>${TYPES[it.type].creator}</span><input class="input" name="creators" value="${esc(it.creators)}"></label>
          <label class="field"><span>${TYPES[it.type].code}</span><span class="scan-field"><input class="input" name="isbn" value="${esc(it.isbn)}">${scanBtnHtml('scanIsbn')}</span></label>
          <label class="field"><span>Editorial / estudio</span><input class="input" name="publisher" value="${esc(it.publisher)}"></label>
          <label class="field"><span>${TYPES[it.type].published}</span><input class="input" name="publishDate" value="${esc(it.publishDate)}" placeholder="AAAA o AAAA-MM-DD"></label>
          <label class="field"><span>${TYPES[it.type].length}</span><input class="input" name="length" value="${esc(it.length)}" ${isBook ? 'inputmode="numeric"' : ''}></label>
          ${isBook ? '' : `<label class="field"><span>Serie / grupo</span><input class="input" name="group" value="${esc(it.group)}"></label>
          <label class="field"><span>Estado</span><select class="input" name="status">${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}" ${k === it.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`}
        </div>
        ${isBook ? bookFields : ''}
        <div class="field ac-field"><span class="field-lbl">Géneros (separados por comas)</span><input class="input" name="genres" value="${esc((it.genres || []).join(', '))}" placeholder="p. ej. Fantasía, Romance" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false"><div class="ac-list" role="listbox" hidden></div></div>
        <label class="field"><span>Etiquetas (separadas por comas)</span><input class="input" name="tags" value="${esc(it.tags.join(', '))}"></label>
        <label class="field"><span>Descripción</span><textarea class="input" name="description" rows="3" maxlength="5000">${esc(it.description)}</textarea></label>
        <input type="hidden" name="notes" value="${esc(it.notes)}">
        <div class="rate-summary"><button type="button" class="btn secondary" id="rateBtn"></button><span class="muted" id="rateInfo"></span></div>
        <div class="detail-actions"><button class="btn" type="submit">Guardar</button><button class="btn secondary" type="button" id="cancelEdit">Cancelar</button></div>
      </form>
      <dialog class="rate-dlg" id="rateDlg">
        <form method="dialog" id="rateForm">
          <h3><i class="ic ic-star"></i> Valoración y notas</h3>
          <div class="field"><span class="field-lbl">Valoración</span>
            <div class="rate-row"><span class="rating-input big" id="ratingInput">${[1, 2, 3, 4, 5].map((n) => `<span data-n="${n}" role="button" aria-label="${n} estrellas">★</span>`).join('')}</span>
              <span class="muted" id="ratingText"></span> <button type="button" class="icon-btn muted" id="ratingClear">borrar</button></div>
            <small class="muted">Pulsa dos veces la misma estrella para poner media (★★★½).</small></div>
          <label class="field"><span>Notas</span><textarea class="input" id="notesInput" rows="6" placeholder="Tus notas sobre este libro…"></textarea></label>
          <div class="detail-actions"><button class="btn" value="ok" type="submit">Aceptar</button><button class="btn secondary" value="cancel" type="button" id="rateCancel">Cancelar</button></div>
        </form>
      </dialog>`);
    const f = $('#editForm');
    $('#scanIsbn').onclick = async (e) => {
      e.preventDefault();
      const code = await scanBarcode();
      if (code) { f.isbn.value = code; f.isbn.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    // Valoración y notas en su ventana: se guardan con el resto al pulsar «Guardar»
    const dlg = $('#rateDlg');
    let draft = rating;
    const summary = () => {
      const has = rating || f.notes.value.trim();
      $('#rateBtn').innerHTML = has ? '<i class="ic ic-star"></i> Editar valoración y notas' : '<i class="ic ic-star"></i> Añadir valoración y notas';
      $('#rateInfo').innerHTML = [rating ? `<span class="stars">${stars(rating)}</span>` : '', f.notes.value.trim() ? '<i class="ic ic-notes"></i> con notas' : ''].filter(Boolean).join(' · ');
    };
    const paint = () => {
      $$('#ratingInput span').forEach((s) => {
        const n = +s.dataset.n;
        s.classList.toggle('on', n <= Math.floor(draft));
        s.classList.toggle('half', n === Math.ceil(draft) && draft % 1 !== 0);
      });
      $('#ratingText').textContent = draft ? `${String(draft).replace('.', ',')} de 5` : 'Sin valorar';
    };
    summary();
    $('#rateBtn').onclick = () => { draft = rating; $('#notesInput').value = f.notes.value; paint(); dlg.showModal(); };
    $('#ratingInput').onclick = (e) => { const n = +e.target.dataset.n; if (n) { draft = draft === n ? n - 0.5 : n; paint(); } };
    $('#ratingClear').onclick = () => { draft = 0; paint(); };
    $('#rateCancel').onclick = () => dlg.close('cancel');
    dlg.addEventListener('close', () => {
      if (dlg.returnValue === 'ok') { rating = draft; f.notes.value = $('#notesInput').value; summary(); }
    });
    // Esc dentro de la ventana cierra solo la ventana, no la ficha
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
    if (isBook) {
      const hint = () => {
        $$('.switch', f).forEach((sw) => { if (!sw.closest('.wish-box')) sw.querySelector('b').textContent = sw.querySelector('input').checked ? 'Sí' : 'No'; });
      };
      hint();
      f.wish.addEventListener('change', () => { $('#wishFields').hidden = !f.wish.checked; });
      // lecturas
      const box = $('#readRows');
      let rowN = 0;
      const paintRows = () => $$('.read-row', box).forEach((r, i, all) => {
        $('b', r).textContent = `${i + 1}.ª lectura`;
        $('.read-row-head', r).hidden = all.length === 1;
        const [, end] = $$('input[type=date]', r), undated = $('[data-undated]', r).checked;
        if (undated) end.value = '';
        end.disabled = undated;
      });
      const addRow = (l) => {
        box.insertAdjacentHTML('beforeend', readRow(l, rowN++));
        $$('.date-clear', box.lastElementChild).forEach((b) => { b.onclick = () => { f[b.dataset.for].value = ''; }; });
        paintRows();
      };
      (it.pastReads || []).forEach((l) => addRow({ ...l, undated: !l.end }));
      if (!(it.pastReads || []).length || it.readStart || it.readEnd || it.readUndated) addRow({ start: it.readStart, end: it.readEnd, undated: it.readUndated });
      $('#readAdd').onclick = () => addRow({ start: '', end: '', undated: false });
      box.addEventListener('change', paintRows);
      box.addEventListener('click', (e) => { if (e.target.closest('[data-read-del]')) { e.target.closest('.read-row').remove(); paintRows(); } });
      [f.abandoned, f.physical, f.wish].forEach((el) => el.addEventListener('change', hint));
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
      f.group.addEventListener('change', () => { const x = seriesOf.get(seriesKeyOf(f.group.value)); if (x) f.seriesComplete.value = seriesStateOf(x); });
    }
    genreAutocomplete(f.genres, it.type);
    // Portada: subir una imagen o hacer una foto (se reduce en el navegador y se guarda en el servidor)
    const paintCover = () => {
      const v = f.cover.value.trim();
      const url = v || (isBook && it.isbn ? coverUrl({ ...it, cover: '' }) : '');
      $('#coverPrev').innerHTML = url ? `<img src="${esc(url)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'Sin portada'}))">` : '<span>Sin portada</span>';
    };
    paintCover();
    // un enlace de Amazon (también el corto que comparte su app) se convierte en su portada
    const isAmazon = (v) => /^https?:\/\/([\w-]+\.)*(amazon\.[a-z.]+|amzn\.[a-z]+|a\.co)(\/|$)/i.test(v);
    f.cover.addEventListener('change', async () => {
      const v = f.cover.value.trim(), msg = $('#coverMsg');
      if (!isAmazon(v)) { paintCover(); return; }
      const submit = f.querySelector('[type=submit]');
      msg.className = 'muted'; msg.textContent = 'Buscando la portada en Amazon…'; submit.disabled = true;
      try {
        const { cover } = await api('POST', '/covers/amazon', { link: v });
        f.cover.value = cover;
        msg.textContent = 'Portada de Amazon. Se guardará al pulsar «Guardar».';
      } catch (e) {
        f.cover.value = '';
        msg.className = 'overdue'; msg.textContent = e.message || 'No se pudo obtener la portada de Amazon';
      } finally { submit.disabled = false; paintCover(); }
    });
    $('#coverClear').onclick = () => { f.cover.value = ''; $('#coverMsg').textContent = ''; paintCover(); };
    const onPick = async (input) => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      const msg = $('#coverMsg');
      msg.className = 'muted'; msg.textContent = 'Subiendo…';
      const submit = f.querySelector('[type=submit]');
      submit.disabled = true;
      try {
        const data = await shrinkImage(file);
        const { cover } = await api('POST', '/covers', { data });
        f.cover.value = cover;
        msg.textContent = 'Portada subida. Se guardará al pulsar «Guardar».';
        paintCover();
      } catch (e) {
        msg.className = 'overdue'; msg.textContent = e.message || 'No se pudo subir la imagen';
      } finally { submit.disabled = false; }
    };
    $('#coverFile').onchange = (e) => onPick(e.target);
    $('#coverCam').onchange = (e) => onPick(e.target);
    $('#cancelEdit').onclick = () => (isNew ? closeModal() : openItem(it.id));
    // ✕ de las fechas: el selector del móvil no siempre deja borrarlas
    $$('.date-clear', f).forEach((b) => { b.onclick = () => { const el = f[b.dataset.for]; el.value = ''; el.dispatchEvent(new Event('change')); }; });
    f.onsubmit = async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      delete d.abandoned; delete d.seriesComplete; delete d.physical; delete d.wish;
      if (isBook) {
        Object.keys(d).forEach((k) => { if (/^r[se]\d+$/.test(k)) delete d[k]; });
        const reads = componerLecturas($$('.read-row', f).map((r) => {
          const [start, end] = $$('input[type=date]', r).map((el) => el.value);
          return { start, end, undated: $('[data-undated]', r).checked };
        }));
        if (reads.error) { toast(reads.error); return; }
        Object.assign(d, reads);
        d.status = f.abandoned.checked ? 'abandoned' : 'notbegun'; // el resto lo calcula el servidor
        d.seriesComplete = SERIES_STATE[f.seriesComplete.value].value;
        d.physical = f.physical.checked;
        d.owned = !f.wish.checked;
        if (d.owned) { d.wishPriority = ''; d.releaseDate = ''; }
        if (d.price && !/^\d+([.,]\d{1,2})?$/.test(d.price.trim().replace('€', '').trim())) { toast('Precio no válido: usa por ejemplo 18,95'); f.price.focus(); return; }
        const order = d.group.trim() ? parseSeriesOrder(f.seriesOrder.value) : '';
        if (order === null) { toast('Nº en la serie no válido: usa por ejemplo 1, 0.5, 8.5 o 100.100 (máx. 3 cifras enteras y 3 decimales)'); f.seriesOrder.focus(); return; }
        d.seriesOrder = order;
        if (!d.physical && activeLoan(it.id)) { toast('Está prestado: registra la devolución antes de marcarlo como digital'); return; }
      }
      const payload = { ...it, ...d, tags: d.tags.split(',').map((s) => s.trim()).filter(Boolean), genres: d.genres.split(',').map((s) => s.trim()).filter(Boolean), copies: Math.max(1, +it.copies || 1), rating };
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

  // Autocompletar géneros: sugiere los que ya existen en el grupo (sin tildes ni mayúsculas),
  // los más usados primero, y completa el género que se está escribiendo tras la última coma.
  function genreAutocomplete(input, type) {
    const list = input.parentElement.querySelector('.ac-list');
    const counts = new Map();
    state.items.forEach((x) => { if (x.type === type) (x.genres || []).forEach((g) => counts.set(g, (counts.get(g) || 0) + 1)); });
    const all = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'));
    let shown = [], active = -1;
    const parts = () => input.value.split(',');
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
    const paint = () => {
      const ps = parts(), cur = norm(ps[ps.length - 1]).trim();
      const used = new Set(ps.slice(0, -1).map((x) => norm(x).trim()));
      shown = all.filter(([g]) => !used.has(norm(g)) && (!cur || norm(g).includes(cur)) && norm(g) !== cur)
        .sort((a, b) => (cur ? norm(b[0]).startsWith(cur) - norm(a[0]).startsWith(cur) : 0)).slice(0, 8);
      if (!shown.length) return close();
      active = Math.min(active, shown.length - 1);
      list.innerHTML = shown.map(([g, n], i) => `<div class="ac-item ${i === active ? 'on' : ''}" role="option" data-i="${i}"><span>${esc(g)}</span><small>${n}</small></div>`).join('');
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
    };
    const pick = (i) => {
      const ps = parts();
      ps[ps.length - 1] = ' ' + shown[i][0];
      input.value = ps.map((x) => x.trim()).filter(Boolean).join(', ') + ', ';
      input.focus();
      active = -1; paint();
    };
    input.addEventListener('input', () => { active = -1; paint(); });
    input.addEventListener('focus', paint);
    input.addEventListener('keydown', (e) => {
      if (list.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % shown.length; paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + shown.length) % shown.length; paint(); }
      else if ((e.key === 'Enter' || e.key === 'Tab') && active >= 0) { e.preventDefault(); pick(active); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
    list.addEventListener('mousedown', (e) => { const el = e.target.closest('[data-i]'); if (el) { e.preventDefault(); pick(+el.dataset.i); } });
    input.addEventListener('blur', () => setTimeout(close, 120));
    // al guardar se quita la coma final que deja el autocompletado
    input.form?.addEventListener('submit', () => { input.value = input.value.replace(/[,\s]+$/, ''); }, true);
  }

  // Reduce una foto o imagen (lado mayor 1200 px, JPEG) antes de subirla. Si el navegador no
  // sabe abrirla (p. ej. HEIC en un ordenador), se envía tal cual y el servidor decide.
  async function shrinkImage(file, max = 1200) {
    const raw = () => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ko(new Error('No se pudo leer la imagen')); r.readAsDataURL(file); });
    if (file.size > 25 * 1024 * 1024) throw new Error('La imagen es demasiado grande (máx. 25 MB)');
    let img;
    try {
      img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = URL.createObjectURL(file); });
    } catch (e) {
      if (file.size > 8 * 1024 * 1024) throw new Error('Formato no compatible: usa JPG o PNG');
      return raw();
    }
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // fondo blanco para PNG transparentes
    g.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(img.src);
    return c.toDataURL('image/jpeg', 0.85);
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
  let addWish = false;      // «Añadir a Deseados»: lo que se añade aún no lo tienes
  let addWishNext = false;  // se activa al ir a Añadir desde Deseados

  function renderAdd(root) {
    const cid = currentCollectionId();
    root.innerHTML = `
      <h1>Añadir ${T().plural.toLowerCase()}</h1>
      <div class="card">
        <div class="tabs">
          ${[['search', group() === 'book' ? '<i class="ic ic-search"></i> Buscar' : '<i class="ic ic-search"></i> Código de barras'], ['manual', '<i class="ic ic-pencil"></i> Entrada manual'], ['csv', '<i class="ic ic-file"></i> Importar CSV']].map(([k, l]) => `<button data-tab="${k}" class="${addTab === k ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        ${group() === 'book' ? `<input type="hidden" id="addColl" value="${esc(cid)}">
          <div class="add-format">
            <label class="switch"><input type="checkbox" id="addPhysical" ${addPhysical ? 'checked' : ''}><i></i><b><i class="ic ic-book"></i> Libro físico</b></label>
            <span class="muted" id="addPhysicalHint">${addPhysical ? 'Los libros que añadas se marcarán como <b>físicos</b>.' : 'Desactivado: los libros que añadas serán <b>digitales</b>.'}</span>
            <label class="switch add-wish"><input type="checkbox" id="addWish" ${addWish ? 'checked' : ''}><i></i><b><i class="ic ic-wand"></i> Añadir a Deseados</b></label>
            <span class="add-kind"><b>Tipo:</b> <select id="addKind">${Object.entries(BOOK_KINDS).map(([k, v]) => `<option value="${k}" ${addKind === k ? 'selected' : ''}>${v}</option>`).join('')}</select></span>
          </div>
          <p class="muted" style="margin-top:0">${addWish ? 'Los libros que añadas irán a <b><i class="ic ic-wand"></i> Deseados</b>, no a tu biblioteca.' : 'Los libros nuevos van a <b><i class="dot dot-notbegun"></i> Pendiente</b>. Al poner las fechas de lectura pasan a Leyendo o Leído.'}</p>` : `<div style="max-width:320px">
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
    if ($('#addWish', root)) $('#addWish', root).onchange = (e) => { addWish = e.target.checked; renderAdd(root); };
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
    el.onclick = (e) => { const c = e.target.closest('[data-item]'); if (c) openItem(c.dataset.item, idsIn(el)); };
  }

  async function addItem(data) {
    const it = await api('POST', '/items', { collectionId: $('#addColl').value, type: group(), physical: group() === 'book' && addPhysical, ...(group() === 'book' ? { bookKind: addKind, owned: !addWish } : {}), ...data });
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

  // ------------------------------------------- juegos de mesa: GameUPC + BoardGameGeek
  // GameUPC traduce el código de barras a un juego de BGG; BGG da el resto (con token).
  let bgSources = null;
  async function loadBgSources() { try { bgSources = await api('GET', '/boardgames/sources'); } catch (e) { /* se reintenta luego */ } }
  const bgConfigured = (id) => !!bgSources?.find((x) => x.id === id && x.configured);
  const bgLookup = (q) => api('POST', '/boardgames/lookup', q);
  // Videojuegos: búsqueda por nombre en IGDB (videogames.py)
  let vgSources = null;
  async function loadVgSources() { try { vgSources = await api('GET', '/videogames/sources'); } catch (e) { /* se reintenta luego */ } }
  const vgConfigured = () => !!vgSources?.find((x) => x.id === 'igdb' && x.configured);
  const vgLookup = (q) => api('POST', '/videogames/lookup', q);
  const BG_FIELDS = ['title', 'creators', 'publisher', 'publishDate', 'length', 'description', 'cover', 'genres'];
  const bgPick = (d) => Object.fromEntries(BG_FIELDS.filter((k) => (Array.isArray(d[k]) ? d[k].length : d[k])).map((k) => [k, d[k]]));
  const candidatesHtml = (cands) => cands.map((c, i) => `<div class="result">
      ${c.thumb ? `<img class="box" src="${esc(c.thumb)}" alt="" referrerpolicy="no-referrer">` : '<div class="ph box"></div>'}
      <div class="info"><b>${esc(c.name)}</b><span class="muted">${[c.year ? esc(c.year) : '', c.platforms ? esc(c.platforms) : '', c.confidence != null ? `${c.confidence}% de confianza` : '', `<a href="${esc(c.url)}" target="_blank" rel="noopener">${c.igdbId ? 'IGDB' : 'BGG'} ↗</a>`].filter(Boolean).join(' · ')}</span></div>
      <button class="btn small" type="button" data-cand="${i}">Elegir</button></div>`).join('');
  // Lista de candidatos + caja para buscar por nombre. onChoose(candidato), onSearch(texto)
  function candidatePicker(box, res, { intro, upc, search, onChoose, onSearch, extra = '', canSearch = bgConfigured('bgg') || upc }) {
    box.innerHTML = `<p class="muted" style="font-size:13px">${sourcesReport(res.sources)}</p>
      ${res.candidates.length ? `<p>${intro}</p><div class="results">${candidatesHtml(res.candidates)}</div>` : `<p>No se ha encontrado ${upc ? `el código <b>${esc(upc)}</b>` : 'ningún juego'}.</p>`}
      ${canSearch ? `<div class="add-row" style="margin-top:14px"><input class="input" id="refineIn" value="${esc(search || '')}" placeholder="¿No está? Escribe el nombre del juego"><button class="btn secondary" type="button" id="refineBtn">Buscar</button></div>`
        : '<p class="muted" style="font-size:13px">Para buscar por nombre, configura <code>BIBLIOTECA_BGG_TOKEN</code> en el <code>.env</code> del servidor.</p>'}
      ${extra}`;
    $$('[data-cand]', box).forEach((b) => (b.onclick = () => { b.disabled = true; onChoose(res.candidates[+b.dataset.cand]); }));
    const ri = $('#refineIn', box);
    if (ri) {
      const go = () => ri.value.trim() && onSearch(ri.value.trim());
      $('#refineBtn', box).onclick = go;
      ri.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    }
  }

  // «Desde Amazon»: se pega lo que comparte la app o la web de Amazon (título y enlace).
  // El servidor saca el código y la portada (la ficha no se puede leer: Amazon la bloquea)
  // y cada grupo busca el resto por el título en sus fuentes. Ver amazon_share en server.py.
  const amazonRowHtml = () => `<div class="add-row">
      <input class="input" id="amzIn" placeholder="Pega aquí lo compartido desde Amazon (título y enlace)" autocomplete="off">
      <button class="btn secondary" id="amzBtn">Desde Amazon</button></div>`;
  function bindAmazon(pane, results, onShare) {
    const inp = $('#amzIn', pane);
    if (!inp) return;
    let busy = false;
    const go = async () => {
      const text = inp.value.trim();
      if (!text || busy) return;
      busy = true;
      results.innerHTML = '<p class="muted">Leyendo el enlace de Amazon…</p>';
      let r;
      try { r = await api('POST', '/amazon/share', { text }); } catch (e) { results.innerHTML = `<p class="overdue">${esc(e.message || 'No se pudo leer el enlace.')}</p>`; return; } finally { busy = false; }
      inp.value = '';
      if (!r.search && !r.title && !r.isbn) {     // solo el enlace, sin el nombre del producto
        results.innerHTML = `<p class="muted">Amazon no dice el nombre del producto (${esc(r.code)}): búscalo escribiendo el nombre.${r.cover ? ' Su portada se usará al elegir.' : ''}</p>`;
        const kw = $('#kwIn', pane); if (kw) kw.focus();
        return;
      }
      onShare(r);
    };
    $('#amzBtn', pane).onclick = go;
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    inp.addEventListener('paste', () => setTimeout(go, 0));     // al pegar, directamente
  }
  // portada y título de Amazon sobre lo encontrado en otra fuente (la portada es la de tu edición)
  const withAmazon = (data, amz) => (amz ? { ...data, title: data.title || amz.title, cover: amz.cover || data.cover || '' } : data);

  function addBoardgamePane(pane) {
    const bgg = bgConfigured('bgg');
    pane.innerHTML = `
      <p class="muted" style="margin-top:0">Escanea o escribe el <b>código de barras (EAN / UPC)</b>: se busca en GameUPC${bgg ? ' y BoardGameGeek' : ''} y se abre la ficha con lo encontrado.
      ${bgg ? 'También puedes buscar por <b>nombre</b>.' : 'Sin token de BoardGameGeek solo se rellenan título, año y portada.'}</p>
      <div class="add-row">
        <input class="input" id="isbnIn" placeholder="EAN / UPC — p. ej. 8436017220100" inputmode="numeric" autofocus>
        ${scanBtnHtml('scanBtn')}
        <button class="btn" id="isbnBtn">Buscar</button>
      </div>
      ${bgg ? `<div class="add-row">
        <input class="input" id="kwIn" placeholder="Nombre del juego — p. ej. Catan">
        <button class="btn secondary" id="kwBtn">Buscar</button>
      </div>` : ''}
      ${amazonRowHtml()}
      <div id="results"></div>`;
    const isbnIn = $('#isbnIn'), kwIn = $('#kwIn'), results = $('#results');
    const openNew = (data, upc) => openEditor({ ...blankFromAdd(), ...bgPick(data), isbn: upc || '' }, { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } });
    const run = async (q) => {
      results.innerHTML = '<p class="muted">Buscando…</p>';
      let res;
      try { res = await bgLookup(q); } catch (e) { results.innerHTML = `<p class="overdue">${esc(e.message || 'No se pudo consultar el servidor.')}</p>`; return; }
      if (res.bggId) { results.innerHTML = ''; openNew(withAmazon(res.data, q.amazon), q.upc); return; }
      candidatePicker(results, res, {
        intro: q.upc && !q.search ? `GameUPC no está seguro de qué juego es el código <b>${esc(q.upc)}</b>. Elige el tuyo:` : 'Elige el juego:',
        upc: q.upc, search: q.search,
        onSearch: (text) => run({ upc: q.upc, search: text }),
        onChoose: async (c) => {
          results.innerHTML = `<p class="muted">Cargando «${esc(c.name)}»…</p>`;
          let data = { title: c.name, publishDate: c.year, cover: c.image };
          try { const r = await bgLookup({ upc: q.upc, bggId: c.bggId }); if (r.data.title) data = r.data; } catch (e) { /* con lo básico */ }
          results.innerHTML = '';
          openNew(withAmazon(data, q.amazon), q.upc);
        },
        extra: `<p><a href="#" id="manualBg">No es ninguno: añadirlo ${q.amazon ? 'con los datos de Amazon' : 'a mano'}</a></p>`,
      });
      $('#manualBg').onclick = (e) => { e.preventDefault(); results.innerHTML = ''; openNew(withAmazon({}, q.amazon), q.upc); };
    };
    const go = () => {
      const code = cleanIsbn(isbnIn.value);
      if (!code) return;
      if (state.items.some((x) => cleanIsbn(x.isbn) === code && x.collectionId === $('#addColl').value) && !confirm(`Ya tienes un ítem con el código ${code} en esta colección. ¿Añadir otra entrada?`)) return;
      isbnIn.value = '';
      run({ upc: code });
    };
    $('#isbnBtn').onclick = go;
    isbnIn.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    $('#scanBtn').onclick = async () => { const code = await scanBarcode(); if (code) { isbnIn.value = code; go(); } };
    if (kwIn) {
      const kw = () => kwIn.value.trim() && run({ search: kwIn.value.trim() });
      $('#kwBtn').onclick = kw;
      kwIn.onkeydown = (e) => { if (e.key === 'Enter') kw(); };
    }
    bindAmazon(pane, results, (amz) => {
      if (bgg && (amz.search || amz.title)) run({ search: amz.search || amz.title, amazon: amz });
      else { results.innerHTML = ''; openNew(withAmazon({}, amz)); }
    });
  }

  function addVideogamePane(pane) {
    const openNew = (data) => openEditor({ ...blankFromAdd(), ...bgPick(data) }, { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } });
    if (!vgConfigured()) {
      pane.innerHTML = `<p class="muted" style="margin-top:0">Para buscar videojuegos por nombre, configura <code>BIBLIOTECA_IGDB_CLIENT_ID</code> y <code>BIBLIOTECA_IGDB_CLIENT_SECRET</code> en el <code>.env</code> del servidor (ver docs/configuracion.md).</p>
        ${amazonRowHtml()}
        <button class="btn" id="vgManual">Añadir a mano</button><div id="results"></div>`;
      $('#vgManual').onclick = () => openNew({});
      bindAmazon(pane, $('#results'), (amz) => { $('#results').innerHTML = ''; openNew(withAmazon({}, amz)); });
      return;
    }
    pane.innerHTML = `
      <p class="muted" style="margin-top:0">Escribe el <b>nombre del juego</b>: se busca en IGDB y, al elegirlo, se abre la ficha con carátula, plataformas, fecha, géneros, descripción y duración.</p>
      <div class="add-row">
        <input class="input" id="kwIn" placeholder="Nombre del juego — p. ej. Hades" autofocus>
        <button class="btn" id="kwBtn">Buscar</button>
      </div>
      ${amazonRowHtml()}
      <div id="results"></div>`;
    const kwIn = $('#kwIn'), results = $('#results');
    const run = async (text, amz) => {
      results.innerHTML = '<p class="muted">Buscando…</p>';
      let res;
      try { res = await vgLookup({ search: text }); } catch (e) { results.innerHTML = `<p class="overdue">${esc(e.message || 'No se pudo consultar el servidor.')}</p>`; return; }
      candidatePicker(results, res, {
        intro: amz ? `De Amazon: «${esc(amz.title)}». Elige el juego:` : 'Elige el juego:', search: text, canSearch: true,
        onSearch: (t) => run(t, amz),
        onChoose: async (c) => {
          results.innerHTML = `<p class="muted">Cargando «${esc(c.name)}»…</p>`;
          let data = { title: c.name, publishDate: c.year, cover: c.image, creators: c.platforms };
          try { const r = await vgLookup({ igdbId: c.igdbId }); if (r.data.title) data = r.data; } catch (e) { /* con lo básico */ }
          results.innerHTML = '';
          openNew(withAmazon(data, amz));
        },
        extra: `<p><a href="#" id="manualVg">No es ninguno: añadirlo ${amz ? 'con los datos de Amazon' : 'a mano'}</a></p>`,
      });
      $('#manualVg').onclick = (e) => { e.preventDefault(); results.innerHTML = ''; openNew(withAmazon({ title: amz ? '' : text }, amz)); };
    };
    const go = () => kwIn.value.trim() && run(kwIn.value.trim());
    $('#kwBtn').onclick = go;
    kwIn.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    bindAmazon(pane, results, (amz) => run(amz.search || amz.title, amz));
  }

  function addSearchPane(pane) {
    if (group() === 'boardgame') return addBoardgamePane(pane);
    if (group() === 'videogame') return addVideogamePane(pane);
    if (group() !== 'book') {
      pane.innerHTML = `
        <p class="muted" style="margin-top:0">Escanea o escribe el <b>código de barras (EAN / UPC)</b>. Se crea el ítem con ese código y se abre la ficha para completar el resto de datos.
        No hay búsqueda automática de ${T().plural.toLowerCase()}.</p>
        <div class="add-row">
          <input class="input" id="isbnIn" placeholder="EAN / UPC — p. ej. 0045496590420" inputmode="numeric" autofocus>
          ${scanBtnHtml('scanBtn')}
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
      $('#scanBtn').onclick = async () => { const code = await scanBarcode(); if (code) { isbnIn.value = code; go(); } };
      isbnIn.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      return;
    }
    pane.innerHTML = `
      <p class="muted" style="margin-top:0">Escanea o escribe un <b>ISBN / UPC</b> para añadirlo al instante, o busca por <b>palabras clave</b> (título, autor…).
      Con el móvil, pulsa <i class="ic ic-camera"></i> para escanear con la cámara; con un lector de códigos de barras, deja el cursor en la caja y escanea.</p>
      <div class="add-row">
        <input class="input" id="isbnIn" placeholder="ISBN / UPC — p. ej. 9780141036144" inputmode="numeric" autofocus>
        ${scanBtnHtml('scanBtn')}
        <button class="btn" id="isbnBtn">Añadir por ISBN</button>
      </div>
      <div class="add-row">
        <input class="input" id="kwIn" placeholder="Palabras clave — p. ej. sombra del viento ruiz zafón">
        <button class="btn secondary" id="kwBtn">Buscar</button>
      </div>
      ${amazonRowHtml()}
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
      const wished = wishItems().find((x) => cleanIsbn(x.isbn) === code);
      if (wished && !addWish) { results.innerHTML = ''; isbnIn.value = ''; markOwned(wished.id); return; }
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
    $('#scanBtn').onclick = async () => { const code = await scanBarcode(); if (code) { isbnIn.value = code; doIsbn(); } };
    isbnIn.onkeydown = (e) => { if (e.key === 'Enter') doIsbn(); };
    $('#kwBtn').onclick = doKw;
    kwIn.onkeydown = (e) => { if (e.key === 'Enter') doKw(); };
    // Desde Amazon: con ISBN (libros en papel) se busca por él; si no (Kindle, autopublicados), por título y autor
    bindAmazon(pane, results, async (amz) => {
      results.innerHTML = `<p class="muted">Buscando «${esc(amz.search || amz.title || amz.code)}» en ${esc(metaSourceNames())}…</p>`;
      const have = amz.cover ? ['cover'] : [];
      let d = {};
      try {
        if (amz.isbn) d = (await metaLookup({ isbn: amz.isbn, have })).data;
        if (!d.title && (amz.search || amz.title)) d = (await metaLookup({ title: amz.search || amz.title, author: amz.author, have })).data;
      } catch (e) { /* se abre con lo de Amazon */ }
      results.innerHTML = '';
      openEditor({ ...blankFromAdd(), ...withAmazon(d, amz), creators: d.creators || amz.author || '', isbn: amz.isbn || d.isbn || '' },
        { isNew: true, onSave: (it) => { recentlyAdded.unshift(it); renderRecent(); } });
    });
  }

  function blankFromAdd() {
    return { id: uid(), collectionId: $('#addColl').value, type: group(), title: '', creators: '', isbn: '', publisher: '', publishDate: '', length: '', description: '', cover: '', tags: [], status: 'notbegun', rating: 0, notes: '', copies: 1, group: '', added: today(), readStart: '', readEnd: '', seriesComplete: null, physical: group() === 'book' && addPhysical, seriesOrder: '', genres: [], bookKind: group() === 'book' ? addKind : '', owned: !(group() === 'book' && addWish) };
  }

  function addManualPane(pane) {
    pane.innerHTML = `<p class="muted" style="margin-top:0">${group() === 'book' ? 'Para antigüedades, ediciones raras o cualquier libro que no aparezca en la búsqueda.' : `Rellena a mano los datos del ${T().label.toLowerCase()}.`}</p>
      <button class="btn" id="openManual"><i class="ic ic-pencil"></i> Abrir formulario</button>`;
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
        defaultOwned: () => !addWish,
        collectionFor: (t) => (t === group() ? $('#addColl').value : currentCollectionId(t)),
        onDone: () => renderSideNav(group(), 'anadir'),
      });
    };
  }

  // Importación CSV (Libib, la exportación de esta app o un CSV propio): vista previa y alta.
  // Cada fila va a su grupo según item_type; sin esa columna, a defaultType.
  async function csvImport(file, previewEl, { defaultType, collectionFor, onDone, defaultPhysical = () => false, defaultKind = () => 'novel', defaultOwned = () => true }) {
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
      (plan[t] = plan[t] || []).push({ ...it, type: t, physical: it.physical ?? (t === 'book' && defaultPhysical()), bookKind: t === 'book' ? (it.bookKind || defaultKind()) : '', owned: t === 'book' ? (it.owned ?? defaultOwned()) : true });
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

  // ---------------------------------------------------------------- Deseados
  // «Ya lo tengo»: pasa un deseado a la biblioteca (Pendiente) en físico o digital
  function markOwned(id) {
    const it = item(id);
    openModal(`<h2><i class="ic ic-check-circle"></i> Ya tengo «${esc(it.title)}»</h2>
      <p>Pasará a tu biblioteca, en <b><i class="dot dot-notbegun"></i> Pendiente</b>, con fecha de hoy. ¿Cómo lo tienes?</p>
      <div class="detail-actions"><button class="btn" data-own="1"><i class="ic ic-book"></i> Físico</button><button class="btn" data-own="0"><i class="ic ic-phone"></i> Digital</button>
      <button class="btn secondary" data-own="">Cancelar</button></div>`);
    $('#modalBody').onclick = async (e) => {
      const b = e.target.closest('[data-own]');
      if (!b) return;
      if (b.dataset.own === '') { closeModal(); return; }
      b.disabled = true;
      upsert(state.items, await api('PUT', `/items/${id}`, { owned: true, physical: b.dataset.own === '1', added: today(), wishPriority: '', releaseDate: '' }));
      toast(`«${it.title}» ya está en tu biblioteca`);
      closeModal(); route();
    };
  }

  // Huecos de las series: números que faltan entre los que tienes (sin contar los ya deseados)
  function seriesGaps() {
    const series = new Map();
    const add = (it, field) => {
      if (!it.group) return;
      const k = seriesKeyOf(it.group);
      const e = series.get(k) || { name: it.group, have: new Set(), wished: new Set(), complete: false, owned: 0 };
      const n = seriesIndex(it);
      if (n !== null) e[field].add(n);
      if (field === 'have') { e.owned++; e.complete = it.seriesComplete; }
      series.set(k, e);
    };
    groupItems('book').forEach((it) => add(it, 'have'));
    wishItems().forEach((it) => add(it, 'wished'));
    const out = [];
    for (const e of series.values()) {
      const ints = [...e.have].filter(Number.isInteger);
      if (!e.owned || !ints.length) continue;
      const lo = Math.min(1, ...ints), hi = Math.max(...ints);
      const missing = [];
      for (let n = lo; n <= hi && missing.length < 50; n++) if (!e.have.has(n) && !e.wished.has(n)) missing.push(n);
      const next = !e.complete && !e.wished.has(hi + 1) ? hi + 1 : null;
      out.push({ name: e.name, missing, next, complete: e.complete });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }

  function renderWishlist(root) {
    const u = ui();
    const t = today();
    const sort = u.wishSort || 'priority';
    const prio = { high: 0, medium: 1, low: 2, '': 3 };
    const cmp = {
      priority: (a, b) => prio[a.wishPriority || ''] - prio[b.wishPriority || ''] || (a.releaseDate || '9').localeCompare(b.releaseDate || '9'),
      price: (a, b) => (a.price === '' ? 1e9 : +a.price) - (b.price === '' ? 1e9 : +b.price),
      release: (a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'),
      title: (a, b) => a.title.localeCompare(b.title, 'es'),
      series: (a, b) => (a.group || '~').localeCompare(b.group || '~', 'es') || (seriesIndex(a) ?? 1e9) - (seriesIndex(b) ?? 1e9),
    };
    const all = wishItems().sort((a, b) => cmp[sort](a, b) || a.title.localeCompare(b.title, 'es'));
    const soon = all.filter((it) => it.releaseDate && it.releaseDate > t).sort(cmp.release);
    const now = all.filter((it) => !soon.includes(it));
    const priced = all.filter((it) => it.price !== '');
    const total = priced.reduce((s, it) => s + Number(it.price), 0);
    const gaps = seriesGaps();
    const holes = gaps.filter((g) => g.missing.length);
    const nexts = gaps.filter((g) => g.next !== null);
    const table = (list) => `<div class="table-scroll"><table class="list-table wish-table"><thead><tr><th></th><th>Título</th><th>Autor/es</th><th>Prioridad</th><th class="num">Precio</th><th class="nowrap">Salida</th><th></th></tr></thead><tbody>
      ${list.map((it) => `<tr class="row" data-item="${it.id}">
        <td>${coverUrl(it) ? `<img class="thumb" src="${esc(coverUrl(it))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<div class="thumb"></div>'}</td>
        <td><b>${esc(it.title)}</b>${it.group ? `<div class="muted" style="font-size:12px">${esc(it.group)}${it.seriesOrder !== '' ? ` · nº ${esc(it.seriesOrder)}` : ''}</div>` : ''}</td>
        <td>${authorLinks(it)}</td>
        <td>${priorityTag(it)}</td>
        <td class="num nowrap">${fmtPrice(it.price)}</td>
        <td class="nowrap">${it.releaseDate ? fmtDate(it.releaseDate) : ''}</td>
        <td style="text-align:right"><button class="btn small" data-own="${it.id}"><i class="ic ic-check-circle"></i> Ya lo tengo</button></td></tr>`).join('')}
      </tbody></table></div>`;
    root.innerHTML = `
      <div class="page-head"><h1 class="title-add"><i class="ic ic-wand"></i> Deseados <a class="btn round" href="${link('anadir')}" id="wishAdd" title="Añadir a Deseados">+</a></h1>
        <div class="sort"><span class="muted">Ordenar:</span> <select id="wishSort">${Object.entries({ priority: 'Prioridad', price: 'Precio', release: 'Fecha de salida', title: 'Título', series: 'Serie' }).map(([k, v]) => `<option value="${k}" ${sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
      <div class="stats">
        <div class="stat"><div class="n">${all.length}</div><div class="l">Deseados</div></div>
        <div class="stat"><div class="n">${fmtPrice(total) || '0 €'}</div><div class="l">Total${priced.length < all.length ? ` (${priced.length} con precio)` : ''}</div></div>
        <div class="stat"><div class="n">${soon.length}</div><div class="l">Próximos lanzamientos</div></div>
        <div class="stat"><div class="n">${holes.reduce((n, g) => n + g.missing.length, 0)}</div><div class="l">Huecos en tus series</div></div>
      </div>
      ${all.length ? '' : `<div class="card empty"><div class="big"><i class="ic ic-wand"></i></div><h2>No tienes libros deseados</h2><p>Pulsa <b>+</b> para añadir uno, o usa los huecos de tus series de abajo.</p></div>`}
      ${now.length ? `<h2>Disponibles</h2>${table(now)}` : ''}
      ${soon.length ? `<h2 style="margin-top:24px">Próximos lanzamientos</h2>${table(soon)}` : ''}
      <h2 style="margin-top:24px">Huecos en tus series</h2>
      ${holes.length ? `<div class="gaps">${holes.map((g) => `<div class="gap"><b>${esc(g.name)}</b>${g.complete ? ' <span class="stag complete">Completa</span>' : ''}
          <span class="muted">te falta${g.missing.length === 1 ? '' : 'n'}:</span> ${g.missing.map((n) => `<button class="gap-n" data-gap="${esc(g.name)}" data-n="${n}" title="Añadir el nº ${n} a Deseados">+ ${n}</button>`).join(' ')}</div>`).join('')}</div>`
        : '<p class="muted">No hay huecos: tienes todos los números entre el primero y el último de cada serie (o ya están en Deseados).</p>'}
      ${nexts.length ? `<details class="card" style="margin-top:14px"><summary><b>Posible siguiente libro</b> <span class="muted">· ${nexts.length} series sin marcar como completas</span></summary>
        <div class="gaps" style="margin-top:10px">${nexts.map((g) => `<div class="gap"><b>${esc(g.name)}</b> <button class="gap-n" data-gap="${esc(g.name)}" data-n="${g.next}">+ ${g.next}</button></div>`).join('')}</div>
        <p class="muted" style="font-size:13px;margin-bottom:0">Si una serie ya está terminada, márcala como <b>Completa</b> y dejará de aparecer aquí.</p></details>` : ''}`;
    $('#wishSort', root).onchange = (e) => { u.wishSort = e.target.value; save(); renderWishlist(root); };
    $('#wishAdd', root).onclick = () => { addWishNext = true; };
    root.onclick = (e) => {
      const own = e.target.closest('[data-own]');
      if (own) { e.stopPropagation(); markOwned(own.dataset.own); return; }
      const gap = e.target.closest('[data-gap]');
      if (gap) {
        const name = gap.dataset.gap, n = gap.dataset.n;
        const sample = groupItems('book').find((x) => x.group && seriesKeyOf(x.group) === seriesKeyOf(name));
        openEditor({ id: uid(), collectionId: currentCollectionId('book'), type: 'book', title: `${name} ${n}`, creators: sample?.creators || '', isbn: '', publisher: '', publishDate: '', length: '', description: '', cover: '', tags: [], genres: [], status: 'notbegun', rating: 0, notes: '', copies: 1, group: name, seriesOrder: n, added: today(), readStart: '', readEnd: '', seriesComplete: sample ? sample.seriesComplete ?? null : null, physical: false, bookKind: sample?.bookKind || 'novel', owned: false, wishPriority: '', price: '', releaseDate: '' },
          { isNew: true, onSave: () => renderWishlist(root) });
        return;
      }
      const row = e.target.closest('[data-item]');
      if (row) openItem(row.dataset.item, idsIn(root));
    };
  }

  // ---------------------------------------------------------------- Comprobar series completas (Hardcover)
  async function openSeriesCheck(libRoot) {
    openModal('<h2><i class="ic ic-check"></i> Comprobar series completas</h2><p class="muted">Consultando Hardcover…</p>');
    let st;
    try {
      st = await api('GET', '/series/check');
      if (!st.configured) { $('#modalBody').innerHTML = '<h2><i class="ic ic-check"></i> Comprobar series completas</h2><p class="overdue">Falta el token de Hardcover en el <code>.env</code> del servidor.</p>'; return; }
      if (!st.running) st = await api('POST', '/series/check');
    } catch (e) { return; }
    const paint = async () => {
      if ($('#modal').hidden) return;
      st = await api('GET', '/series/check');
      if (st.running) {
        $('#modalBody').innerHTML = `<h2><i class="ic ic-check"></i> Comprobar series completas</h2>
          <p class="muted">${esc(st.current || 'Preparando…')}</p><p class="muted" style="font-size:13px">La primera vez tarda alrededor de un minuto (hay que identificar tus series en Hardcover); después es casi inmediato.</p>`;
        setTimeout(paint, 2000);
        return;
      }
      const toDone = st.results.filter((r) => r.hcCompleted && r.source !== 'guess'), toOpen = st.results.filter((r) => !r.hcCompleted),
        guesses = st.results.filter((r) => r.source === 'guess');
      const rowsHtml = (list, kind) => list.map((r) => `<label class="check-row"><input type="checkbox" data-key="${esc(r.key)}" data-kind="${kind}" checked>
          <span><b>${esc(r.name)}</b>${seriesKeyOf(r.hcName) !== seriesKeyOf(r.name) ? ` <span class="muted">(${esc(r.hcName)})</span>` : ''}
          <span class="muted"> · tienes ${r.books}${r.hcBooks ? ` de ${r.hcBooks}` : ''}</span>${r.reason ? `<br><small class="muted">${esc(r.reason)}</small>` : ''}</span></label>`).join('');
      $('#modalBody').innerHTML = `<h2><i class="ic ic-check"></i> Comprobar series completas</h2>
        <p class="muted" style="font-size:13px">Según <b>Hardcover</b> (lo mantiene su comunidad y puede equivocarse). Solo se muestran las series en las que no coincide con lo que tienes marcado. Desmarca las que no quieras cambiar.</p>
        ${st.errors.length ? `<p class="overdue" style="font-size:13px">${st.errors.map(esc).join('<br>')}</p>` : ''}
        ${toDone.length ? `<h3>Terminadas según Hardcover → marcar como <span class="stag complete">Completa</span></h3><div class="check-list">${rowsHtml(toDone, 'done')}</div>` : ''}
        ${toOpen.length ? `<h3 style="margin-top:16px">Sin terminar según Hardcover → marcar como <span class="stag incomplete">Incompleta</span></h3><div class="check-list">${rowsHtml(toOpen, 'open')}</div>` : ''}
        ${guesses.length ? `<h3 style="margin-top:16px">Probablemente terminadas → marcar como <span class="stag complete">Completa</span></h3>
          <p class="muted" style="font-size:13px">Hardcover no lo indica, pero no ha salido ningún libro en los últimos años ni hay ninguno anunciado. Desmarca las que sepas que siguen abiertas.</p>
          <div class="check-list">${rowsHtml(guesses, 'guess')}</div>` : ''}
        ${st.unresolved ? `<p class="muted" style="font-size:13px;margin-top:12px">${st.unresolved} series siguen como <span class="stag unknown">Desconocido</span>: no están en Hardcover o no hay datos suficientes. Puedes marcarlas a mano pulsando su etiqueta.</p>` : ''}
        ${st.results.length ? `<div class="detail-actions"><button class="btn" id="applyCheck">Aplicar</button><button class="btn secondary" id="cancelCheck">Cancelar</button></div>`
          : '<p><i class="ic ic-sparkles"></i> Todo coincide: no hay nada que cambiar.</p><div class="detail-actions"><button class="btn secondary" id="cancelCheck">Cerrar</button></div>'}`;
      $('#cancelCheck').onclick = closeModal;
      const apply = $('#applyCheck');
      if (apply) apply.onclick = async () => {
        const pick = (kind) => $$(`#modalBody input[data-kind="${kind}"]:checked`).map((c) => c.dataset.key);
        const done = [...pick('done'), ...pick('guess')], open = pick('open');
        apply.disabled = true;
        if (done.length) await api('POST', '/series/complete', { keys: done, complete: true });
        if (open.length) await api('POST', '/series/complete', { keys: open, complete: false });
        await reload();
        closeModal();
        toast(`${done.length + open.length} series actualizadas`);
        renderLibrary(libRoot);
      };
    };
    paint();
  }

  // ---------------------------------------------------------------- Próximos lanzamientos (Hardcover)
  // Resultados de la última búsqueda, sin lo que ya tienes o deseas (mismo nº en la misma serie)
  function upcomingList() {
    const taken = new Set(state.items.filter((it) => it.type === 'book' && it.group)
      .map((it) => seriesKeyOf(it.group) + '#' + seriesIndex(it)));
    return (state.upcoming || []).filter((u) => !taken.has(seriesKeyOf(u.seriesName) + '#' + parseFloat(u.position)));
  }

  // Añade un resultado a la biblioteca (Pendiente, físico o digital) o a Deseados
  async function addUpcoming(id, owned, physical = false) {
    const u = (state.upcoming || []).find((x) => x.id === id);
    if (!u) return;
    const future = u.state ? u.state === 'soon' || (u.releaseDate && u.releaseDate > today()) : !u.releaseDate || u.releaseDate > today();
    const data = {
      collectionId: currentCollectionId('book'), type: 'book', title: u.title, creators: u.creators, group: u.seriesName,
      seriesOrder: u.position, description: u.description, length: u.pages, cover: u.cover,
      publishDate: future ? '' : u.releaseDate, owned, physical, bookKind: 'novel',
      ...(owned ? {} : { releaseDate: future ? u.releaseDate : '' }),
    };
    const it = await api('POST', '/items', data);
    state.items.unshift(it);
    toast(`«${it.title}» añadido a ${owned ? 'Pendiente' : 'Deseados'}`);
  }

  let upcomingPoll = null;
  async function renderUpcoming(root) {
    clearTimeout(upcomingPoll);
    let st = { configured: false };
    try { st = await api('GET', '/upcoming/scan'); } catch (e) { /* sin servidor */ }
    if (location.hash !== link('proximos')) return; // se cambió de pantalla mientras tanto
    const t = today();
    const list = upcomingList();
    const soon = list.filter((u) => (u.state ? u.state === 'soon' || (u.releaseDate && u.releaseDate > t) : !u.releaseDate || u.releaseDate > t))
      .sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999') || a.seriesName.localeCompare(b.seriesName, 'es'));
    const out = list.filter((u) => !soon.includes(u))
      .sort((a, b) => a.seriesName.localeCompare(b.seriesName, 'es') || parseFloat(a.position) - parseFloat(b.position));
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    const table = (rows) => `<div class="table-scroll"><table class="list-table wish-table"><thead><tr><th></th><th>Título</th><th>Serie</th><th>Autor/es</th><th class="nowrap">Salida</th><th></th></tr></thead><tbody>
      ${rows.map((u) => `<tr>
        <td>${u.cover ? `<img class="thumb" src="${esc(u.cover)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<div class="thumb"></div>'}</td>
        <td><b>${esc(u.title)}</b>${u.description ? `<div class="muted up-desc">${esc(u.description)}</div>` : ''}</td>
        <td>${esc(u.seriesName)} · <b>nº ${esc(u.position)}</b>${u.hcSeries && seriesKeyOf(u.hcSeries) !== seriesKeyOf(u.seriesName) ? `<div class="muted" style="font-size:12px">${esc(u.hcSeries)}</div>` : ''}</td>
        <td>${esc(u.creators)}</td>
        <td class="nowrap">${u.releaseDate ? fmtDate(u.releaseDate) : `<span class="muted">${u.state === 'out' ? 'fecha desconocida' : 'sin fecha'}</span>`}</td>
        <td class="up-actions"><button class="btn small" data-upown="${u.id}"><i class="ic ic-plus"></i> Pendiente</button> <button class="btn small secondary" data-upwish="${u.id}"><i class="ic ic-wand"></i> Deseados</button></td></tr>`).join('')}
      </tbody></table></div>`;
    root.innerHTML = `
      <div class="page-head"><h1><i class="ic ic-calendar"></i> Próximos lanzamientos</h1>
        ${st.running ? '<button class="btn secondary" id="upStop">Detener</button>'
          : `<button class="btn" id="upScan" ${st.configured ? '' : 'disabled'}><i class="ic ic-search"></i> Buscar próximos lanzamientos</button>`}</div>
      <p class="muted" style="margin-top:-8px">Busca en <b>Hardcover</b> los libros de tus series (no marcadas como completas) que no tienes ni están en Deseados y van después de tu último número.
        Las fechas son las de la <b>edición original</b> (normalmente en inglés): la traducción suele salir más tarde.</p>
      ${st.configured ? '' : '<div class="card"><p class="overdue" style="margin:0">Falta el token de Hardcover: añade <code>BIBLIOTECA_HARDCOVER_TOKEN</code> al archivo <code>.env</code> del servidor y reinicia con <code>docker compose up -d</code>.</p></div>'}
      ${st.running ? `<div class="card"><div class="bar" style="margin-bottom:8px"><div style="width:${pct}%"></div></div>
          <p style="margin:0">Revisando ${st.done} de ${st.total} series${st.current ? ` · <span class="muted">${esc(st.current)}</span>` : ''} · ${st.found} libros encontrados</p>
          <p class="muted" style="margin:4px 0 0;font-size:13px">Hardcover admite unas 60 consultas por minuto: tarda unos minutos. Puedes seguir usando la web.</p></div>` : ''}
      ${!st.running && st.lastRun ? `<p class="muted" style="font-size:13px">Última búsqueda: ${fmtDate(st.lastRun)}${st.finished === 'cancelled' ? ' (la última se detuvo antes de terminar: se muestran los resultados anteriores)' : ''}.</p>` : ''}
      ${st.errors?.length ? `<details style="margin-bottom:12px"><summary class="muted">${st.errors.length} avisos</summary><ul class="muted" style="font-size:12px">${st.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></details>` : ''}
      ${!st.running && !st.lastRun ? `<div class="card empty"><div class="big"><i class="ic ic-calendar"></i></div><h2>Todavía no has buscado</h2><p>Pulsa <b><i class="ic ic-search"></i> Buscar próximos lanzamientos</b>.</p></div>` : ''}
      ${soon.length ? `<h2>Próximamente</h2>${table(soon)}` : ''}
      ${out.length ? `<h2 style="margin-top:24px">Ya publicados que te faltan</h2><p class="muted" style="margin-top:-6px;font-size:13px">Libros posteriores al último que tienes de la serie.</p>${table(out)}` : ''}
      ${st.lastRun && !st.running && !list.length ? '<div class="card empty"><div class="big"><i class="ic ic-sparkles"></i></div><h2>Nada nuevo</h2><p>No hay libros pendientes en tus series, o ya están en tu biblioteca o en Deseados.</p></div>' : ''}`;
    const scan = $('#upScan', root);
    if (scan) scan.onclick = async () => { await api('POST', '/upcoming/scan'); renderUpcoming(root); };
    const stop = $('#upStop', root);
    if (stop) stop.onclick = async () => { await api('POST', '/upcoming/scan/cancel'); renderUpcoming(root); };
    root.onclick = async (e) => {
      const own = e.target.closest('[data-upown]'), wish = e.target.closest('[data-upwish]');
      if (wish) { wish.disabled = true; await addUpcoming(wish.dataset.upwish, false); renderSideNav('book', 'proximos'); renderUpcoming(root); }
      if (own) {
        const u = (state.upcoming || []).find((x) => x.id === own.dataset.upown);
        openModal(`<h2><i class="ic ic-plus"></i> «${esc(u.title)}» a Pendiente</h2><p>Pasará a tu biblioteca, en <b><i class="dot dot-notbegun"></i> Pendiente</b>. ¿Cómo lo tienes?</p>
          <div class="detail-actions"><button class="btn" data-ph="1"><i class="ic ic-book"></i> Físico</button><button class="btn" data-ph="0"><i class="ic ic-phone"></i> Digital</button><button class="btn secondary" data-ph="">Cancelar</button></div>`);
        $('#modalBody').onclick = async (ev) => {
          const b = ev.target.closest('[data-ph]');
          if (!b) return;
          if (b.dataset.ph !== '') { b.disabled = true; await addUpcoming(u.id, true, b.dataset.ph === '1'); }
          closeModal(); renderSideNav('book', 'proximos'); renderUpcoming(root);
        };
      }
    };
    if (st.running) upcomingPoll = setTimeout(async () => {
      if (location.hash !== link('proximos')) return;
      const now = await api('GET', '/upcoming/scan');
      if (!now.running) { await reload(); renderSideNav('book', 'proximos'); }
      renderUpcoming(root);
    }, 2500);
  }

  // ---------------------------------------------------------------- Metadatos (cascada en el servidor)
  // Open Library → Google Books → Hardcover → Calibre-Web: solo los configurados y solo si falta algo.
  let metaSources = null;
  const META_FIELDS = { cover: 'Portada', title: 'Título', creators: 'Autor/es', isbn: 'ISBN', publisher: 'Editorial', publishDate: 'Publicación', length: 'Páginas', description: 'Descripción', genres: 'Géneros', group: 'Serie', seriesOrder: 'Nº en la serie', bookKind: 'Tipo de libro' };
  const metaSourceNames = () => (metaSources || [{ name: 'Open Library', configured: true }]).filter((s) => s.configured).map((s) => s.name).join(', ');
  async function loadMetaSources() { try { metaSources = await api('GET', '/metadata/sources'); } catch (e) { /* se reintenta luego */ } }
  const metaLookup = (q) => api('POST', '/metadata/lookup', q);
  const STATUS_TXT = { found: 'encontrado', not_found: 'sin resultados', skipped: 'no hacía falta', not_configured: 'no configurado', error: 'error' };
  const sourcesReport = (list) => list.filter((s) => s.status !== 'not_configured')
    .map((s) => `${s.name}: ${STATUS_TXT[s.status]}${s.status === 'found' && s.fields?.length ? ` (${s.fields.filter((f) => META_FIELDS[f]).map((f) => META_FIELDS[f]).join(', ').toLowerCase()})` : ''}${s.error ? ` — ${esc(s.error)}` : ''}`).join(' · ');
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
  async function openMetadata(id, { bggId, igdbId, search } = {}) {
    const it = item(id);
    const isVg = it.type === 'videogame';
    const isBg = it.type === 'boardgame' || isVg;      // juegos: hay que elegir entre candidatos
    const names = isVg ? 'IGDB' : isBg ? (bgSources || []).filter((x) => x.configured).map((x) => x.name).join(', ') || 'GameUPC' : metaSourceNames();
    openModal(`<h2>Completar metadatos</h2><p class="muted">Buscando «${esc(search || it.title)}» en ${esc(names)}…</p>`);
    const localCover = String(it.cover || '').startsWith('/covers/');
    // el tipo «novela» es el valor por defecto: se ofrece cambiarlo, desmarcado
    const has = (k) => (k === 'bookKind' ? true : k === 'cover' ? localCover : Array.isArray(it[k]) ? it[k].length : !!it[k]);
    let res;
    try {
      res = isVg ? await vgLookup({ title: it.title, igdbId, search })
        : isBg ? await bgLookup({ upc: cleanIsbn(it.isbn), title: it.title, bggId, search })
        : await metaLookup({ isbn: it.isbn, title: it.title, author: (it.creators || '').split(',')[0], have: Object.keys(META_FIELDS).filter(has) });
    } catch (e) { $('#modalBody').innerHTML = '<h2>Completar metadatos</h2><p class="overdue">No se pudo consultar el servidor.</p>'; return; }
    if (isBg && !(isVg ? res.igdbId : res.bggId)) {
      // GameUPC no está seguro o no hay código: que elija el usuario
      $('#modalBody').innerHTML = '<h2>Completar metadatos</h2><div id="bgPick"></div><div class="detail-actions"><button class="btn secondary" type="button" id="metaBack">Volver</button></div>';
      $('#metaBack').onclick = () => openItem(id);
      candidatePicker($('#bgPick'), res, {
        intro: '¿Cuál es este juego?', upc: isVg ? '' : cleanIsbn(it.isbn), search: search || it.title,
        ...(isVg ? { canSearch: vgConfigured() } : {}),
        onChoose: (c) => openMetadata(id, isVg ? { igdbId: c.igdbId } : { bggId: c.bggId }),
        onSearch: (text) => openMetadata(id, { search: text }),
      });
      return;
    }
    const label = (k) => (k === 'creators' ? TYPES[it.type].creator : k === 'length' ? TYPES[it.type].length : META_FIELDS[k]);
    const d = res.data;
    const show = (k, v) => (k === 'cover' ? `<img class="meta-cover" src="${esc(v)}" alt="" onerror="this.replaceWith('—')">`
      : k === 'genres' ? v.map((g) => `<span class="tag genre">${esc(g)}</span>`).join(' ')
      : k === 'description' ? `<span class="meta-desc">${esc(v)}</span>`
      : k === 'bookKind' ? kindTag({ bookKind: v })
      : k === 'group' ? esc(v) + (d.seriesOrder ? ` · nº ${esc(d.seriesOrder)}` : '') + (d.seriesComplete != null ? ' ' + seriesTag({ group: d.group, seriesComplete: d.seriesComplete }) : '')
      : k === 'seriesOrder' ? `nº ${esc(v)}` : esc(v));
    const current = (k) => (k === 'bookKind' ? kindTag(it) : k === 'cover' ? (it.cover ? `<img class="meta-cover" src="${esc(coverUrl(it))}" alt="">${localCover ? '' : '<br><small class="muted">sin guardar</small>'}` : '—')
      : k === 'group' ? (it.group ? esc(it.group) + (it.seriesOrder ? ` · nº ${esc(it.seriesOrder)}` : '') : '—')
      : has(k) ? show(k, it[k]) : '—');
    // solo lo que aporta algo: se ocultan los valores iguales a los actuales («Nova» = «NOVA»)
    const same = (k) => has(k) && k !== 'cover' && norm([].concat(it[k]).join(',')).trim() === norm([].concat(d[k]).join(',')).trim();
    const sameSeries = it.group && d.group && seriesKeyOf(it.group) === seriesKeyOf(d.group);
    const rows = Object.keys(META_FIELDS).filter((k) => (Array.isArray(d[k]) ? d[k].length : d[k]) && !(k === 'group' && it.group) && !same(k)
      // nº en la serie: solo si el libro ya está en esa serie y no tiene número (si no, va con la fila «Serie»)
      && !(k === 'seriesOrder' && (!sameSeries || it.seriesOrder)));
    $('#modalBody').innerHTML = `<h2>Completar metadatos</h2>
      <p class="muted" style="font-size:13px">${sourcesReport(res.sources)}</p>
      ${rows.length ? `<form id="metaForm"><table class="list-table meta-table"><thead><tr><th></th><th>Campo</th><th>Ahora</th><th>Encontrado</th></tr></thead><tbody>
        ${rows.map((k) => `<tr><td><input type="checkbox" name="${k}" ${has(k) ? '' : 'checked'}></td><td><b>${label(k)}</b><br><small class="muted">${esc(res.from[k] || '')}</small></td>
          <td>${current(k)}</td><td>${show(k, d[k])}</td></tr>`).join('')}
        </tbody></table>
        <p class="muted" style="font-size:13px">Marcados: los campos vacíos. Marca los demás si quieres reemplazarlos. La portada se guarda en el servidor.</p>
        <div class="detail-actions"><button class="btn" type="submit">Aplicar</button><button class="btn secondary" type="button" id="metaBack">Volver</button></div></form>`
        : `<p>No se ha encontrado nada nuevo para ${isBg ? 'este juego' : 'este libro'}.</p><div class="detail-actions"><button class="btn secondary" type="button" id="metaBack">Volver</button></div>`}`;
    $('#metaBack').onclick = () => openItem(id);
    const f = $('#metaForm');
    if (f) f.onsubmit = async (e) => {
      e.preventDefault();
      const patch = {};
      rows.forEach((k) => { if (f[k].checked) patch[k] = d[k]; });
      if (patch.group && d.seriesOrder) patch.seriesOrder = d.seriesOrder;
      if (patch.group && d.seriesComplete != null) patch.seriesComplete = d.seriesComplete;     // serie nueva: lo que diga Hardcover
      if ((patch.group || patch.seriesOrder) && d.hcSeriesId) patch.hcSeriesId = d.hcSeriesId; // recordar la serie de Hardcover
      if (!Object.keys(patch).length) { openItem(id); return; }
      const btn = f.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'Guardando…';
      try {
        upsert(state.items, await api('PUT', `/items/${id}`, patch));
        if (patch.group || patch.seriesOrder) await reload();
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
      cover: d.cover_i > 0 ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '',
    }));
  }

  // ---------------------------------------------------------------- CSV
  function toCsv(items) {
    const cols = ['type', 'title', 'creators', 'isbn', 'publisher', 'publishDate', 'length', 'group', 'seriesOrder', 'seriesComplete', 'physical', 'bookKind', 'owned', 'wishPriority', 'price', 'releaseDate', 'genres', 'tags', 'status', 'readStart', 'readEnd', 'readUndated', 'pastReads', 'rating', 'copies', 'notes', 'description', 'added', 'collection'];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    return [cols.join(','), ...items.map((it) => cols.map((c) => q(c === 'tags' || c === 'genres' ? (it[c] || []).join(', ') : c === 'pastReads' ? (it[c] || []).map((l) => `${l.start}/${l.end}`).join('; ') : c === 'collection' ? collection(it.collectionId)?.name : it[c])).join(','))].join('\n');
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
      if (el.dataset.item) { e.preventDefault(); openItem(el.dataset.item, idsIn(root)); return; }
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
  const bars = (rows) => { const max = Math.max(1, ...rows.map((r) => r[1])); return rows.map(([l, n]) => `<div class="bar-row"><span>${esc(l)}</span><div class="bar"><div style="width:${(n / max) * 100}%"></div></div><b>${n}</b></div>`).join(''); };
  function renderDashboard(root) {
    const items = groupItems();
    const count = (fn) => items.filter(fn).length;
    const byCollection = groupCollections().map((c) => [c.name, count((i) => i.collectionId === c.id)]);
    const byStatus = Object.entries(statusNames(group())).map(([k, v]) => [v, count((i) => i.status === k)]);
    const isBook = group() === 'book';
    const series = new Map();
    items.forEach((i) => { if (i.group) series.set(seriesKeyOf(i.group), i.seriesComplete); });
    const bySeries = [['Completas', [...series.values()].filter((v) => v === true).length], ['Incompletas', [...series.values()].filter((v) => v === false).length], ['Desconocidas', [...series.values()].filter((v) => v == null).length], ['Standalone', count((i) => !i.group)]];
    const tagCount = {};
    items.forEach((i) => (i.genres || []).forEach((t) => (tagCount[t] = (tagCount[t] || 0) + 1)));
    const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const rated = items.filter((i) => i.rating);
    root.innerHTML = `
      <h1>Panel · ${T().group}</h1>
      ${isBook ? readingChartsHtml(items, root.clientWidth - 42) : ''}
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
    root.onclick = (e) => { const el = e.target.closest('[data-item]'); if (el) { e.preventDefault(); openItem(el.dataset.item, idsIn(root)); } };
    if (isBook) bindReadingCharts(root);
  }

  // ---------------------------------------------------------------- Resumen del año
  function renderYearSummary(root) {
    const items = groupItems('book');
    const years = yearsRead(items);
    const now = today().slice(0, 4);
    const u = ui();
    if (!years.length) {
      root.innerHTML = '<h1>Resumen del año</h1><div class="card empty"><p>Todavía no hay libros terminados. Pon la fecha de fin de lectura en la ficha de un libro y aquí saldrá tu año.</p></div>';
      return;
    }
    const year = years.includes(u.summaryYear) ? u.summaryYear : years[years.length - 1];
    if (year < now && !(u.summarySeen >= year)) { u.summarySeen = year; save(); }
    const s = yearSummary(items, year);
    const n = s.books.length;
    const num = (v) => v.toLocaleString('es-ES');
    const libros = (v) => `${v} libro${v === 1 ? '' : 's'}`;
    const diff = n - s.previous;
    const at = years.indexOf(year);
    const day = (iso) => `${+iso.slice(8, 10)} de ${MONTHS_LONG[+iso.slice(5, 7) - 1]}`;
    const fact = (label, it, detail) => (it ? `<a href="#" class="year-fact" data-item="${it.id}">${coverHtml(it)}<span><small>${label}</small><b>${esc(it.title)}</b><span class="muted">${detail}</span></span></a>` : '');
    const card = (title, r) => (r.top.length ? `<div class="card"><h2>${title}</h2>${bars(r.top)}</div>` : '');
    const covers = (list) => `<div class="year-covers">${list.map((it) => `<a href="#" data-item="${it.id}" title="${esc(it.title)}" aria-label="${esc(it.title)}">${coverHtml(it)}</a>`).join('')}</div>`;
    root.innerHTML = `
      <div class="chart-head">
        <h1>Tu ${year} en libros</h1>
        <div class="year-pick" role="group" aria-label="Año">
          <button class="icon-btn" data-year="${years[at - 1] || ''}" ${at > 0 ? '' : 'disabled'} aria-label="Año anterior">‹</button>
          <select id="summaryYear" aria-label="Año">${years.slice().reverse().map((y) => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select>
          <button class="icon-btn" data-year="${years[at + 1] || ''}" ${at < years.length - 1 ? '' : 'disabled'} aria-label="Año siguiente">›</button>
        </div>
      </div>
      ${year === now ? '<p class="muted">El año aún no ha terminado: esto es lo que llevas hasta hoy.</p>' : ''}
      <div class="stats">
        <div class="stat"><div class="n">${n}</div><div class="l">Leídos</div>${s.previous ? `<div class="muted">${diff >= 0 ? '+' : '−'}${Math.abs(diff)} respecto a ${year - 1}</div>` : ''}</div>
        ${s.pages ? `<div class="stat"><div class="n">${num(s.pages)}</div><div class="l">Páginas</div>${s.withoutPages ? `<div class="muted">sin contar ${libros(s.withoutPages)} sin ese dato</div>` : ''}</div>` : ''}
        <div class="stat"><div class="n">${s.authors.total}</div><div class="l">Autores</div></div>
        ${s.avgDays ? `<div class="stat"><div class="n">${s.avgDays.toLocaleString('es-ES', { maximumFractionDigits: 1 })}</div><div class="l">Días por libro</div></div>` : ''}
        <div class="stat"><div class="n">${s.months[s.busiest[0]].length}</div><div class="l">Tu mejor mes</div><div class="muted">${s.busiest.map((m) => MONTHS_LONG[m]).join(', ')}</div></div>
      </div>
      <div class="card chart-card"><h2>Momentos del año</h2><div class="year-facts">
        ${fact('El primero', s.books[0], day(s.books[0].readEnd))}
        ${n > 1 ? fact(year === now ? 'El último, de momento' : 'El último', s.books[n - 1], day(s.books[n - 1].readEnd)) : ''}
        ${fact('El más largo', s.longest, s.longest && `${num(parseInt(s.longest.length, 10))} páginas`)}
        ${s.shortest !== s.longest ? fact('El más corto', s.shortest, s.shortest && `${num(parseInt(s.shortest.length, 10))} páginas`) : ''}
        ${fact('El que devoraste', s.fastest, s.fastest && `${num(parseInt(s.fastest.length, 10))} páginas en ${readDays(s.fastest) === 1 ? 'un día' : `${readDays(s.fastest)} días`}`)}
      </div></div>
      ${s.favourites.length ? `<div class="card chart-card"><h2>Los que más te gustaron</h2>${covers(s.favourites)}</div>` : ''}
      <div class="two-col">${card('Autores más leídos', s.authors)}${card('Géneros', s.genres)}${card('Series', s.series)}</div>
      <div class="card chart-card year-wall"><h2>Mes a mes</h2>
        ${s.months.map((l, m) => (l.length ? `<h3>${MONTHS_LONG[m]} <span class="muted">${libros(l.length)}</span></h3>${covers(l)}` : '')).join('')}
      </div>`;
    const setYear = (y) => { if (!y) return; ui().summaryYear = y; save(); renderYearSummary(root); };
    $('#summaryYear', root).onchange = (e) => setYear(e.target.value);
    $$('.year-pick [data-year]', root).forEach((b) => (b.onclick = () => setYear(b.dataset.year)));
    root.onclick = (e) => { const el = e.target.closest('[data-item]'); if (el) { e.preventDefault(); openItem(el.dataset.item, idsIn(root)); } };
  }

  // Al empezar el año, la app se abre una vez por el resumen del que acaba de terminar.
  // Si se entra por un enlace a otra sección se respeta, y se enseña la próxima vez.
  function showPendingSummary() {
    if (!['', '#/', link('catalogo', 'book'), link('catalogo', 'boardgame'), link('catalogo', 'videogame')].includes(location.hash)) return;
    const year = pendingSummary(groupItems('book'), today(), ui().summarySeen);
    if (!year) return;
    ui().summaryYear = year;
    location.replace(link('resumen', 'book'));
  }

  // ---------------------------------------------------------------- Panel: gráficas de lectura
  // Colores (paleta validada para daltonismo y contraste sobre el fondo blanco):
  // serie 1 = Leído (azul), serie 2 = Pendiente (naranja). El texto nunca va en el color de la serie.
  const CHART = { read: '#2a78d6', want: '#eb6834', grid: 'var(--line)', axis: 'var(--muted)' };
  const periodLabel = (p) => (p.length === 7 ? `${MONTHS_LONG[+p.slice(5, 7) - 1]} ${p.slice(0, 4)}` : p);
  // Panel → lista: «Leído» (opcionalmente de un año o mes) o «Pendiente»
  function goToList(section, period = '') {
    const u = ui();
    Object.assign(u, { q: '', tag: '', genre: '', author: '', status: '', kind: '' });
    if (section === 'leido') { u.sort = 'readEnd'; u.dir = -1; } else { u.sort = 'added'; u.dir = -1; }
    save();
    readPeriodNext = period;
    location.hash = link(section, 'book');
  }
  const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const lastDay = (y, m) => new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10); // m: 0-11
  // Escala «bonita»: paso entero (1, 2, 5, 10, 20, 25, 50…) con 3–5 divisiones
  function niceScale(v) {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
    const step = steps.find((st) => Math.ceil(Math.max(1, v) / st) <= 5) || 10000;
    const max = Math.max(step, Math.ceil(Math.max(1, v) / step) * step);
    return { max, ticks: Array.from({ length: max / step + 1 }, (_, i) => i * step) };
  }

  function readingYears(items) {
    const ys = new Set([today().slice(0, 4)]);
    yearsRead(items).forEach((y) => ys.add(y));
    items.forEach((it) => { if (it.added) ys.add(it.added.slice(0, 4)); });
    return [...ys].filter((y) => y >= '1900').sort();
  }

  // Situación de la biblioteca al final de un mes: libros leídos (acumulado) y en «Pendiente»
  function snapshot(items, end) {
    let read = 0, want = 0;
    for (const it of items) {
      const done = lecturas(it);
      if (done.some((l) => l.end && l.end <= end)) { read++; continue; }   // leído, aunque se añadiera después
      if (!it.added || it.added > end) continue;                    // aún no estaba en la biblioteca
      if (done.some((l) => !l.end)) { read++; continue; }           // leído sin fecha: cuenta desde que está en la biblioteca
      if (it.status !== 'abandoned' && !(it.readStart && it.readStart <= end)) want++;
    }
    return { read, want };
  }

  function readingChartsHtml(items, width = 640) {
    const years = readingYears(items);
    const u = ui();
    const year = years.includes(u.panelYear) ? u.panelYear : years[years.length - 1];
    const y = +year;
    const t = today();
    const nowMonth = year === t.slice(0, 4) ? +t.slice(5, 7) - 1 : 11;  // en el año en curso, hasta el mes actual
    // ---- leídos por mes
    const perMonth = MONTHS.map((_, m) => finishedIn(items, `${year}-${String(m + 1).padStart(2, '0')}`));
    const total = perMonth.reduce((n, l) => n + l.length, 0);
    const pages = perMonth.flat().reduce((n, it) => n + (parseInt(it.length, 10) || 0), 0);
    const prev = finishedIn(items, String(y - 1)).length;
    // se dibuja al ancho real de la tarjeta para que el texto no se estire
    const W = Math.max(320, Math.min(1100, Math.round(width))), H = 240, L = 34, R = 10, TOP = 18, B = 26;
    const pw = W - L - R, ph = H - TOP - B, slot = pw / 12, bw = Math.min(24, slot * 0.55);
    const scB = niceScale(Math.max(...perMonth.map((l) => l.length))), maxB = scB.max;
    const yB = (v) => TOP + ph - (v / maxB) * ph;
    const barSvg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Libros leídos por mes en ${year}: ${total} en total">
      ${scB.ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${yB(v)}" y2="${yB(v)}" style="stroke:${CHART.grid}" stroke-width="1"/>
        <text x="${L - 6}" y="${yB(v) + 4}" text-anchor="end" class="ax">${v}</text>`).join('')}
      ${perMonth.map((l, m) => {
        const x = L + slot * m + (slot - bw) / 2, h = (l.length / maxB) * ph, y0 = TOP + ph, r = Math.min(4, h);
        const bar = l.length ? `<path d="M${x},${y0} V${y0 - h + r} Q${x},${y0 - h} ${x + r},${y0 - h} H${x + bw - r} Q${x + bw},${y0 - h} ${x + bw},${y0 - h + r} V${y0} Z" fill="${CHART.read}"/>` : '';
        // número de leídos encima de cada barra (los meses sin lecturas no tienen barra)
        const label = l.length ? `<text x="${x + bw / 2}" y="${y0 - h - 6}" text-anchor="middle" class="val">${l.length}</text>` : '';
        return `${bar}${label}<text x="${L + slot * m + slot / 2}" y="${H - 8}" text-anchor="middle" class="ax">${MONTHS[m]}</text>
          <rect class="hit" x="${L + slot * m}" y="${TOP}" width="${slot}" height="${ph}" data-tip="bar" data-m="${m}" ${l.length ? `data-go="leido" data-period="${year}-${String(m + 1).padStart(2, '0')}"` : ''}/>`;
      }).join('')}
    </svg>`;
    // ---- crecimiento: leídos (acumulado) y «Pendiente» al final de cada mes
    const growth = MONTHS.map((_, m) => (m <= nowMonth ? snapshot(items, lastDay(y, m)) : null));
    const pts = growth.filter(Boolean);
    const scG = niceScale(Math.max(0, ...pts.flatMap((g) => [g.read, g.want]))), maxG = scG.max;
    const GR = 118; // espacio a la derecha para las etiquetas directas
    const gw = W - L - GR, gslot = gw / 11;
    const xG = (m) => L + gslot * m, yG = (v) => TOP + ph - (v / maxG) * ph;
    const line = (k) => pts.map((g, m) => `${m ? 'L' : 'M'}${xG(m).toFixed(1)},${yG(g[k]).toFixed(1)}`).join(' ');
    const last = pts[pts.length - 1] || { read: 0, want: 0 };
    const lm = pts.length - 1;
    // etiquetas directas al final de cada línea (separadas si quedan muy juntas, con línea guía)
    let yr = yG(last.read), yw = yG(last.want);
    if (Math.abs(yr - yw) < 16) { const mid = (yr + yw) / 2; if (yr <= yw) { yr = mid - 8; yw = mid + 8; } else { yr = mid + 8; yw = mid - 8; } }
    const endLabel = (k, yy, name, color) => `<line x1="${xG(lm) + 6}" x2="${xG(lm) + 16}" y1="${yG(last[k])}" y2="${yy}" stroke="${color}" stroke-width="2"/>
      <text x="${xG(lm) + 20}" y="${yy + 4}" class="lbl lbl-link" data-go="${k === 'read' ? 'leido' : 'quiero-leer'}">${name} <tspan class="lblv">${last[k]}</tspan></text>`;
    const lineSvg = `<svg class="chart" data-max="${maxG}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Crecimiento en ${year}: ${last.read} leídos y ${last.want} en Pendiente al final del periodo">
      ${scG.ticks.map((v) => `<line x1="${L}" x2="${L + gw}" y1="${yG(v)}" y2="${yG(v)}" style="stroke:${CHART.grid}" stroke-width="1"/>
        <text x="${L - 6}" y="${yG(v) + 4}" text-anchor="end" class="ax">${v}</text>`).join('')}
      ${MONTHS.map((n, m) => (gslot >= 30 || m % 2 === 0 ? `<text x="${xG(m)}" y="${H - 8}" text-anchor="middle" class="ax">${n}</text>` : '')).join('')}
      <line class="xhair" x1="0" x2="0" y1="${TOP}" y2="${TOP + ph}" style="stroke:${CHART.axis}" stroke-width="1" visibility="hidden"/>
      ${pts.length ? `<path d="${line('want')}" fill="none" stroke="${CHART.want}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <path d="${line('read')}" fill="none" stroke="${CHART.read}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${['want', 'read'].map((k) => `<circle class="dot dot-${k}" r="4" cx="0" cy="0" fill="${CHART[k]}" style="stroke:var(--card)" stroke-width="2" visibility="hidden"/>`).join('')}
      <circle r="4" cx="${xG(lm)}" cy="${yG(last.want)}" fill="${CHART.want}" style="stroke:var(--card)" stroke-width="2"/>
      <circle r="4" cx="${xG(lm)}" cy="${yG(last.read)}" fill="${CHART.read}" style="stroke:var(--card)" stroke-width="2"/>
      ${endLabel('read', yr, 'Leído', CHART.read)}${endLabel('want', yw, 'Pendiente', CHART.want)}` : ''}
      ${pts.map((_, m) => `<rect class="hit" x="${xG(m) - gslot / 2}" y="${TOP}" width="${gslot}" height="${ph}" data-tip="line" data-m="${m}"/>`).join('')}
      ${pts.length ? `<path class="line-hit" d="${line('want')}" data-go="quiero-leer"><title>Ver la lista de pendientes</title></path>
      <path class="line-hit" d="${line('read')}" data-go="leido"><title>Ver la lista de leídos</title></path>` : ''}
    </svg>`;
    const diff = total - prev;
    window.__readingData = { year, perMonth, growth };  // para los tooltips
    return `
      <div class="card chart-card">
        <div class="chart-head">
          <div><h2>Leídos por mes</h2>
            <div class="hero"><a href="#" class="hero-n hero-link" data-go="leido" data-period="${year}" title="Ver los libros leídos en ${year}">${total}</a> <span class="hero-l">libro${total === 1 ? '' : 's'} leído${total === 1 ? '' : 's'} en ${year}</span></div>
            <div class="muted hero-sub">${pages ? `${pages.toLocaleString('es-ES')} páginas` : ''}${prev || diff ? `${pages ? ' · ' : ''}${diff >= 0 ? '+' : '−'}${Math.abs(diff)} respecto a ${y - 1} (${prev})` : ''}</div></div>
          <div class="year-pick" role="group" aria-label="Año">
            <button class="icon-btn" data-year="${years[years.indexOf(year) - 1] || ''}" ${years.indexOf(year) > 0 ? '' : 'disabled'} aria-label="Año anterior">‹</button>
            <select id="panelYear" aria-label="Año">${years.slice().reverse().map((yy) => `<option ${yy === year ? 'selected' : ''}>${yy}</option>`).join('')}</select>
            <button class="icon-btn" data-year="${years[years.indexOf(year) + 1] || ''}" ${years.indexOf(year) < years.length - 1 ? '' : 'disabled'} aria-label="Año siguiente">›</button>
          </div>
        </div>
        <div class="chart-wrap">${barSvg}<div class="chart-tip" hidden></div></div>
      </div>
      <div class="card chart-card">
        <div class="chart-head"><div><h2>Crecimiento en ${year}</h2>
          <div class="muted hero-sub">Libros leídos (acumulado) y libros en «Pendiente» al final de cada mes${year === t.slice(0, 4) ? ', hasta hoy' : ''}.</div></div>
          <div class="legend"><span><i style="background:${CHART.read}"></i>Leído</span><span><i style="background:${CHART.want}"></i>Pendiente</span></div></div>
        <div class="chart-wrap">${lineSvg}<div class="chart-tip" hidden></div></div>
        <details class="chart-table"><summary class="muted">Ver los datos en tabla</summary>
          <table class="list-table"><thead><tr><th>Mes</th><th class="num">Leídos en el mes</th><th class="num">Leídos (acumulado)</th><th class="num">Pendiente</th></tr></thead><tbody>
          ${MONTHS_LONG.map((n, m) => `<tr><td>${n} ${year}</td><td class="num">${perMonth[m].length}</td><td class="num">${growth[m] ? growth[m].read : ''}</td><td class="num">${growth[m] ? growth[m].want : ''}</td></tr>`).join('')}
          </tbody></table></details>
      </div>`;
  }

  function bindReadingCharts(root) {
    const setYear = (y) => { if (!y) return; ui().panelYear = y; save(); renderDashboard(root); };
    $('#panelYear', root).onchange = (e) => setYear(e.target.value);
    $$('.year-pick [data-year]', root).forEach((b) => (b.onclick = () => setYear(b.dataset.year)));
    $$('.hero-link', root).forEach((a) => (a.onclick = (e) => { e.preventDefault(); goToList('leido', a.dataset.period); }));
    const D = window.__readingData;
    $$('.chart-wrap', root).forEach((wrap) => {
      const tip = $('.chart-tip', wrap), svg = $('svg', wrap);
      const hide = () => {
        tip.hidden = true;
        $$('.hit', svg).forEach((h) => h.classList.remove('on'));
        $$('.xhair, .dot', svg).forEach((el) => el.setAttribute('visibility', 'hidden'));
      };
      const show = (hit) => {
        const m = +hit.dataset.m;
        hide();
        hit.classList.add('on');
        if (hit.dataset.tip === 'bar') {
          const l = D.perMonth[m];
          tip.innerHTML = `<b>${MONTHS_LONG[m]} ${D.year}</b><div>${l.length} libro${l.length === 1 ? '' : 's'} leído${l.length === 1 ? '' : 's'}</div>
            ${l.length ? `<ul>${l.slice(0, 8).map((it) => `<li>${esc(it.title)}</li>`).join('')}${l.length > 8 ? `<li class="muted">y ${l.length - 8} más…</li>` : ''}</ul><div class="tip-hint">Pulsa para ver la lista</div>` : ''}`;
        } else {
          const g = D.growth[m];
          const x = +hit.getAttribute('x') + +hit.getAttribute('width') / 2;
          const xh = $('.xhair', svg); xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
          const vb = svg.viewBox.baseVal, ph = vb.height - 16 - 26, max = +svg.dataset.max;
          tip.innerHTML = `<b>Final de ${MONTHS_LONG[m]} ${D.year}</b>
            <div class="tip-row"><i style="background:${CHART.read}"></i>Leído <b>${g.read}</b></div>
            <div class="tip-row"><i style="background:${CHART.want}"></i>Pendiente <b>${g.want}</b></div>
            <div class="tip-hint">Pulsa una línea para ver su lista</div>`;
          ['read', 'want'].forEach((k) => {
            const dot = $(`.dot-${k}`, svg);
            dot.setAttribute('cx', x); dot.setAttribute('cy', 16 + ph - (g[k] / max) * ph); dot.setAttribute('visibility', 'visible');
          });
        }
        tip.hidden = false;
        const box = wrap.getBoundingClientRect(), hb = hit.getBoundingClientRect();
        let left = hb.left - box.left + hb.width / 2 - tip.offsetWidth / 2;
        left = Math.max(0, Math.min(left, box.width - tip.offsetWidth));
        tip.style.left = `${left}px`;
        tip.style.top = '0px';
      };
      $$('.hit', svg).forEach((h) => {
        h.addEventListener('mouseenter', () => show(h));
        h.addEventListener('click', () => {
          if (h.dataset.go && h.classList.contains('on')) goToList(h.dataset.go, h.dataset.period);
          else show(h);
        });
      });
      svg.addEventListener('mouseleave', hide);
      $$('.line-hit, .lbl-link', svg).forEach((el) => el.addEventListener('click', () => goToList(el.dataset.go)));
    });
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

  // Ajustes → «Tarea semanal»: completar metadatos y buscar lanzamientos (server.py, WeeklyTask)
  const DAYS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
  let weeklyPoll = null;
  async function renderWeekly(root) {
    clearTimeout(weeklyPoll);
    const box = $('#weeklyBody', root);
    if (!box) return;
    let st;
    try { st = await api('GET', '/weekly'); } catch (e) { box.innerHTML = '<p class="overdue">No se pudo consultar el servidor.</p>'; return; }
    if (!$('#weeklyBody', root)) return;
    const when = (iso) => iso ? `${DAYS[(new Date(iso).getDay() + 6) % 7]} ${fmtDate(iso)} a las ${esc(iso.slice(11, 16))}` : '';
    box.innerHTML = `
      <form id="weeklyForm" class="weekly-form">
        <label class="switch"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}><i></i><b>Activada</b></label>
        <div class="weekly-when">
          <label><span class="field-lbl">Día</span><select name="day">${DAYS.map((d, i) => `<option value="${i}" ${st.day === i ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
          <label><span class="field-lbl">Hora</span><input class="input" type="time" name="time" value="${esc(st.time)}" required></label>
        </div>
        <label class="check-row"><input type="checkbox" name="metadata" ${st.metadata ? 'checked' : ''}><span>Completar toda la librería (metadatos y portadas)</span></label>
        <label class="check-row"><input type="checkbox" name="upcoming" ${st.upcoming ? 'checked' : ''}><span>Buscar próximos lanzamientos${st.upcomingConfigured ? '' : ' <span class="overdue">(falta <code>BIBLIOTECA_HARDCOVER_TOKEN</code>)</span>'}</span></label>
        <div class="detail-actions" style="margin-top:4px">
          <button class="btn">Guardar</button>
          <button type="button" class="btn secondary" id="weeklyRun" ${st.running ? 'disabled' : ''}>${st.running ? 'En marcha…' : 'Ejecutar ahora'}</button>
        </div>
      </form>
      <p class="muted" style="margin:10px 0 0">${st.enabled && st.next ? `Próxima: <b>${when(st.next)}</b>` : 'Desactivada.'}</p>
      ${st.last && st.last.at ? `<p class="muted" style="margin:4px 0 0">Última (${esc(st.last.reason || 'programada')}): ${when(st.last.at)} · ${esc(st.last.result || '')}</p>` : ''}`;
    $('#weeklyForm', root).onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      await api('PUT', '/weekly', { enabled: f.enabled.checked, day: +f.day.value, time: f.time.value, metadata: f.metadata.checked, upcoming: f.upcoming.checked });
      toast('Tarea semanal guardada');
      renderWeekly(root);
    };
    $('#weeklyRun', root).onclick = async () => {
      await api('POST', '/weekly/run');
      toast('Tarea semanal en marcha: el progreso se ve en cada apartado');
      renderWeekly(root);
    };
    if (st.running) weeklyPoll = setTimeout(() => renderWeekly(root), 5000);
  }

  // Ajustes → Calibre-Web: revisar su catálogo (OPDS) y añadir los libros que faltan
  let calibrePoll = null;
  async function renderCalibre(root) {
    clearTimeout(calibrePoll);
    const box = $('#calibreBody', root);
    if (!box) return;
    let st;
    try { st = await api('GET', '/calibre/sync'); } catch (e) { box.innerHTML = '<p class="overdue">No se pudo consultar el servidor.</p>'; return; }
    if (!$('#calibreBody', root)) return;
    const r = st.results;
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    const row = (b, kind) => `<label class="check-row cal-row"><input type="checkbox" data-uid="${esc(b.uid)}" data-kind="${kind}" checked>
      <span><b>${esc(b.title)}</b>${kind === 'wished' && b.itemTitle !== b.title ? ` <span class="muted">(en Deseados: ${esc(b.itemTitle)})</span>` : ''}
        <span class="muted"> · ${esc(b.creators || 'sin autor')}${b.group ? ` · ${esc(b.group)}${b.seriesOrder ? ` nº ${esc(b.seriesOrder)}` : ''}` : ''}</span>
        ${b.read ? ' <span class="status status-completed">Leído en Calibre-Web</span>' : ''}
        ${(b.genres || []).length ? `<br><span class="cal-genres">${b.genres.map((g) => `<span class="tag genre">${esc(g)}</span>`).join(' ')}</span>` : ''}
        ${(b.formats || []).length ? ` <small class="muted">${esc(b.formats.join(', '))}</small>` : ''}</span></label>`;
    const readCount = [...r.new, ...r.wished].filter((b) => b.read).length;
    box.innerHTML = !st.configured
      ? `<p class="muted">Revisa los libros de tu Calibre-Web (por su catálogo <b>OPDS</b>) y añade a la biblioteca los que no tienes.</p>
         <p class="overdue" style="margin-bottom:0">Falta configurarlo: añade <code>BIBLIOTECA_CALIBRE_WEB_URL</code>, <code>BIBLIOTECA_CALIBRE_WEB_USER</code> y <code>BIBLIOTECA_CALIBRE_WEB_PASSWORD</code> al <code>.env</code> del servidor y reinicia con <code>docker compose up -d</code>.</p>`
      : `<p class="muted">Revisa los libros de <b>${esc(st.url)}</b> (catálogo OPDS) y añade a la biblioteca los que no tienes: como <b>digitales</b>, en <b>Pendiente</b>, con su serie, géneros (etiquetas de Calibre) y portada. Nada se añade sin que lo elijas.</p>
        <div class="detail-actions" style="margin-top:0">
          ${st.running ? '<button class="btn secondary" id="calStop">Detener</button>' : '<button class="btn" id="calScan"><i class="ic ic-refresh"></i> Revisar Calibre-Web</button>'}
          ${st.lastRun && !st.running ? `<span class="muted" style="align-self:center;font-size:13px">Última revisión: ${fmtDate(st.lastRun)}</span>` : ''}
        </div>
        ${st.running ? `<div style="margin-top:12px"><div class="bar" style="margin-bottom:8px"><div style="width:${pct || 6}%"></div></div>
          <p style="margin:0">${st.phase === 'import' ? `Añadiendo ${st.done} de ${st.total}` : ''} <span class="muted">${esc(st.current || 'Conectando…')}</span></p></div>` : ''}
        ${st.errors.length ? `<p class="overdue" style="font-size:13px">${st.errors.slice(-6).map(esc).join('<br>')}</p>` : ''}
        ${!st.running && st.lastRun ? `
          <p style="margin:14px 0 8px"><b>${r.total}</b> libros en Calibre-Web · <b>${r.present}</b> ya en tu biblioteca · <b>${r.new.length}</b> nuevos${r.wished.length ? ` · <b>${r.wished.length}</b> en Deseados` : ''}${r.ignored ? ` · ${r.ignored} descartados (<a href="#" id="calUnignore">volver a proponerlos</a>)` : ''}</p>
          ${r.wished.length ? `<h3>Están en <i class="ic ic-wand"></i> Deseados → pasarán a tu biblioteca (digital)</h3><div class="check-list">${r.wished.map((b) => row(b, 'wished')).join('')}</div>` : ''}
          ${r.new.length ? `<h3 style="margin-top:14px">Nuevos</h3>
            <div class="cal-tools"><a href="#" data-all="1">Marcar todos</a> · <a href="#" data-all="0">Ninguno</a></div>
            <div class="check-list cal-list">${r.new.map((b) => row(b, 'new')).join('')}</div>` : ''}
          ${r.new.length || r.wished.length ? `
            ${readCount ? `<label class="check-row" style="margin-top:10px"><input type="checkbox" id="calRead"> <span>Marcar como <b>leídos</b> (con fecha de hoy) los ${readCount} que están leídos en Calibre-Web</span></label>` : ''}
            <div class="detail-actions"><button class="btn" id="calAdd">Añadir seleccionados</button>
              ${r.new.length ? '<button class="btn secondary" id="calIgnore">No volver a proponer los seleccionados</button>' : ''}</div>`
          : '<p><i class="ic ic-sparkles"></i> Tu biblioteca ya tiene todos los libros de Calibre-Web.</p>'}` : ''}`;
    const go = (sel, fn) => { const el = $(sel, box); if (el) el.onclick = fn; };
    go('#calScan', async () => { await api('POST', '/calibre/sync'); renderCalibre(root); });
    go('#calStop', async () => { await api('POST', '/calibre/sync/cancel'); renderCalibre(root); });
    go('#calUnignore', async (e) => { e.preventDefault(); await api('POST', '/calibre/unignore'); await api('POST', '/calibre/sync'); renderCalibre(root); });
    $$('[data-all]', box).forEach((a) => (a.onclick = (e) => { e.preventDefault(); $$('.cal-list input', box).forEach((c) => (c.checked = a.dataset.all === '1')); }));
    const picked = () => $$('[data-uid]:checked', box).map((c) => c.dataset.uid);
    go('#calAdd', async () => {
      const ids = picked();
      if (!ids.length) { toast('No has elegido ningún libro'); return; }
      await api('POST', '/calibre/import', { ids, markRead: !!$('#calRead', box)?.checked });
      renderCalibre(root);
    });
    go('#calIgnore', async () => {
      const ids = $$('[data-kind="new"]:checked', box).map((c) => c.dataset.uid);
      if (!ids.length) { toast('No has elegido ningún libro'); return; }
      if (!confirm(`¿No volver a proponer ${ids.length} libro${ids.length === 1 ? '' : 's'}?`)) return;
      await api('POST', '/calibre/ignore', { ids });
      renderCalibre(root);
    });
    if (st.running) calibrePoll = setTimeout(async () => {
      if (!$('#calibreBody', root)) return;
      const now = await api('GET', '/calibre/sync');
      if (!now.running) {
        await reload();
        if (now.phase === 'import' && now.added) toast(`${now.added} libro${now.added === 1 ? '' : 's'} añadido${now.added === 1 ? '' : 's'} desde Calibre-Web`);
      }
      renderCalibre(root);
    }, 1500);
  }

  function renderSettings(root, tab = 'general') {
    if (tab === 'usuarios') { renderPatrons(root); return; }
    root.innerHTML = `
      <h1>Datos y copias de seguridad</h1>
      <div class="two-col">
        <div class="card">
          <h2>Copia de seguridad</h2>
          <p class="muted">Los datos de los tres grupos se guardan en la base de datos SQLite del servidor (<code>biblioteca.db</code>). La <b>copia completa</b> lleva la base de datos y todas las portadas; el JSON y el CSV, solo los datos (sin las imágenes).</p>
          <div class="detail-actions">
            <a class="btn" href="api/backup.zip" download title="Base de datos y portadas en un ZIP"><i class="ic ic-save"></i> Copia completa (ZIP)</a>
            <button class="btn secondary" id="expJson">Exportar JSON</button>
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
          <h2>Tarea semanal</h2>
          <p class="muted">Una vez a la semana completa los metadatos de la librería y busca los próximos lanzamientos, sin tener que lanzarlo a mano. Si el servidor está apagado a esa hora, esa semana se salta.</p>
          <div id="weeklyBody"><p class="muted">Cargando…</p></div>
        </div>
        <div class="card" style="grid-column:1 / -1" id="calibreCard">
          <h2>Calibre-Web</h2>
          <div id="calibreBody"><p class="muted">Cargando…</p></div>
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
    renderWeekly(root);
    renderCalibre(root);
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

  // app instalable y sin conexión (solo con HTTPS o en localhost)
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* sigue funcionando sin él */ });
  }

  loadMetaSources();
  loadBgSources();
  loadVgSources();
  reload().then(migrateLegacy).then(() => { showPendingSummary(); save(); if (!location.hash) location.replace(link('catalogo')); route(); }).catch(() => {
    $('#app').innerHTML = `<div class="card empty"><div class="big"><i class="ic ic-plug"></i></div><h2>No se puede conectar con el servidor</h2>
      <p>Arranca la aplicación con <code>python3 server.py</code> y abre <a href="http://localhost:8000">http://localhost:8000</a>.</p></div>`;
  });
})();
