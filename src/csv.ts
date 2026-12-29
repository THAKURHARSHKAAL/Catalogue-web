// Parts list to and from a spreadsheet file, so long lists can be filled in with Excel.
import { quantity, type Row } from './types.ts';

const HEAD = ['No', 'Part number', 'Name', 'Quantity', 'Note'];

export function toCsv(rows: Row[]): string {
  const cell = (v: string | number) => (/[",\n\r;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = rows.map((r, i) => [i + 1, r.partNo, r.name, quantity(r), r.note]);
  return '\ufeff' + [HEAD, ...lines].map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n'; // the mark makes Excel read UTF-8
}

export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\ufeff/, '');
  const first = s.slice(0, s.search(/[\r\n]|$/));
  const sep = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
  const out: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); out.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.some((c) => c.trim()));
}

/** Fill in numbers, names and notes by the "No" column. Quantities always come from the 3D file. */
export function applyCsv(rows: Row[], text: string): { rows: Row[]; changed: number } {
  const [head, ...lines] = parseCsv(text);
  const col = (name: string) => (head ?? []).findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  const [no, partNo, name, , note] = HEAD.map(col);
  if (no < 0 || (partNo < 0 && name < 0 && note < 0))
    throw new Error('This file needs a “No” column and at least one of “Part number”, “Name” or “Note”. Download the list first and fill that in.');
  const next = rows.map((r) => ({ ...r }));
  const seen = new Set<number>();
  for (const line of lines) {
    const i = Number(line[no]) - 1;
    const r = next[i];
    if (!r) throw new Error(`Number ${line[no] || '(empty)'} in the file is not in this parts list.`);
    if (seen.has(i)) throw new Error(`Number ${line[no]} is in the file twice.`);
    seen.add(i);
    if (partNo >= 0) r.partNo = (line[partNo] ?? '').trim();
    if (name >= 0 && line[name]?.trim()) r.name = line[name].trim();
    if (note >= 0) r.note = (line[note] ?? '').trim();
  }
  const changed = next.filter((r, i) => r.partNo !== rows[i].partNo || r.name !== rows[i].name || r.note !== rows[i].note).length;
  return { rows: next, changed };
}
