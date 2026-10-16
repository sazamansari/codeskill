import { MigrationQueryRunner } from './declarative-partitioning';

export async function applyAssessmentProctoringModesMigration(
  queryRunner: MigrationQueryRunner,
): Promise<void> {
  await queryRunner.query(`
    ALTER TABLE "assessments"
      ADD COLUMN IF NOT EXISTS "mode" varchar(50) NOT NULL DEFAULT 'proctored_standard',
      ADD COLUMN IF NOT EXISTS "submissionPolicy" varchar(50) NOT NULL DEFAULT 'auto';

    ALTER TABLE "assessment_attempts"
      ADD COLUMN IF NOT EXISTS "rawScore" double precision NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "proctoringPenalty" double precision NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "mode" varchar(50) DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS "submissionPolicy" varchar(50) DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS "captures" jsonb NOT NULL DEFAULT '[]'::jsonb;
  `);
}
