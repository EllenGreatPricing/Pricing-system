/**
 * Turns a chosen file into CSV text for the import endpoints. CSV files pass through;
 * Excel workbooks (.xlsx) have their first sheet converted here in the browser. The Excel
 * reader is loaded only when an .xlsx file is picked, so it adds nothing to normal page loads.
 * Numbers are kept as the text Excel stored, never passed through floating point.
 */
export const IMPORT_ACCEPT = '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const escapeCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export async function fileToCsv(file: File): Promise<string> {
  if (/\.xls$/i.test(file.name)) throw new Error('Old .xls files are not supported. Save the workbook as .xlsx or .csv and choose it again.');
  if (!/\.xlsx$/i.test(file.name)) return file.text();
  const { readSheet } = await import('read-excel-file/browser');
  const rows = await readSheet<string>(file, { parseNumber: (s: string) => s });
  if (rows.length === 0) return '';
  const header = rows[0]!.map((h) => String(h ?? '').trim().toLowerCase());
  const cell = (v: unknown, col: number): string => {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) {
      // Excel dates arrive at midnight UTC. A "period" column wants the month only.
      const iso = v.toISOString();
      return header[col] === 'period' ? iso.slice(0, 7) : iso.slice(0, 10);
    }
    return String(v).trim();
  };
  return rows
    .filter((r) => r.some((c) => c !== null && String(c).trim() !== ''))
    .map((r, i) => r.map((c, col) => escapeCell(i === 0 ? header[col]! : cell(c, col))).join(','))
    .join('\n');
}
