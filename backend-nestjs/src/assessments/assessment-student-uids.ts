import { BadRequestException } from '@nestjs/common';
import { extname } from 'node:path';
import {
  cellValueToString,
  parseCsvMatrix,
  validateAndLoadXlsx,
} from '../common/spreadsheet/spreadsheet.util';

const MAX_UID_ROWS = 1_000;
const INVALID_SPREADSHEET_MSG =
  'The spreadsheet could not be read. Save it as XLSX or UTF-8 CSV and try again.';

export async function parseAssessmentStudentUids(file: Express.Multer.File) {
  const extension = extname(file?.originalname || '').toLowerCase();
  if (!file?.buffer?.length || !['.csv', '.xlsx'].includes(extension)) {
    throw new BadRequestException('Choose a CSV or XLSX file with a single UID column.');
  }

  const sheetMatrices: string[][][] = [];

  if (extension === '.csv') {
    const rows = await parseCsvMatrix(file.buffer, {
      maxRows: MAX_UID_ROWS + 2,
      invalidFileMessage: INVALID_SPREADSHEET_MSG,
    });
    sheetMatrices.push(rows);
  } else {
    const workbook = await validateAndLoadXlsx(file.buffer, {
      maxRows: MAX_UID_ROWS + 2,
      invalidFileMessage: INVALID_SPREADSHEET_MSG,
    });

    for (const worksheet of workbook.worksheets) {
      const rows: string[][] = [];
      worksheet.eachRow({ includeEmpty: false }, (row) => {
        const values: string[] = [];
        for (let c = 1; c <= row.cellCount; c += 1) {
          values.push(cellValueToString(row.getCell(c)));
        }
        while (values.length > 0 && values[values.length - 1] === '') {
          values.pop();
        }
        if (values.length > 0) {
          rows.push(values);
        }
      });
      if (rows.length > 0) {
        sheetMatrices.push(rows);
      }
    }
  }

  const uniqueUids = new Map<string, string>();
  let totalRows = 0;

  for (const rows of sheetMatrices) {
    if (!rows.length) continue;

    if (rows.some((row) => row.length > 1)) {
      throw new BadRequestException('The spreadsheet must contain one column named UID.');
    }
    if (rows[0][0]?.trim().toLowerCase() !== 'uid') {
      throw new BadRequestException('The first row of each sheet must contain the UID header.');
    }
    if (rows.length - 1 > MAX_UID_ROWS) {
      throw new BadRequestException(
        `Upload up to ${MAX_UID_ROWS.toLocaleString('en-US')} UID rows at a time.`,
      );
    }

    for (const [value] of rows.slice(1)) {
      const uid = value?.trim();
      if (!uid) continue;
      totalRows++;
      const key = uid.toLowerCase();
      if (!uniqueUids.has(key)) uniqueUids.set(key, uid);
    }
  }

  if (totalRows > MAX_UID_ROWS) {
    throw new BadRequestException(
      `Upload up to ${MAX_UID_ROWS.toLocaleString('en-US')} UID rows at a time.`,
    );
  }
  if (!totalRows) {
    throw new BadRequestException('Add at least one UID below the header.');
  }

  return { uniqueUids, duplicateCount: totalRows - uniqueUids.size };
}
