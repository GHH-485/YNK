import { badRequest } from './http';

/**
 * Upload validation by REAL content, not by the filename or the browser's claim.
 * Anything that could run script in a browser (HTML, SVG, XML, JS) or on a server
 * (php, jsp, exe, ...) is refused outright, in any position of the filename
 * ("selfie.jpg.php" is blocked, "selfie.php.jpg" is blocked).
 */
const BLOCKED_EXT = new Set([
  'html', 'htm', 'xhtml', 'shtml', 'svg', 'svgz', 'xml', 'xsl', 'xslt', 'mht', 'mhtml',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'wasm',
  'php', 'php3', 'php4', 'php5', 'php7', 'phtml', 'phar', 'pht', 'jsp', 'jspx', 'asp', 'aspx', 'ashx', 'cgi', 'pl', 'py', 'rb', 'sh', 'bash', 'zsh',
  'exe', 'dll', 'msi', 'com', 'scr', 'bat', 'cmd', 'ps1', 'vbs', 'vbe', 'wsf', 'hta', 'jar', 'apk', 'app', 'lnk', 'reg', 'swf', 'htaccess',
]);

type Sig = { mime: string; inline: boolean; test: (b: Buffer) => boolean };
const starts = (b: Buffer, hex: string, offset = 0) => b.subarray(offset, offset + hex.length / 2).toString('hex') === hex;

const SIGNATURES: Sig[] = [
  { mime: 'image/png', inline: true, test: (b) => starts(b, '89504e470d0a1a0a') },
  { mime: 'image/jpeg', inline: true, test: (b) => starts(b, 'ffd8ff') },
  { mime: 'image/gif', inline: true, test: (b) => b.subarray(0, 6).toString('latin1').startsWith('GIF8') },
  { mime: 'image/webp', inline: true, test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { mime: 'application/pdf', inline: false, test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'application/zip', inline: false, test: (b) => starts(b, '504b0304') || starts(b, '504b0506') },
  { mime: 'video/mp4', inline: true, test: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  { mime: 'video/webm', inline: true, test: (b) => starts(b, '1a45dfa3') },
  { mime: 'audio/mpeg', inline: true, test: (b) => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  { mime: 'audio/ogg', inline: true, test: (b) => b.subarray(0, 4).toString('latin1') === 'OggS' },
  { mime: 'audio/wav', inline: true, test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE' },
];

/** Plain-text style formats we accept but always serve as downloads. */
const TEXT_EXT: Record<string, string> = {
  txt: 'text/plain', md: 'text/plain', csv: 'text/csv', json: 'application/json', log: 'text/plain',
};
/** Office/archive formats are ZIP containers (docx/xlsx/pptx) or legacy OLE files. */
const OFFICE_EXT = new Set(['docx', 'xlsx', 'pptx', 'zip', 'odt', 'ods', 'odp', 'doc', 'xls', 'ppt', 'rtf', '7z', 'gz']);

const HTML_LIKE = /<\s*(!doctype|html|head|body|script|svg|iframe|object|embed|meta|link|\?xml|\?php)/i;

export interface CheckedUpload { mime: string; inline: boolean }

export function checkUpload(filename: string, buffer: Buffer): CheckedUpload {
  const name = (filename || '').toLowerCase();
  const parts = name.split('.').slice(1);
  if (parts.some((p) => BLOCKED_EXT.has(p))) throw badRequest('This file type is not allowed');
  const ext = parts[parts.length - 1] ?? '';

  const head = buffer.subarray(0, 2048);
  const headText = head.toString('latin1');
  if (HTML_LIKE.test(headText)) throw badRequest('This file looks like a web page or script and is not allowed');

  const sig = SIGNATURES.find((s) => s.test(buffer));
  if (sig) {
    // Extension, if present and image-like, must agree with what the bytes really are.
    const imageExts: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
    if (imageExts[ext] && imageExts[ext] !== sig.mime) throw badRequest('File content does not match its extension');
    return { mime: sig.mime, inline: sig.inline };
  }

  if (imageExts2(ext)) throw badRequest('File content does not match its image extension');
  if (TEXT_EXT[ext]) {
    if (buffer.subarray(0, 8192).includes(0)) throw badRequest('File content does not match its extension');
    return { mime: TEXT_EXT[ext], inline: false };
  }
  if (OFFICE_EXT.has(ext)) return { mime: 'application/octet-stream', inline: false };
  // Unknown but not dangerous: store as an opaque download.
  return { mime: 'application/octet-stream', inline: false };
}

function imageExts2(ext: string) {
  return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'webm', 'mp3', 'ogg', 'wav', 'pdf'].includes(ext);
}

export const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_MB ?? 100) * 1024 * 1024;
