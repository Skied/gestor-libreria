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

test('Libib: «completado» sin fecha es leído sin fecha; «en curso» toma la de alta', () => {
  const items = porTitulo(L.csvToItems(L.parseCsv(LIBIB), 'book'));
  assert.deepEqual([items['Leído sin fechas'].readEnd, items['Leído sin fechas'].readUndated, items['Leído sin fechas'].bookState], ['', true, 'completed']);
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

// ---- recomendar
const pend = (id, x = {}) => ({ id, type: 'book', title: id, creators: '', genres: [], group: '', seriesOrder: '', status: 'notbegun', rating: 0, readEnd: '', added: '2026-01-01', publishDate: '', ...x });
const acabado = (id, x = {}) => pend(id, { status: 'completed', readEnd: '2026-06-01', ...x });
const ids = (xs) => xs.map((x) => x.it.id);

test('recomendar: de cada serie, solo el que toca', () => {
  const s = (id, group, n, x = {}) => pend(id, { group, seriesOrder: n, ...x });
  const r = L.recomendar([
    acabado('A1', { group: 'A', seriesOrder: '1' }), s('A2', 'A', '2'), s('A3', 'A', '3'),
    s('B1', 'B', '1'), s('B2', 'B', '2'),                                             // sin empezar: el primero
    s('C2', 'C', '2'),                                                                // falta el primero
    acabado('D1', { group: 'D', seriesOrder: '1' }), s('D3', 'D', '3'),                 // falta el 2
    s('E1', 'E', '1', { status: 'inprogress' }), s('E2', 'E', '2'),                   // ya va por ella
    acabado('F6', { group: 'F', seriesOrder: '6' }), s('F6bis', 'F', '6'),              // duplicado de uno leído
  ], { hoy: '2026-12-23' });
  assert.deepEqual(ids(r.serie), ['A2']);
  assert.match(r.serie[0].motivos[0], /Has terminado 1 libro de «A»; el último, el 01\/06\/2026/);
  assert.deepEqual(ids(r.espera).sort(), ['A2', 'B1']);
});

test('recomendar: el gusto sale de lo terminado, no del género más común', () => {
  const r = L.recomendar([
    ...[1, 2, 3].map((n) => acabado('r' + n, { genres: ['Romance'], creators: 'Ana' })), acabado('f1', { genres: ['Fantasy'] }),
    ...Array.from({ length: 30 }, (_, n) => pend('f' + (n + 10), { genres: ['Fantasy'] })), pend('R', { genres: ['Romance'], creators: 'Eva' }), pend('X', { genres: ['Terror'] }),
  ], { hoy: '2026-12-23' });
  assert.equal(r.gusto[0].it.id, 'R');
  assert.deepEqual(r.gusto[0].motivos, ['Has terminado 3 libros de Romance']);
  assert.ok(!ids(r.gusto).includes('X'));             // sin nada en común no se dice que sea a tu gusto
});

test('recomendar: lo que más espera primero, sin prestados ni ya leídos; en videojuegos la plataforma no es autor', () => {
  const r = L.recomendar([pend('nuevo', { added: '2026-12-01' }), pend('viejo', { added: '2025-01-01' }), pend('prestado', { added: '2024-01-01' }),
    acabado('Dune', { creators: 'Frank Herbert' }), pend('otra', { title: 'Dune', creators: 'Frank Herbert' })], { disponible: (it) => it.id !== 'prestado' });
  assert.deepEqual(ids(r.espera), ['viejo', 'nuevo']);
  const v = (id, x) => pend(id, { type: 'videogame', creators: 'Nintendo Switch', ...x });
  assert.deepEqual(L.recomendar([v('a', { status: 'completed' }), v('b')]).gusto, []);
  assert.deepEqual(L.recomendar([]), { serie: [], gusto: [], espera: [] });
});

// ---- lecturas: sin fecha y relecturas
test('las relecturas cuentan cada una en su año; las que no tienen fecha, en ninguno', () => {
  const it = { ...acabado('Dune', { readEnd: '2026-03-10', rating: 5 }), pastReads: [{ start: '', end: '' }, { start: '2025-01-01', end: '2025-01-09' }, { start: '', end: '2026-01-05' }] };
  assert.equal(L.lecturas(it).length, 4);
  assert.deepEqual(L.yearsRead([it]), ['2025', '2026']);
  const s = L.yearSummary([it], '2026');
  assert.deepEqual([s.books.length, s.previous, s.favourites.length], [2, 1, 1]);
  // mientras se relee, las lecturas anteriores siguen contando
  assert.equal(L.finishedIn([{ ...it, status: 'inprogress', readEnd: '' }], '2026').length, 1);
  assert.deepEqual(L.yearsRead([acabado('x', { readEnd: '', readUndated: true })]), []);
});

test('componerLecturas: la abierta o la más reciente es la actual', () => {
  const f = (start, end, undated = false) => ({ start, end, undated });
  assert.deepEqual(L.componerLecturas([f('', '')]), { readStart: '', readEnd: '', readUndated: false, pastReads: [] });
  assert.deepEqual(L.componerLecturas([f('2026-12-24', ''), f('', '', true)]), { readStart: '2026-12-24', readEnd: '', readUndated: false, pastReads: [{ start: '', end: '' }] });
  assert.deepEqual(L.componerLecturas([f('', '2026-02-01'), f('', '2020-02-01'), f('', '', true)]),
    { readStart: '', readEnd: '2026-02-01', readUndated: false, pastReads: [{ start: '', end: '' }, { start: '', end: '2020-02-01' }] });
  assert.ok(L.componerLecturas([f('2026-01-01', ''), f('2026-02-01', '')]).error);
  assert.ok(L.componerLecturas([f('2026-01-05', '2026-01-01')]).error);
});

test('recomendar: un leído sin fecha hace avanzar su serie, y releer uno no la bloquea', () => {
  const s = (id, n, x) => pend(id, { group: 'Saga', seriesOrder: n, ...x });
  assert.deepEqual(ids(L.recomendar([s('uno', '1', { status: 'completed', readUndated: true }), s('dos', '2')]).serie), ['dos']);
  assert.deepEqual(ids(L.recomendar([s('uno', '1', { status: 'inprogress', readStart: '2026-12-01', pastReads: [{ start: '', end: '' }] }), s('dos', '2')]).serie), ['dos']);
});

test('CSV propio: conserva las lecturas sin fecha y las relecturas', () => {
  const [a, b] = L.csvToItems(L.parseCsv('type,title,status,readStart,readEnd,readUndated,pastReads\nbook,A,completed,,,true,\nbook,B,completed,,2026-01-02,false,"/; 2020-01-01/2020-02-01"'), 'book');
  assert.deepEqual([a.readUndated, a.readEnd, a.pastReads], [true, '', []]);
  assert.deepEqual([b.readUndated, b.pastReads], [false, [{ start: '', end: '' }, { start: '2020-01-01', end: '2020-02-01' }]]);
});
