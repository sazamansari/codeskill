import * as ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAssessmentStudentUids } from './assessment-student-uids';

const REPO_ROOT = join(__dirname, '..', '..', '..');

const upload = (originalname: string, contents: string | Buffer) => ({
  originalname,
  buffer: typeof contents === 'string' ? Buffer.from(contents) : contents,
}) as Express.Multer.File;

describe('Assessment student UID file', () => {
  it('reads CSV UIDs literally and counts case-insensitive duplicates', async () => {
    const data = await parseAssessmentStudentUids(
      upload('uids.csv', '\ufeffUID\n00017\n  CS001  \ncs001\n\n'),
    );
    expect([...data.uniqueUids]).toEqual([
      ['00017', '00017'],
      ['cs001', 'CS001'],
    ]);
    expect(data.duplicateCount).toBe(1);
  });

  it('reads UIDs from an Excel workbook while preserving leading zeros', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Students');
    sheet.addRow(['UID']);
    sheet.addRow(['00017']);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const data = await parseAssessmentStudentUids(upload('uids.xlsx', buffer));
    expect([...data.uniqueUids.keys()]).toEqual(['00017']);
  });

  it('reads the actual repository assessment-student-uids.xlsx OpenPyXL template', async () => {
    const templateBuffer = readFileSync(
      join(REPO_ROOT, 'frontend-v2/public/templates/assessment-student-uids.xlsx'),
    );
    const data = await parseAssessmentStudentUids(
      upload('assessment-student-uids.xlsx', templateBuffer),
    );
    expect(data.uniqueUids.size).toBeGreaterThan(0);
  });

  it.each([
    ['UID,Email\nCS001,alice@example.invalid', 'one column named UID'],
    ['Email\nalice@example.invalid', 'UID header'],
    ['UID\n\n', 'at least one UID'],
  ])('rejects invalid CSV structure %j', async (contents, error) => {
    await expect(parseAssessmentStudentUids(upload('uids.csv', contents))).rejects.toThrow(error);
  });
});
