/** CSV in and out (RFC 4180): quoted fields, doubled quotes, line breaks in a field. */

/** @returns {Array<Object<string, string>>} one object per row, keyed by the header */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (source[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') endField();
    else if (char === '\n') endRow();
    else if (char !== '\r') field += char;
  }
  if (quoted) throw new Error('The CSV ends inside a quoted field.');
  if (field !== '' || row.length) endRow();

  const [header, ...body] = rows;
  if (!header) return [];
  const names = header.map((name) => name.trim());
  return body.map((cells, index) => {
    if (cells.length !== names.length) {
      throw new Error(`CSV row ${index + 2} has ${cells.length} fields; the header has ${names.length}.`);
    }
    return Object.fromEntries(names.map((name, i) => [name, cells[i].trim()]));
  });
}

// A spreadsheet runs a cell that starts with one of these as a formula, and
// some of these cells come from other people's web pages.
const FORMULA = /^[=+\-@\t\r]/;

function cell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = typeof value === 'string' && FORMULA.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** @param {string[]} columns @param {Object[]} rows */
export function toCsv(columns, rows) {
  return [columns, ...rows.map((row) => columns.map((name) => row[name]))].map((cells) => cells.map(cell).join(',')).join('\n') + '\n';
}
