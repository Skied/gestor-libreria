/* BBV Collection: lógica sin DOM que comparten la web (app.js) y las pruebas.
 * En el navegador queda en window.Logica; en Node se importa con require().
 *   node --test tests/*.test.js     (pruebas: tests/logica.test.js) */
(function (root) {
  'use strict';

  const today = () => new Date().toISOString().slice(0, 10);
  // texto sin tildes y en minúsculas, para comparar
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const STATUSES = {
    notbegun: 'No empezado',
    inprogress: 'En curso',
    completed: 'Completado',
    abandoned: 'Abandonado',
  };

  // Número de orden dentro de la serie al principio del título: «1-Trono de cristal», «2.5 - …»
  // «Nº en la serie»: 0, 0.5, 8.5, 100.100… hasta 3 cifras enteras y 3 decimales (coma o punto).
  // Se conserva tal cual se escribe. Devuelve '' si está vacío, null si no es válido.
  function parseSeriesOrder(v) {
    const t = String(v ?? '').trim().replace(',', '.');
    if (!t) return '';
    const m = t.match(/^(\d{1,3})(\.\d{1,3})?$/);
    return m ? String(parseInt(m[1], 10)) + (m[2] || '') : null;
  }
  // Número del título: «1-Trono de cristal», «2.5 - Relato», «1.5 Relato», «3) …», «4 — …».
  // Es la misma regla que TITLE_NUM_RE de server.py: si se cambia una, hay que cambiar la otra.
  const TITLE_NUM_RE = /^\s*(?:(\d{1,3}[.,]\d{1,3})\s+|(\d{1,3}(?:[.,]\d{1,3})?)\s*[-.:)–—]\s*)(?=\S)/;
  const seriesIndex = (it) => {
    if (it.seriesOrder !== '' && it.seriesOrder != null) return parseFloat(it.seriesOrder);
    const m = String(it.title || '').match(TITLE_NUM_RE);
    return m ? parseFloat((m[1] || m[2]).replace(',', '.')) : null;
  };

  // Orden dentro de una serie: «Nº en la serie» o el número del título; si no hay
  // número (o es el mismo), por fecha de publicación y después por título.
  function compareInSeries(a, b) {
    const ia = seriesIndex(a), ib = seriesIndex(b);
    if (ia !== null && ib !== null && ia !== ib) return ia - ib;
    return String(a.publishDate).localeCompare(String(b.publishDate)) || a.title.localeCompare(b.title, 'es', { numeric: true });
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

  function csvToItems(rows, defaultType) {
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
      // Deseados (columnas de «Exportar todo a CSV»): solo si vienen
      ...(head.includes('owned') ? { owned: !/^(false|0|no)$/i.test(get(r, 'owned')) } : {}),
      wishPriority: ({ high: 'high', alta: 'high', medium: 'medium', media: 'medium', low: 'low', baja: 'low' })[norm(get(r, 'wishpriority', 'prioridad')).trim()] || '',
      price: get(r, 'price', 'precio').replace(',', '.').replace(/[^0-9.]/g, ''),
      releaseDate: iso(get(r, 'releasedate', 'release_date', 'fecha_salida')),
      // tipo de libro: novel/novela, light_novel/novela ligera, manga, comic/cómic (vacío = el de por defecto)
      bookKind: ({ novel: 'novel', novela: 'novel', light_novel: 'light_novel', lightnovel: 'light_novel', novela_ligera: 'light_novel', light: 'light_novel', manga: 'manga', comic: 'comic', comics: 'comic' })[norm(get(r, 'book_kind', 'bookkind', 'tipo_libro', 'tipo_de_libro')).trim().replace(/[\s-]+/g, '_')] || '',
      status,
      readStart,
      readEnd,
      // solo si el CSV trae la columna: si no, cada libro hereda el valor de su serie
      ...(hasSeriesCol ? { seriesComplete: ((v) => (!v.trim() || /^(-1|null|desconocid[oa]|unknown)$/i.test(v.trim()) ? null : yes(v)))(get(r, ...seriesCols)) } : {}),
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

  const Logica = { STATUSES, norm, today, TITLE_NUM_RE, parseSeriesOrder, seriesIndex, compareInSeries, parseCsv, csvToItems };
  if (typeof module !== 'undefined' && module.exports) module.exports = Logica;
  else root.Logica = Logica;
})(typeof window !== 'undefined' ? window : globalThis);
