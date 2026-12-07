/** Context filters for corpus integrity candidates. Masks preserve source offsets. */

export function mask(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

/** Match document voice without treating quoted source examples as residue. */
export function unquoted(text: string): string {
  return text.replace(/(`+)[\s\S]*?\1|"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)'(?:[^']|(?<=\w)'(?=\w))*'(?!\w)/g, mask)
    .replace(/^\s*>.*$/gm, mask);
}

/**
 * Mask only quotations and backtick spans within one line. Unlike `unquoted`, a
 * code fence or `>` callout stays visible: our own "> TBD" callouts and BibTeX
 * `author = {TBD}` fields are debt, not quoted source content.
 */
export function unquotedInline(line: string): string {
  return line.replace(/`[^`\n]+`|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?<!\w)'(?:[^'\n]|(?<=\w)'(?=\w))*'(?!\w)/g, mask);
}

// Same escaped-pipe convention as the citation-table reader.
export function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/)
    .map(cell => cell.replace(/\\\|/g, '|').trim());
}

export function fieldName(text: string): string {
  return text.replace(/[`*]|__/g, '').replace(/[-_]/g, ' ').trim().toLowerCase();
}

/** Filter table cells without changing match offsets or escaped pipes. */
export function maskCells(line: string, skip: (cell: string, index: number) => boolean): string {
  let index = line.trimStart().startsWith('|') ? -1 : 0;
  return line.split(/(?<!\\)\|/).map(cell => skip(cell.trim(), index++) ? mask(cell) : cell).join('|');
}

const TYPE_FIELD = /^(?:(?:source|content|document|paper) )?type$|^genre$/;

/** Only type fields describe this REF; cited titles and narrative do not. */
export function submissionText(line: string, inFrontmatter: boolean, metadata: Record<string, unknown>,
  inProfile: boolean): string {
  let field = '';
  let value = '';
  if (inFrontmatter) {
    const key = line.match(/^([\w-]+):/);
    if (!key) return '';
    field = fieldName(key[1]);
    value = String(metadata[key[1]] ?? '');
  } else if (inProfile) {
    const cells = line.trim().startsWith('|') ? tableCells(line) : [];
    const pair = line.match(/^\s*(?:[-*+]\s+)?\*{0,2}([^:]+?):\*{0,2}\s*(.*)$/);
    field = fieldName(cells[0] ?? pair?.[1] ?? '');
    value = cells[1] ?? pair?.[2] ?? '';
  }
  return TYPE_FIELD.test(field) ? value : '';
}

export interface TableContext {
  headers: string[];
  rows: string[][];
  data: boolean;
}

const SEPARATOR = /^\s*\|?\s*:?-{3,}/;

/** Infer table structure once; categories need no growing list of label headers. */
export function tableContexts(lines: string[]): TableContext[] {
  const contexts: TableContext[] = lines.map(() => ({ headers: [], rows: [], data: false }));
  for (let start = 0; start < lines.length; start++) {
    if (!lines[start].trim().startsWith('|') || !SEPARATOR.test(lines[start + 1] ?? '')) continue;
    const headers = tableCells(lines[start]).map(fieldName);
    let end = start + 2;
    while (end < lines.length && lines[end].trim().startsWith('|')) end++;
    const rows = lines.slice(start + 2, end).map(tableCells);
    const fields = headers.length === 2 && /^(field|property|attribute|key|metric)$/.test(headers[0])
      && /^(value|description|assessment)$/.test(headers[1]);
    for (let i = start; i < end; i++) contexts[i] = { headers, rows, data: i > start + 1 && !fields };
    start = end - 1;
  }
  return contexts;
}

const PLACEHOLDER = /^(?:placeholder|dummy data|sample data|illustrative only|synthetic example values?)$/i;
const NUMERIC = /^[+−-]?(?:\d+(?:[.,]\d+)*|\.\d+)(?:\s*%|\s*±\s*\d+(?:\.\d+)?)?$/;
const shortCategory = (cell: string): boolean => cell.length <= 40 && cell.split(/\s+/).length <= 4 && !NUMERIC.test(cell);

export function placeholderText(line: string, cells: string[], table: TableContext): string {
  if (!table.data) return line;
  return maskCells(line, (cell, index) => {
    // Explicit markers (<placeholder>, etc.) and missing measurements remain debt (#4810).
    if (!PLACEHOLDER.test(cell) || /^(?:results?|accuracy|score|count|tokens|n)$/i.test(table.headers[index] ?? '')
      || table.rows.some(row => NUMERIC.test(row[index] ?? ''))) return false;
    const column = table.rows.map(row => row[index] ?? '');
    const repeatedCategories = column.length > 1 && column.every(shortCategory) && new Set(column).size < column.length;
    return cells.some(value => NUMERIC.test(value)) || repeatedCategories;
  });
}

/** Negation applies within the claim's clause, not an earlier sentence. */
export function affirmativeExperiment(line: string, index: number): boolean {
  const label = fieldName(tableCells(line)[0] ?? '').replace(/^[-+]\s*/, '');
  if (/^(?:corpus )?grade\b|^(?:grade|rating)(?: rationale)?\b/.test(label)) return false;
  const prefix = line.slice(0, index).split(/[.!?;]|\bbut\b|\bhowever\b/i).pop() ?? '';
  return !/\b(?:not|never|no|cannot|can['’]t|isn['’]t|aren['’]t|doesn['’]t)\b/i.test(prefix);
}

/** Exclude conventional citation volumes and prose discussing REF naming. */
export function templateMatch(line: string, match: RegExpMatchArray, table: TableContext, citationFile = false): boolean {
  const text = match[0].trim();
  const index = match.index!;
  if (/^tbd$/i.test(text) && text !== 'TBD') return false;
  if (/^xxx$/i.test(text)) {
    if (text === 'XXX' && (/^\.\s*\d/.test(line.slice(index + match[0].length))
      || table.headers.some(header => /^(?:citations?|references?|ref|title|volume|pages|venue|doi)$/.test(header)))) return false;
    const before = line.slice(0, index), after = line.slice(index + match[0].length);
    // OCR'd historical citations: "I.XXX, S. 287", "Magaz.-XXX , 732", "(2) XXX, 2G4".
    if (text === 'XXX' && citationFile && !/REF-$/i.test(before) && (/^\s*[,.]/.test(after) || /[.-]$/.test(before))) return false;
    // Repeated-letter stimuli such as "XXX, YYY, ZZZ" are subject matter.
    if (text === 'XXX' && /\b(?!XXX\b)([A-Z])\1\1\b/.test(line)) return false;
    if (/REF-$/i.test(line.slice(0, index))
      && !/^\s*(?:[-*+]\s+)?(?:\*\*)?REF-XXX(?:\*\*)?\s*:/i.test(line)) return false;
  }
  return true;
}

/** Retain the original matched span; trim regex boundary whitespace/delimiters. */
export function findingSpan(match: RegExpMatchArray): { text: string; index: number } {
  const text = match[0].replace(/^[\s|]+|[\s|]+$/g, '');
  return { text, index: match.index! + match[0].indexOf(text) };
}

export function excerpt(line: string, index: number, length: number, limit = 220): string {
  const compact = line.trim().replace(/\s+/g, ' ');
  if (compact.length <= limit) return compact;
  const before = line.slice(0, index).trimStart().replace(/\s+/g, ' ').length;
  const width = limit - 6;
  const start = Math.max(0, Math.min(compact.length - width, before - Math.floor((width - length) / 2)));
  const end = start + width;
  return `${start ? '...' : ''}${compact.slice(start, end)}${end < compact.length ? '...' : ''}`;
}
