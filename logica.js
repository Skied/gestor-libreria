/* BBV Collection: lógica sin DOM que comparten la web (app.js) y las pruebas.
 * En el navegador queda en window.Logica; en Node se importa con require().
 *   node --test tests/*.test.js     (pruebas: tests/logica.test.js) */
(function (root) {
  'use strict';

  const today = () => new Date().toISOString().slice(0, 10);
  // texto sin tildes y en minúsculas, para comparar
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const STATUSES = {
    notbegun: 'Pendiente',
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

  // ---------------------------------------------------------------- lecturas de un libro
  // La última va en readStart / readEnd (o readUndated: terminada sin saber cuándo) y las
  // anteriores en pastReads: [{ start, end }]. Aquí, solo las terminadas, de la primera a la última.
  const lecturas = (it) => [...(it.pastReads || []),
    ...((it.readEnd || it.readUndated) && it.status !== 'abandoned' ? [{ start: it.readStart, end: it.readEnd }] : [])];
  // Fecha de la última lectura terminada; '' si no se sabe
  const ultimaLectura = (it) => lecturas(it).map((l) => l.end || '').sort().pop() || '';
  /* Filas de la ficha [{ start, end, undated }] → campos del libro, o { error }.
   * Las vacías no cuentan; solo una puede estar sin terminar, y es la actual. */
  function componerLecturas(filas) {
    const l = filas.filter((f) => f.start || f.end || f.undated).map((f) => ({ start: f.start || '', end: f.undated ? '' : f.end || '', undated: !!f.undated }));
    if (l.some((f) => f.start && f.end && f.end < f.start)) return { error: 'El fin de lectura no puede ser anterior al inicio' };
    const abiertas = l.filter((f) => !f.end && !f.undated);
    if (abiertas.length > 1) return { error: 'Solo puede haber una lectura sin terminar: pon el fin de las demás o marca «sin fecha»' };
    const hechas = l.filter((f) => !abiertas.includes(f)).sort((a, b) => (a.end || a.start).localeCompare(b.end || b.start));
    const actual = abiertas[0] || hechas.pop() || { start: '', end: '', undated: false };
    return { readStart: actual.start, readEnd: actual.end, readUndated: actual.undated, pastReads: hechas.map(({ start, end }) => ({ start, end })) };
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
      let readUndated = false;
      // relecturas (solo en la exportación propia): «inicio/fin; inicio/fin», con el hueco vacío si no hay fecha
      const pastReads = get(r, 'past_reads', 'pastreads').split(';').filter((x) => x.includes('/'))
        .map((x) => { const [a, b] = x.split('/'); return { start: iso(a), end: iso(b) }; });
      const readEnd = iso(get(r, 'read_end', 'readend', 'completed', 'fin_lectura'));
      if (type === 'book' || (type === '' && defaultType === 'book')) {
        // El estado de los libros sale de las fechas: un «completado» sin fecha de fin es
        // «leído, sin fecha»; un «en curso» sin inicio toma la fecha de alta.
        readUndated = !readEnd && (status === 'completed' || yes(get(r, 'read_undated', 'readundated')));
        if (status === 'inprogress' && !readStart && !readEnd) readStart = added || today();
      }
      const review = get(r, 'review', 'resena');
      return {
      type,
      bookState: status === 'abandoned' ? 'abandoned' : readEnd || readUndated ? 'completed' : readStart ? 'inprogress' : 'notbegun',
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
      readUndated,
      pastReads,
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

  // ---- resumen del año
  // Nombre comparable: «Jennifer L Armentrout» = «Jennifer L. Armentrout»
  const nameKey = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // Los más repetidos: [[nombre, veces]], con la forma más usada de cada nombre
  function ranking(names, max) {
    const by = new Map();
    for (const n of names) {
      const k = nameKey(n);
      if (!k) continue;
      const e = by.get(k) || { n: 0, forms: {} };
      e.n++; e.forms[n] = (e.forms[n] || 0) + 1;
      by.set(k, e);
    }
    const all = [...by.values()].map((e) => [Object.entries(e.forms).sort((a, b) => b[1] - a[1])[0][0], e.n]);
    return { total: all.length, top: all.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max) };
  }
  const pagesOf = (it) => parseInt(it.length, 10) || 0;
  // Días de lectura contando el primero y el último; 0 si falta una fecha o están al revés
  const readDays = (it) => {
    const d = (Date.parse(it.readEnd) - Date.parse(it.readStart)) / 864e5 + 1;
    return d >= 1 ? Math.round(d) : 0;
  };
  // Años con algún libro terminado, del más antiguo al más reciente
  // Una entrada por lectura terminada con fecha (las relecturas cuentan cada una en la suya).
  // `year` puede ser también un mes: '2026-12'
  const finishedIn = (items, year = '') => items.flatMap((it) => lecturas(it).filter((l) => l.end && l.end.startsWith(year))
    .map((l) => ({ ...it, readStart: l.start, readEnd: l.end })));
  const yearsRead = (items) => [...new Set(finishedIn(items).map((it) => it.readEnd.slice(0, 4)))].sort();
  /* Resumen de los libros terminados en un año. Se calcula al vuelo: si en enero apuntas
   * uno que acabaste en diciembre, el resumen ya lo cuenta. */
  function yearSummary(items, year) {
    const books = finishedIn(items, year).sort((a, b) => a.readEnd.localeCompare(b.readEnd) || a.title.localeCompare(b.title));
    const best = (list, value) => list.reduce((m, it) => (!m || value(it) > value(m) ? it : m), null);
    const paged = books.filter(pagesOf);
    const timed = books.filter(readDays);
    const months = Array.from({ length: 12 }, (_, m) => books.filter((it) => +it.readEnd.slice(5, 7) === m + 1));
    const top = Math.max(0, ...months.map((l) => l.length));
    return {
      year, books, months,
      pages: paged.reduce((n, it) => n + pagesOf(it), 0),
      withoutPages: books.length - paged.length,
      previous: finishedIn(items, String(year - 1)).length,
      busiest: top ? months.map((l, m) => (l.length === top ? m : -1)).filter((m) => m >= 0) : [],
      avgDays: timed.length ? timed.reduce((n, it) => n + readDays(it), 0) / timed.length : 0,
      longest: best(paged, pagesOf),
      shortest: best(paged, (it) => -pagesOf(it)),
      fastest: best(paged.filter(readDays), (it) => pagesOf(it) / readDays(it)),
      authors: ranking(books.flatMap((it) => String(it.creators || '').split(',').map((s) => s.trim())), 5),
      genres: ranking(books.flatMap((it) => it.genres || []).filter((g) => norm(g) !== 'translated'), 6),   // lo pone el traductor de EPUB
      series: ranking(books.map((it) => it.group || ''), 5),
      favourites: books.filter((it, i) => it.rating >= 4 && books.findIndex((x) => x === it || (it.id && x.id === it.id)) === i).sort((a, b) => b.rating - a.rating).slice(0, 6),
    };
  }
  // Año cuyo resumen toca enseñar al abrir la app: el anterior, una vez, en enero o febrero
  function pendingSummary(items, now, seen) {
    const prev = String(+now.slice(0, 4) - 1);
    return now.slice(5, 7) <= '02' && !(seen >= prev) && finishedIn(items, prev).length ? prev : '';
  }

  // ---- ¿qué leo / a qué juego ahora?
  // Reparte los pendientes que se pueden empezar en tres listas, cada una con su motivo:
  //   serie:   el siguiente de una serie que ya has empezado (la más reciente primero)
  //   gusto:   por los géneros y autores de lo que has terminado
  //   espera:  lo que más tiempo lleva en la biblioteca
  // `disponible(it)` deja fuera, por ejemplo, lo prestado. Cada elemento: { it, motivos: [texto] }.
  const SIN_GENERO = new Set(['translated', 'fiction', 'general']);
  function recomendar(items, { hoy = today(), disponible = () => true } = {}) {
    const fecha = (f) => String(f).split('-').reverse().join('/');
    // solo el primero: los demás suelen ser traductores o ilustradores (y en videojuegos es la plataforma)
    const autores = (it) => (it.type === 'videogame' ? [] : [String(it.creators || '').split(',')[0].trim()].filter(Boolean));
    const cuantos = (n) => `${n} ${items[0].type === 'book' ? 'libro' : 'juego'}${n === 1 ? '' : 's'}`;
    const generos = (it) => [...new Set((it.genres || []).map(norm))].filter((g) => !SIN_GENERO.has(g));
    const obra = (it) => nameKey(it.title) + '|' + nameKey(autores(it)[0]);
    // lo que se está releyendo también está terminado
    const hecho = (it) => it.status === 'completed' || (it.status === 'inprogress' && lecturas(it).length > 0);
    const hechos = items.filter(hecho);
    const obrasHechas = new Set(hechos.map(obra));

    // gusto: qué parte de cada género de la biblioteca se ha terminado (así no gana siempre el más común)
    const dias = (f) => Math.max(0, (Date.parse(hoy) - Date.parse(f)) / 864e5);
    const peso = (it) => {
      if (it.status === 'abandoned') return -0.7;
      if (!hecho(it)) return it.status === 'inprogress' ? 0.6 : 0;
      const nota = +it.rating ? (it.rating - 2.5) / 1.7 : 1;
      const fin = ultimaLectura(it);
      // cuenta más lo reciente; un libro sin fecha es de hace tiempo, y los juegos no tienen fecha
      return nota * (fin ? 0.35 + 0.65 * Math.exp(-dias(fin) / 180) : it.type === 'book' ? 0.35 : 1);
    };
    const porGenero = {}, porAutor = {};
    for (const it of items) {
      const w = peso(it), fin = hecho(it) ? 1 : 0;
      for (const g of generos(it)) { const x = (porGenero[g] ||= { w: 0, hay: 0, fin: 0 }); x.w += w; x.hay++; x.fin += fin; }
      for (const a of autores(it)) { const x = (porAutor[nameKey(a)] ||= { w: 0, fin: 0 }); x.w += w; x.fin += fin; }
    }
    const valor = (g) => porGenero[g].w / (porGenero[g].hay + 3);
    const afinidad = (it) => {
      const g = generos(it).map(valor).sort((a, b) => b - a).slice(0, 3);
      const a = Math.max(0, ...autores(it).map((x) => porAutor[nameKey(x)].w));
      return (g.length ? g.reduce((s, x) => s + x, 0) / g.length : 0) + 0.5 * Math.min(1, a / 2);
    };
    const porGusto = (it) => {
      const out = [];
      const a = autores(it).filter((x) => porAutor[nameKey(x)].fin && porAutor[nameKey(x)].w > 0).sort((x, y) => porAutor[nameKey(y)].fin - porAutor[nameKey(x)].fin)[0];
      if (a) out.push(`Has terminado ${cuantos(porAutor[nameKey(a)].fin)} de ${a}`);
      const g = (it.genres || []).filter((x) => porGenero[norm(x)]?.fin && valor(norm(x)) > 0).sort((x, y) => valor(norm(y)) - valor(norm(x)))[0];
      if (g) out.push(`Has terminado ${cuantos(porGenero[norm(g)].fin)} de ${g}`);
      return out;
    };

    // qué se puede empezar: lo suelto y, de cada serie, solo el que toca
    const series = new Map(), sueltos = [], siguientes = [];
    for (const it of items) {
      const k = it.group ? nameKey(it.group) : '';
      if (k) series.set(k, [...(series.get(k) || []), it]);
      else if (it.status === 'notbegun' && !obrasHechas.has(obra(it))) sueltos.push(it);
    }
    for (const lista of series.values()) {
      if (lista.some((it) => (it.status === 'inprogress' && !hecho(it)) || it.status === 'abandoned')) continue;
      const leidos = lista.filter(hecho);
      const nums = leidos.map(seriesIndex).filter((n) => n !== null);
      const quedan = lista.filter((it) => it.status === 'notbegun' && !obrasHechas.has(obra(it)) && !nums.includes(seriesIndex(it))).sort(compareInSeries);
      if (!quedan.length) continue;
      if (!leidos.length) {
        const n = seriesIndex(quedan[0]);
        if (n === null || n <= 1) sueltos.push(quedan[0]);   // si falta el primero, no se propone la serie
        continue;
      }
      const tope = nums.length ? Math.max(...nums) : null;
      const it = (tope !== null && quedan.find((x) => seriesIndex(x) > tope)) || quedan[0];
      if (tope !== null && seriesIndex(it) - tope > 1) continue;   // falta alguno por medio
      const ultimo = leidos.map(ultimaLectura).sort().pop();
      siguientes.push({ it, ultimo, n: leidos.length,
        motivos: [`Has terminado ${cuantos(leidos.length)} de «${it.group}»${ultimo ? `; el último, el ${fecha(ultimo)}` : ''}`] });
    }
    const libres = sueltos.filter(disponible);
    const serie = siguientes.filter((x) => disponible(x.it)).sort((a, b) => b.ultimo.localeCompare(a.ultimo) || b.n - a.n);
    const conGusto = libres.map((it) => ({ it, v: afinidad(it), motivos: porGusto(it) })).filter((x) => x.motivos.length).sort((a, b) => b.v - a.v);
    const espera = [...libres, ...serie.map((x) => x.it)].filter((it) => it.added)
      .map((it) => ({ it, v: afinidad(it), motivos: [`En tu biblioteca desde el ${fecha(it.added)}`, ...porGusto(it).slice(0, 1)] }))
      .sort((a, b) => a.it.added.localeCompare(b.it.added) || b.v - a.v);
    const limpia = (xs) => xs.map(({ it, motivos }) => ({ it, motivos }));
    return { serie: limpia(serie), gusto: limpia(conGusto), espera: limpia(espera) };
  }

  const Logica = { lecturas, componerLecturas, finishedIn, yearsRead, yearSummary, pendingSummary, readDays, STATUSES, norm, today, TITLE_NUM_RE, parseSeriesOrder, seriesIndex, compareInSeries, parseCsv, csvToItems, recomendar };
  if (typeof module !== 'undefined' && module.exports) module.exports = Logica;
  else root.Logica = Logica;
})(typeof window !== 'undefined' ? window : globalThis);
