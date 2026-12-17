/**
 * Fix list L6: an upload is accepted only when its extension, its declared type and its
 * leading bytes all agree. The browser's declared type alone is whatever the sender says.
 */
const ZIP = [0x50, 0x4b, 0x03, 0x04];
const TYPES: Record<string, { ext: string[]; magic?: number[][]; text?: boolean }> = {
  'application/pdf': { ext: ['pdf'], magic: [[0x25, 0x50, 0x44, 0x46, 0x2d]] }, // %PDF-
  'image/png': { ext: ['png'], magic: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]] },
  'image/jpeg': { ext: ['jpg', 'jpeg'], magic: [[0xff, 0xd8, 0xff]] },
  'text/csv': { ext: ['csv'], text: true },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { ext: ['xlsx'], magic: [ZIP] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: ['docx'], magic: [ZIP] },
};

const startsWith = (data: Buffer, sig: number[]) => data.length >= sig.length && sig.every((b, i) => data[i] === b);

/** Plain text: valid UTF-8 (a BOM is fine) with no NUL bytes in the first 8 KB. */
function looksLikeText(data: Buffer) {
  const head = data.subarray(0, 8192);
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head.length === data.length ? head : head.subarray(0, lastCompleteChar(head)));
    return true;
  } catch {
    return false;
  }
}
/** Cut a truncated buffer before a multi-byte character that runs past its end. */
function lastCompleteChar(b: Buffer) {
  let i = b.length;
  for (let back = 1; back <= 3 && i - back >= 0; back++) {
    const c = b[i - back]!;
    if ((c & 0xc0) === 0xc0) return i - back; // lead byte whose continuation was cut off
    if ((c & 0xc0) !== 0x80) break;
  }
  return i;
}

/** Null when the file is acceptable, otherwise the reason it is not. */
export function checkUpload(filename: string, declared: string, data: Buffer): string | null {
  const t = TYPES[declared];
  if (!t) return 'This file type is not accepted';
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  if (!ext || !t.ext.includes(ext)) return `A ${t.ext[0]!.toUpperCase()} file must end in .${t.ext.join(' or .')}`;
  if (data.length === 0) return 'The file is empty';
  if (t.text ? !looksLikeText(data) : !t.magic!.some((m) => startsWith(data, m))) {
    return `The file's contents are not a ${t.ext[0]!.toUpperCase()} file`;
  }
  return null;
}
