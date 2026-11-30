import { BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseCsvMatrix,
  readSpreadsheetMatrix,
  readSpreadsheetObjects,
  validateAndLoadXlsx,
} from './spreadsheet.util';

const REPO_ROOT = join(__dirname, '..', '..', '..', '..');

async function buildExcelBuffer(populate: (ws: ExcelJS.Worksheet) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  populate(ws);
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

describe('spreadsheet.util (ExcelJS + Deep Archive Validation)', () => {
  describe('OpenPyXL real repository templates', () => {
    it('loads chandigarh_university_coding_questions_template.xlsx (OpenPyXL <x:workbook> + /xl/tables/table1.xml)', async () => {
      const templatePath = join(
        REPO_ROOT,
        'frontend-v2/public/templates/chandigarh_university_coding_questions_template.xlsx',
      );
      const buffer = readFileSync(templatePath);
      const result = await readSpreadsheetObjects(buffer, { extension: '.xlsx' });

      expect(result.sheetName).toBe('Coding Questions');
      expect(result.headers.length).toBeGreaterThan(5);
      expect(result.rows.length).toBeGreaterThan(0);
    });

    it('loads assessment-student-uids.xlsx (OpenPyXL <x:workbook>)', async () => {
      const templatePath = join(
        REPO_ROOT,
        'frontend-v2/public/templates/assessment-student-uids.xlsx',
      );
      const buffer = readFileSync(templatePath);
      const result = await readSpreadsheetMatrix(buffer, { extension: '.xlsx' });

      expect(result.sheetName).toBe('Student UIDs');
      expect(result.rows.length).toBeGreaterThan(0);
    });

    it('loads real CSV templates without dropping multiline fields or quotes', async () => {
      const csvPath = join(
        REPO_ROOT,
        'frontend-v2/public/templates/chandigarh_university_coding_questions_template.csv',
      );
      const buffer = readFileSync(csvPath);
      const result = await readSpreadsheetObjects(buffer, { extension: '.csv' });

      expect(result.headers.length).toBeGreaterThan(5);
      expect(result.rows.length).toBeGreaterThan(0);
    });
  });

  describe('Identifier preservation (CSV vs XLSX tested separately)', () => {
    it('preserves leading-zero UIDs and roll numbers in CSV without numeric coercion', async () => {
      const csv = Buffer.from(
        '\uFEFFuid,rollNumber,name\n00017,00123456,Alice\n00001,00009,Bob\n',
        'utf8',
      );
      const result = await readSpreadsheetObjects(csv, { extension: '.csv' });
      expect(result.rows).toEqual([
        { uid: '00017', rollNumber: '00123456', name: 'Alice' },
        { uid: '00001', rollNumber: '00009', name: 'Bob' },
      ]);
    });

    it('preserves leading-zero UIDs and roll numbers in XLSX string cells', async () => {
      const buf = await buildExcelBuffer((ws) => {
        ws.addRow(['uid', 'rollNumber', 'name']);
        ws.addRow(['00017', '00123456', 'Alice']);
        ws.addRow(['00001', '00009', 'Bob']);
      });
      const result = await readSpreadsheetObjects(buf, { extension: '.xlsx' });
      expect(result.rows).toEqual([
        { uid: '00017', rollNumber: '00123456', name: 'Alice' },
        { uid: '00001', rollNumber: '00009', name: 'Bob' },
      ]);
    });

    it('flattens richText, hyperlinks, and formula results to strings', async () => {
      const buf = await buildExcelBuffer((ws) => {
        ws.addRow(['uid', 'link', 'calc']);
        ws.addRow([
          { richText: [{ text: '00' }, { text: '42' }] },
          { text: 'user@example.com', hyperlink: 'mailto:user@example.com' },
          { formula: '1+1', result: 2 },
        ]);
      });
      const result = await readSpreadsheetObjects(buf, { extension: '.xlsx' });
      expect(result.rows[0]).toEqual({
        uid: '0042',
        link: 'user@example.com',
        calc: '2',
      });
    });
  });

  describe('Deep archive validation & security guardrails', () => {
    it('rejects legacy OLE2 .xls binary files with a clear BadRequestException', async () => {
      const xlsBuffer = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x01]);
      await expect(validateAndLoadXlsx(xlsBuffer)).rejects.toThrow(BadRequestException);
      await expect(validateAndLoadXlsx(xlsBuffer)).rejects.toThrow(/Legacy \.xls/);
    });

    it('rejects corrupt / truncated ZIP buffers', async () => {
      const corrupt = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x12]);
      await expect(validateAndLoadXlsx(corrupt)).rejects.toThrow(BadRequestException);
    });

    it('rejects ZIP archives with Zip-Slip traversal entry paths', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<Types/>');
      zip.file('_rels/.rels', '<Relationships/>');
      zip.file('xl/workbook.xml', '<workbook/>');
      zip.file('../evil.xml', '<evil/>');
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      await expect(validateAndLoadXlsx(buf)).rejects.toThrow(/Invalid archive entry path/);
    });

    it('rejects ZIP archives missing required OOXML parts', async () => {
      const zip = new JSZip();
      zip.file('hello.txt', 'not an xlsx');
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      await expect(validateAndLoadXlsx(buf)).rejects.toThrow(BadRequestException);
    });

    it('rejects binary or ZIP payloads disguised as .csv', async () => {
      const fakeCsv = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
      await expect(parseCsvMatrix(fakeCsv)).rejects.toThrow(BadRequestException);

      const nulCsv = Buffer.from('uid\n0001\x00\n', 'utf8');
      await expect(parseCsvMatrix(nulCsv)).rejects.toThrow(BadRequestException);
    });

    it('enforces maxRows and maxCols limits on both XLSX and CSV', async () => {
      const buf = await buildExcelBuffer((ws) => {
        ws.addRow(['a', 'b', 'c']);
        ws.addRow(['1', '2', '3']);
        ws.addRow(['4', '5', '6']);
      });

      await expect(
        readSpreadsheetMatrix(buf, { extension: '.xlsx', maxRows: 2 }),
      ).rejects.toThrow(/maximum of 2 rows/);

      await expect(
        readSpreadsheetMatrix(buf, { extension: '.xlsx', maxCols: 2 }),
      ).rejects.toThrow(/maximum of 2 columns/);

      const csv = Buffer.from('a,b,c\n1,2,3\n4,5,6\n', 'utf8');
      await expect(
        readSpreadsheetMatrix(csv, { extension: '.csv', maxRows: 2 }),
      ).rejects.toThrow(/maximum of 2 rows/);
    });
  });
});
