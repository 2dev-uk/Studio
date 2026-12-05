import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, toCsv, sheetsText, splitSheets, xlsxSheets, xlsSheets } from '../js/sheets.js';
import { readAttachments } from '../js/attachments.js';
import { xlsxSample, xlsSample, mockFile } from './helpers.js';

test('parseCsv handles quotes, embedded delimiters and newlines, CRLF, a BOM and other delimiters', () => {
  assert.deepEqual(parseCsv('\ufeffa,b,c\r\n1,"x, y","say ""hi"""\r\n"multi\nline",,\r\n'), [['a', 'b', 'c'], ['1', 'x, y', 'say "hi"'], ['multi\nline', '', '']]);
  assert.deepEqual(parseCsv('a;b\n1,5;2'), [['a', 'b'], ['1,5', '2']]);
  assert.deepEqual(parseCsv('a\tb\n1\t2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('only'), [['only']]);
  assert.deepEqual(parseCsv(''), []);
});

test('toCsv and parseCsv round-trip; several sheets survive sheetsText and splitSheets', () => {
  const rows = [['Name', 'Note'], ['A, B', 'line1\nline2'], ['q"uote', '']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  const book = [{ name: 'One', rows }, { name: 'Two', rows: [['x']] }];
  assert.deepEqual(splitSheets(sheetsText(book)), book);
  assert.deepEqual(splitSheets(sheetsText([book[0]])), [{ name: '', rows }]);
});

const XLSX_ROWS = [
  ['Region', 'Date', '', 'Total <net>'],
  ['North, "coastal"', '2025-12-09', '2025-12-09 18:00', '1234.5'],
  ['Rich text', '', 'TRUE', 'Region!'],
  ['', '', '', ''],
  ['0.3', '#DIV/0!', '', ''],
];
test('xlsxSheets reads strings, dates, booleans, formula results and sparse cells from every sheet', async () => {
  assert.deepEqual(await xlsxSheets(xlsxSample()), [{ name: 'Sales & costs', rows: XLSX_ROWS }, { name: 'Notes', rows: [['Only cell']] }]);
  const { zipAll } = await import('./helpers.js');
  const noResult = zipAll({ 'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><f>SUM(B1:C1)&amp;"x"</f></c><c r="B1"><v>2</v></c></row></sheetData></worksheet>' });
  assert.deepEqual((await xlsxSheets(noResult))[0].rows, [['=SUM(B1:C1)&"x"', '2']], 'a formula saved without its result is shown as written');
});

const XLS_ROWS = [
  ['Name', 'Ünïcode ✓', 'Rich', 'Ext'],
  ['3.14159', '42', '1.5', '0.5'],
  ['-7', '25.99', '', ''],
  ['2025-12-09', '2025-12-09 18:00', '46000', ''],
  ['formula text', '7', 'TRUE', '#ERROR'],
  ['L'.repeat(20) + 'é'.repeat(10), '', '', ''],
];
test('xlsSheets reads a BIFF8 workbook from normal and mini-stream containers', () => {
  for (const mini of [false, true]) assert.deepEqual(xlsSheets(xlsSample({ mini })), [{ name: 'Sheet1', rows: XLS_ROWS }, { name: 'Nötes', rows: [['Only ✓ cell']] }], `mini=${mini}`);
  assert.throws(() => xlsSheets(Buffer.from('plain text, not a workbook'.repeat(30))), /Not an Excel 97-2003 workbook/);
});

test('workbooks are attached as CSV text, one block per sheet', async () => {
  const { items, problems } = await readAttachments([mockFile('book.xlsx', xlsxSample()), mockFile('old.xls', xlsSample())]);
  assert.deepEqual(problems, []);
  assert.deepEqual(items.map((f) => [f.name, f.mime]), [['book.xlsx', 'text/plain'], ['old.xls', 'text/plain']]);
  assert.equal(items[0].text, '# Sheet: Sales & costs\nRegion,Date,,Total <net>\n"North, ""coastal""",2025-12-09,2025-12-09 18:00,1234.5\nRich text,,TRUE,Region!\n,,,\n0.3,#DIV/0!,,\n\n# Sheet: Notes\nOnly cell\n');
  assert.deepEqual(splitSheets(items[1].text).map((s) => s.name), ['Sheet1', 'Nötes']);
  assert.deepEqual(splitSheets(items[1].text)[0].rows, XLS_ROWS);
});
