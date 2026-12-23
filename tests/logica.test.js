// Pruebas de logica.js (importación CSV y orden de las series).
//   node --test tests/*.test.js
// También las lanza python3 -m unittest (tests/test_logica_js.py) si hay Node.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const L = require(path.join(__dirname, '..', 'logica.js'));

// cabecera real de la exportación de Libib (recortada a las columnas que se usan)
const LIBIB = [
  'item_type,title,creators,first_name,last_name,ean_isbn13,upc_isbn10,description,publisher,publish_date,group,tags,notes,price,length,rating,review,status,began,completed,added,copies',
  'book,Dune,Frank Herbert,,,9780441172719,0441172717,"Arena, especia y ""gusanos"".",Ace,1965,Dune,"ciencia ficción, clásico",,9.99,896,4.5,Muy bueno,Completed,2025-06-02,2025-07-15,2024-01-10,1',
  'book,Leído sin fechas,Autora,,,,,,,,,,,,,0,,Completed,,,2024-03-05,1',
  'book,En curso sin fecha,Autor,,,,,,,,,,,,,0,,In progress,,,2024-04-01,1',
  'book,Abandonado,Autor,,,,,,,,,,,,,0,,Abandoned,2024-02-01,,2024-01-01,1',
  'boardgame,Catan,Klaus Teuber,,,,,,Devir,1995,,,,,90,4,,Completed,,,2024-01-01,1',
  'movie,Una película,,,,,,,,,,,,,,0,,,,,2024-01-01,1',
  ',,,,,,,,,,,,,,,,,,,,,',
].join('\r\n');

const porTitulo = (items) => Object.fromEntries(items.map((it) => [it.title, it]));

test('parseCsv: comillas, comillas dobles, comas y saltos de línea', () => {
  const rows = L.parseCsv('﻿a,b,c\n"1,5","dijo ""hola""","dos\nlíneas"\r\n\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1,5', 'dijo "hola"', 'dos\nlíneas']]);
});

test('Libib: columnas, autor, ISBN, etiquetas y reseña', () => {
  const it = porTitulo(L.csvToItems(L.parseCsv(LIBIB), 'book')).Dune;
  assert.equal(it.type, 'book');
  assert.equal(it.creators, 'Frank Herbert');
  assert.equal(it.isbn, '9780441172719');           // se prefiere el ISBN-13
  assert.equal(it.description, 'Arena, especia y "gusanos".');
  assert.deepEqual(it.tags, ['ciencia ficción', 'clásico']);
  assert.equal(it.group, 'Dune');
  assert.equal(it.length, '896');
  assert.equal(it.rating, 4.5);
  assert.equal(it.price, '9.99');
  assert.equal(it.notes, 'Reseña: Muy bueno');
  assert.deepEqual([it.readStart, it.readEnd, it.bookState], ['2025-06-02', '2025-07-15', 'completed']);
});

test('Libib: estados sin fechas toman la fecha de alta', () => {
  const items = porTitulo(L.csvToItems(L.parseCsv(LIBIB), 'book'));
  assert.deepEqual([items['Leído sin fechas'].readEnd, items['Leído sin fechas'].bookState], ['2024-03-05', 'completed']);
  assert.deepEqual([items['En curso sin fecha'].readStart, items['En curso sin fecha'].bookState], ['2024-04-01', 'inprogress']);
  assert.equal(items.Abandonado.bookState, 'abandoned');
});

test('Libib: cada fila a su grupo; lo que no se admite queda marcado y las vacías se omiten', () => {
  const items = porTitulo(L.csvToItems(L.parseCsv(LIBIB), 'book'));
  assert.equal(items.Catan.type, 'boardgame');
  assert.equal(items.Catan.status, 'completed');     // fuera de los libros el estado se guarda tal cual
  assert.equal(items['Una película'].type, null);    // tipo no admitido: lo descarta la importación
  assert.equal(Object.keys(items).length, 6);
});

test('CSV propio en castellano con fechas dd/mm/aaaa, serie y formato', () => {
  const csv = 'Título,Autor,Serie,Nº en la serie,orden_serie,Inicio_lectura,Fin_lectura,Formato,Tipo_libro,Géneros\n'
    + 'Trono de cristal,Sarah J. Maas,Trono de cristal,,1,03/02/2025,4-3-2025,físico,novela ligera,"Fantasía, Romance"\n'
    + 'Sin número,Autora,,,,,,digital,manga,\n';
  const [a, b] = L.csvToItems(L.parseCsv(csv), 'book');
  assert.deepEqual([a.readStart, a.readEnd], ['2025-02-03', '2025-03-04']);
  assert.equal(a.seriesOrder, '1');
  assert.equal(a.physical, true);
  assert.equal(a.bookKind, 'light_novel');
  assert.deepEqual(a.genres, ['Fantasía', 'Romance']);
  assert.equal(b.physical, false);
  assert.equal(b.bookKind, 'manga');
  assert.equal(b.type, '');                           // sin columna de tipo: el grupo por defecto
});

test('Serie completa solo si el CSV trae la columna', () => {
  const sin = L.csvToItems(L.parseCsv('title\nA\n'), 'book')[0];
  assert.ok(!('seriesComplete' in sin));
  const con = L.csvToItems(L.parseCsv('title,series_complete\nA,sí\nB,\nC,desconocido\nD,no\n'), 'book');
  assert.deepEqual(con.map((it) => it.seriesComplete), [true, null, null, false]);
});

test('Sin título pero con ISBN: se usa el ISBN como título', () => {
  const [it] = L.csvToItems(L.parseCsv('title,isbn\n,9780441172719\n'), 'book');
  assert.equal(it.title, 'ISBN 9780441172719');
});

test('Nº en la serie', () => {
  assert.equal(L.parseSeriesOrder('08,5'), '8.5');
  assert.equal(L.parseSeriesOrder(' 100.100 '), '100.100');
  assert.equal(L.parseSeriesOrder(''), '');
  for (const malo of ['1000', '1.2345', 'uno', '-1']) assert.equal(L.parseSeriesOrder(malo), null, malo);
});

test('Posición en la serie: campo o número del título', () => {
  assert.equal(L.seriesIndex({ seriesOrder: '2.5', title: '7- Otro' }), 2.5);
  assert.equal(L.seriesIndex({ seriesOrder: '', title: '3- El temor de un hombre sabio' }), 3);
  assert.equal(L.seriesIndex({ seriesOrder: '', title: '1,5: Relato' }), 1.5);
  assert.equal(L.seriesIndex({ seriesOrder: '', title: '1.5 Relato' }), 1.5);   // sin guion, con decimales
  assert.equal(L.seriesIndex({ seriesOrder: '', title: '4 — Cuarto' }), 4);
  assert.equal(L.seriesIndex({ seriesOrder: '', title: '1984' }), null);
  assert.equal(L.seriesIndex({ seriesOrder: '', title: '2001: Una odisea' }), null);   // más de 3 cifras
});

test('La regla del número del título es la misma que la de server.py', () => {
  const fs = require('node:fs');
  const py = fs.readFileSync(path.join(__dirname, '..', 'server.py'), 'utf8').match(/^TITLE_NUM_RE = re\.compile\(r"(.*)"\)$/m);
  assert.ok(py, 'no se encontró TITLE_NUM_RE en server.py');
  assert.equal(L.TITLE_NUM_RE.source, py[1]);
});

test('Orden dentro de una serie', () => {
  const libros = [
    { title: 'Sin número, más nuevo', seriesOrder: '', publishDate: '2020' },
    { title: '2- Segundo', seriesOrder: '', publishDate: '2011' },
    { title: 'Relato', seriesOrder: '1.5', publishDate: '2015' },
    { title: 'Primero', seriesOrder: '1', publishDate: '2007' },
    { title: 'Sin número, más viejo', seriesOrder: '', publishDate: '2001' },
  ];
  const orden = [...libros].sort(L.compareInSeries).map((it) => it.title);
  // los numerados van por número entre sí; con los que no tienen número manda la fecha
  assert.deepEqual(orden.filter((t) => !t.startsWith('Sin')), ['Primero', 'Relato', '2- Segundo']);
  assert.ok(orden.indexOf('Sin número, más viejo') < orden.indexOf('Sin número, más nuevo'));
});

test('norm: sin tildes ni mayúsculas', () => {
  assert.equal(L.norm('Ñandú CÓMIC'), 'nandu comic');
});

// ---- resumen del año
const leido = (readEnd, extra = {}) => ({ title: 'T' + readEnd, creators: '', length: '', genres: [], group: '', rating: 0, readStart: '', status: 'completed', readEnd, ...extra });

test('Resumen: solo los terminados ese año, sin abandonados', () => {
  const s = L.yearSummary([leido('2026-01-01'), leido('2026-12-31'), leido('2025-12-31'), leido('2027-01-01'), leido(''),
    leido('2026-05-01', { status: 'abandoned' })], '2026');
  assert.deepEqual(s.books.map((b) => b.readEnd), ['2026-01-01', '2026-12-31']);
  assert.equal(s.previous, 1);
  assert.deepEqual(s.busiest, [0, 11]);   // empate: los dos meses
});

test('Resumen: páginas, el más largo y el leído a mejor ritmo', () => {
  const s = L.yearSummary([
    leido('2026-02-10', { title: 'largo', length: '900', readStart: '2026-02-01' }),    // 90 al día
    leido('2026-03-02', { title: 'veloz', length: '400', readStart: '2026-03-01' }),    // 200 al día
    leido('2026-03-05', { title: 'sin páginas', readStart: '2026-03-05' }),
    leido('2026-04-01', { title: 'al revés', length: '100', readStart: '2026-04-09' }),
  ], '2026');
  assert.deepEqual([s.pages, s.withoutPages], [1400, 1]);
  assert.deepEqual([s.longest.title, s.shortest.title, s.fastest.title], ['largo', 'al revés', 'veloz']);
  assert.equal(s.avgDays, (10 + 2 + 1) / 3);   // las fechas al revés no cuentan
});

test('Resumen: junta el mismo autor escrito de dos formas y no cuenta «Translated»', () => {
  const s = L.yearSummary([
    leido('2026-01-01', { creators: 'Jennifer L Armentrout', genres: ['Fantasy', 'Translated'] }),
    leido('2026-01-02', { creators: 'Jennifer L. Armentrout, Otra' }),
    leido('2026-01-03', { creators: 'Jennifer L. Armentrout' }),
  ], '2026');
  assert.deepEqual(s.authors, { total: 2, top: [['Jennifer L. Armentrout', 3], ['Otra', 1]] });
  assert.deepEqual(s.genres.top, [['Fantasy', 1]]);
});

test('Resumen: aguanta un año con un libro sin ningún dato', () => {
  const s = L.yearSummary([leido('2026-06-01')], '2026');
  assert.deepEqual([s.pages, s.avgDays, s.longest, s.fastest, s.authors.total], [0, 0, null, null, 0]);
});

test('El resumen se enseña una vez, en enero o febrero, si hubo lecturas', () => {
  const libros = [leido('2026-06-01')];
  assert.equal(L.pendingSummary(libros, '2027-01-01', undefined), '2026');
  assert.equal(L.pendingSummary(libros, '2027-02-28', '2025'), '2026');
  assert.equal(L.pendingSummary(libros, '2027-01-02', '2026'), '');      // ya visto
  assert.equal(L.pendingSummary(libros, '2027-03-01', undefined), '');
  assert.equal(L.pendingSummary(libros, '2026-12-31', undefined), '');
  assert.equal(L.pendingSummary([], '2027-01-01', undefined), '');
  assert.deepEqual(L.yearsRead([...libros, leido('2024-01-01')]), ['2024', '2026']);
});
