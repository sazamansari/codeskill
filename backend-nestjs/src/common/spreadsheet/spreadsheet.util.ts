import { BadRequestException } from '@nestjs/common';
import { parseString as parseCsvString } from 'fast-csv';
import * as ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { posix as posixPath } from 'node:path';
import { SaxesParser, type SaxesTag } from 'saxes';

const SPREADSHEETML_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

const MAX_ZIP_ENTRIES = 500;
const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MiB
const MAX_COMPRESSION_RATIO = 200;
const RATIO_CHECK_MIN_BYTES = 64 * 1024;
const MAX_WORKSHEETS = 50;
const DEFAULT_MAX_ROWS = 20_000;
const DEFAULT_MAX_COLS = 16_384;

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export interface ReadSpreadsheetOptions {
  /** File extension (e.g. '.xlsx' or '.csv') */
  extension: string;
  /** Maximum rows to read from the primary worksheet (or CSV) */
  maxRows?: number;
  /** Maximum columns allowed per row */
  maxCols?: number;
  /** Error message when the spreadsheet cannot be parsed */
  invalidFileMessage?: string;
}

export interface ParsedSheetMatrix {
  sheetName: string;
  rows: string[][];
}

export interface ParsedSheetObjects {
  sheetName: string;
  headers: string[];
  rows: Record<string, string>[];
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function getRelsBaseDir(entryPath: string): string {
  // e.g. "_rels/.rels" -> "", "xl/_rels/workbook.xml.rels" -> "xl",
  // "xl/worksheets/_rels/sheet1.xml.rels" -> "xl/worksheets"
  const dir = posixPath.dirname(entryPath);
  if (dir === '_rels') return '';
  if (dir.endsWith('/_rels')) return dir.slice(0, -'/_rels'.length);
  return dir;
}

/**
 * XML-parser-driven OOXML normalizer (no regex / blind string replacement).
 * - Strips redundant `x:` prefix on SpreadsheetML elements (e.g. OpenPyXL `<x:workbook>`)
 *   and maps `xmlns:x` to default `xmlns`.
 * - Resolves leading-slash `.rels` targets (e.g. `Target="/xl/tables/table1.xml"`)
 *   relative to the `.rels` owner directory so ExcelJS can resolve tables & parts.
 */
function normalizeOoxmlXml(xmlInput: string, entryPath: string): { changed: boolean; xml: string } {
  const xml = xmlInput.charCodeAt(0) === 0xfeff ? xmlInput.slice(1) : xmlInput;
  const isRels = entryPath.endsWith('.rels');
  const relsBaseDir = isRels ? getRelsBaseDir(entryPath) : '';

  let changed = false;
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'];
  const parser = new SaxesParser({ xmlns: true });

  parser.on('opentag', (tag: SaxesTag) => {
    const stripXPrefix = tag.prefix === 'x' && tag.uri === SPREADSHEETML_NS;
    if (stripXPrefix) changed = true;

    const tagName = stripXPrefix ? tag.local : tag.name;
    let attrsStr = '';

    for (const [attrName, attr] of Object.entries(tag.attributes)) {
      let outName = attrName;
      let outVal = attr.value;

      if (stripXPrefix && attrName === 'xmlns:x') {
        outName = 'xmlns';
      }

      const targetModeAttr = tag.attributes.TargetMode;
      const targetModeVal =
        typeof targetModeAttr === 'string' ? targetModeAttr : targetModeAttr?.value;
      if (
        isRels &&
        tag.local === 'Relationship' &&
        (!tag.uri || tag.uri === RELS_NS) &&
        attrName === 'Target' &&
        outVal.startsWith('/') &&
        targetModeVal !== 'External'
      ) {
        outVal = posixPath.relative(relsBaseDir, outVal.slice(1));
        changed = true;
      }

      attrsStr += ` ${outName}="${escapeXmlAttr(outVal)}"`;
    }

    out.push(`<${tagName}${attrsStr}>`);
  });

  parser.on('closetag', (tag: SaxesTag) => {
    const stripXPrefix = tag.prefix === 'x' && tag.uri === SPREADSHEETML_NS;
    const tagName = stripXPrefix ? tag.local : tag.name;
    out.push(`</${tagName}>`);
  });

  parser.on('text', (text: string) => {
    out.push(escapeXmlText(text));
  });

  parser.on('cdata', (cdata: string) => {
    out.push(`<![CDATA[${cdata}]]>`);
  });

  parser.on('error', (err: Error) => {
    throw err;
  });

  parser.write(xml).close();

  return { changed, xml: changed ? out.join('') : xmlInput };
}

function assertValidZipEntryPath(entryPath: string): void {
  if (
    !entryPath ||
    entryPath.startsWith('/') ||
    entryPath.includes('\\') ||
    entryPath.split('/').some((seg) => seg === '..')
  ) {
    throw new BadRequestException('Invalid archive entry path in spreadsheet.');
  }
}

/**
 * Validates XLSX archive structure, CRC32 integrity, entry count, Zip-Slip paths,
 * uncompressed size limits, compression ratios, and worksheet/row/column bounds,
 * then loads into an ExcelJS Workbook.
 */
export async function validateAndLoadXlsx(
  buffer: Buffer,
  options?: { maxRows?: number; maxCols?: number; invalidFileMessage?: string },
): Promise<ExcelJS.Workbook> {
  const invalidMsg =
    options?.invalidFileMessage ||
    'The spreadsheet could not be read. Save it as XLSX or UTF-8 CSV and try again.';

  if (!buffer || buffer.length < 4) {
    throw new BadRequestException(invalidMsg);
  }

  if (buffer.length >= OLE2_MAGIC.length && buffer.subarray(0, OLE2_MAGIC.length).equals(OLE2_MAGIC)) {
    throw new BadRequestException(
      'Legacy .xls format is not supported. Save the file as XLSX or UTF-8 CSV and try again.',
    );
  }

  if (!buffer.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)) {
    throw new BadRequestException(invalidMsg);
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  } catch {
    throw new BadRequestException(invalidMsg);
  }

  const entries = Object.values(zip.files);
  if (entries.length === 0 || entries.length > MAX_ZIP_ENTRIES) {
    throw new BadRequestException(invalidMsg);
  }

  const requiredParts = ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml'];
  for (const part of requiredParts) {
    if (!zip.file(part)) {
      throw new BadRequestException(invalidMsg);
    }
  }

  let totalUncompressed = 0;
  let needsRepack = false;

  for (const entry of entries) {
    assertValidZipEntryPath(entry.name);
    if (entry.dir) continue;

    // Decompress and verify CRC32 + uncompressed byte bounds
    let rawBytes: Uint8Array;
    try {
      rawBytes = await entry.async('uint8array');
    } catch {
      throw new BadRequestException(invalidMsg);
    }

    totalUncompressed += rawBytes.byteLength;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw new BadRequestException('The spreadsheet exceeds the maximum allowed uncompressed size.');
    }

    const compressedSize = (entry as unknown as { _data?: { compressedSize?: number } })._data
      ?.compressedSize;
    if (
      rawBytes.byteLength > RATIO_CHECK_MIN_BYTES &&
      typeof compressedSize === 'number' &&
      compressedSize > 0 &&
      rawBytes.byteLength / compressedSize > MAX_COMPRESSION_RATIO
    ) {
      throw new BadRequestException('The spreadsheet exceeds safe compression limits.');
    }

    if (entry.name.endsWith('.xml') || entry.name.endsWith('.rels')) {
      try {
        const text = Buffer.from(rawBytes).toString('utf8');
        const normalized = normalizeOoxmlXml(text, entry.name);
        if (normalized.changed) {
          zip.file(entry.name, normalized.xml);
          needsRepack = true;
        }
      } catch {
        throw new BadRequestException(invalidMsg);
      }
    }
  }

  const loadBuffer = needsRepack ? await zip.generateAsync({ type: 'nodebuffer' }) : buffer;

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(loadBuffer as unknown as ExcelJS.Buffer);
  } catch {
    throw new BadRequestException(invalidMsg);
  }

  if (workbook.worksheets.length === 0 || workbook.worksheets.length > MAX_WORKSHEETS) {
    throw new BadRequestException(invalidMsg);
  }

  const maxRows = options?.maxRows ?? DEFAULT_MAX_ROWS;
  const maxCols = options?.maxCols ?? DEFAULT_MAX_COLS;

  for (const ws of workbook.worksheets) {
    if (ws.rowCount > maxRows) {
      throw new BadRequestException(`Spreadsheet exceeds the maximum of ${maxRows} rows.`);
    }
    if (ws.columnCount > maxCols) {
      throw new BadRequestException(`Spreadsheet exceeds the maximum of ${maxCols} columns.`);
    }
  }

  return workbook;
}

/**
 * Extracts a cell's string representation without dropping leading zeros or
 * failing on richText, hyperlink, or formula cells.
 */
export function cellValueToString(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return cell.text || val.toISOString();

  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text ?? '').join('');
    }
    if ('text' in val && 'hyperlink' in val) {
      return typeof val.text === 'string' ? val.text : String(val.text ?? '');
    }
    if ('formula' in val || 'sharedFormula' in val) {
      const result = (val as ExcelJS.CellFormulaValue).result;
      if (result === null || result === undefined) return '';
      if (result instanceof Date) return result.toISOString();
      if (typeof result === 'object' && 'error' in result) return '';
      return String(result);
    }
    if ('error' in val) return '';
  }

  return cell.text || '';
}

/**
 * Parses a UTF-8 CSV buffer into string rows without numeric type coercion,
 * preserving leading zeros (e.g. '00017') and multiline quoted fields.
 */
export async function parseCsvMatrix(
  buffer: Buffer,
  options?: { maxRows?: number; maxCols?: number; invalidFileMessage?: string },
): Promise<string[][]> {
  const invalidMsg =
    options?.invalidFileMessage ||
    'The spreadsheet could not be read. Save it as XLSX or UTF-8 CSV and try again.';

  if (!buffer || buffer.length === 0) {
    throw new BadRequestException(invalidMsg);
  }

  if (
    buffer.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC) ||
    (buffer.length >= OLE2_MAGIC.length && buffer.subarray(0, OLE2_MAGIC.length).equals(OLE2_MAGIC)) ||
    buffer.includes(0x00)
  ) {
    throw new BadRequestException(invalidMsg);
  }

  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  const maxRows = options?.maxRows ?? DEFAULT_MAX_ROWS;
  const maxCols = options?.maxCols ?? DEFAULT_MAX_COLS;

  return new Promise<string[][]>((resolve, reject) => {
    const rows: string[][] = [];
    let settled = false;

    const stream = parseCsvString<string[], string[]>(text, {
      headers: false,
      trim: false,
      ignoreEmpty: false,
    })
      .on('data', (row: string[]) => {
        if (settled) return;
        if (rows.length >= maxRows) {
          settled = true;
          stream.destroy();
          reject(new BadRequestException(`Spreadsheet exceeds the maximum of ${maxRows} rows.`));
          return;
        }
        if (row.length > maxCols) {
          const trimmed = row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)));
          while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') {
            trimmed.pop();
          }
          if (trimmed.length > maxCols) {
            settled = true;
            stream.destroy();
            reject(new BadRequestException(`Spreadsheet exceeds the maximum of ${maxCols} columns.`));
            return;
          }
          rows.push(trimmed);
          return;
        }
        const normalized = row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)));
        while (normalized.length > 0 && normalized[normalized.length - 1] === '') {
          normalized.pop();
        }
        rows.push(normalized);
      })
      .on('error', () => {
        if (settled) return;
        settled = true;
        reject(new BadRequestException(invalidMsg));
      })
      .on('end', () => {
        if (settled) return;
        settled = true;
        resolve(rows);
      });
  });
}

function extractWorksheetMatrix(worksheet: ExcelJS.Worksheet): string[][] {
  const rows: string[][] = [];
  worksheet.eachRow({ includeEmpty: false }, (row) => {
    const values: string[] = [];
    const colCount = row.cellCount;
    for (let c = 1; c <= colCount; c += 1) {
      values.push(cellValueToString(row.getCell(c)));
    }
    // Trim trailing empty cells
    while (values.length > 0 && values[values.length - 1] === '') {
      values.pop();
    }
    if (values.length > 0) {
      rows.push(values);
    }
  });
  return rows;
}

/**
 * Reads the primary worksheet (or CSV) into a 2D matrix of strings.
 */
export async function readSpreadsheetMatrix(
  buffer: Buffer,
  options: ReadSpreadsheetOptions,
): Promise<ParsedSheetMatrix> {
  const ext = options.extension.toLowerCase();
  if (ext === '.csv') {
    const rows = await parseCsvMatrix(buffer, options);
    return { sheetName: 'CSV', rows };
  }
  if (ext === '.xlsx') {
    const workbook = await validateAndLoadXlsx(buffer, options);
    const worksheet = workbook.worksheets[0];
    return {
      sheetName: worksheet.name,
      rows: extractWorksheetMatrix(worksheet),
    };
  }
  throw new BadRequestException(
    options.invalidFileMessage || 'Unsupported file format. Please upload a .csv or .xlsx file.',
  );
}

export function matrixToObjects(rows: string[][]): Record<string, string>[] {
  if (rows.length === 0) return [];
  const headerRow = rows[0].map((h) => h.trim());
  const objects: Record<string, string>[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const hasAnyValue = row.some((cell) => cell.trim() !== '');
    if (!hasAnyValue) continue;

    const record: Record<string, string> = {};
    for (let c = 0; c < headerRow.length; c += 1) {
      const header = headerRow[c];
      if (!header) continue;
      record[header] = row[c] ?? '';
    }
    objects.push(record);
  }

  return objects;
}

export interface LoadedSpreadsheetSheets {
  sheetNames: string[];
  getSheetObjects: (sheetName: string) => Record<string, string>[];
}

/**
 * Auto-detects XLSX (ZIP) vs legacy XLS (rejected) vs UTF-8 CSV from a raw Buffer,
 * validates archive/CSV integrity, and exposes multi-sheet object extraction.
 */
export async function loadSpreadsheetSheetsFromBuffer(
  buffer: Buffer,
  options?: { maxRows?: number; maxCols?: number; invalidFileMessage?: string },
): Promise<LoadedSpreadsheetSheets> {
  const invalidMsg =
    options?.invalidFileMessage ||
    'The spreadsheet could not be read. Save it as XLSX or UTF-8 CSV and try again.';

  if (!buffer || buffer.length === 0) {
    throw new BadRequestException(invalidMsg);
  }

  if (buffer.length >= OLE2_MAGIC.length && buffer.subarray(0, OLE2_MAGIC.length).equals(OLE2_MAGIC)) {
    throw new BadRequestException(
      'Legacy .xls format is not supported. Save the file as XLSX or UTF-8 CSV and try again.',
    );
  }

  if (buffer.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)) {
    const workbook = await validateAndLoadXlsx(buffer, options);
    const sheetMap = new Map<string, string[][]>();
    for (const ws of workbook.worksheets) {
      sheetMap.set(ws.name, extractWorksheetMatrix(ws));
    }
    return {
      sheetNames: workbook.worksheets.map((ws) => ws.name),
      getSheetObjects: (name: string) => matrixToObjects(sheetMap.get(name) ?? []),
    };
  }

  const csvRows = await parseCsvMatrix(buffer, options);
  return {
    sheetNames: ['Sheet1'],
    getSheetObjects: () => matrixToObjects(csvRows),
  };
}

/**
 * Reads the primary worksheet (or CSV) into header-keyed string objects,
 * matching SheetJS `sheet_to_json(..., { defval: '' })` semantics without
 * dropping leading zeros or coercing identifiers.
 */
export async function readSpreadsheetObjects(
  buffer: Buffer,
  options: ReadSpreadsheetOptions,
): Promise<ParsedSheetObjects> {
  const { sheetName, rows } = await readSpreadsheetMatrix(buffer, options);
  if (rows.length === 0) {
    return { sheetName, headers: [], rows: [] };
  }

  const headerRow = rows[0].map((h) => h.trim());
  return { sheetName, headers: headerRow, rows: matrixToObjects(rows) };
}
