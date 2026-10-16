jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => () => { } }));

import { AssessmentsService } from './assessments.service';
import { Assessment } from '../database/entities/assessment.entity';

describe('Assessment Proctoring Modes, Violations & Marks Deduction', () => {
  let service: AssessmentsService;

  const mockAssessmentRepo = {
    create: jest.fn((entity: any) => ({ ...entity, id: entity.id || 'assessment-1' })),
    save: jest.fn((entity: any) => Promise.resolve(entity)),
    findOne: jest.fn(),
    find: jest.fn(),
  };

  const mockAttemptRepo = {
    create: jest.fn((entity: any) => ({ ...entity, id: entity.id || 'attempt-1' })),
    save: jest.fn((entity: any) => Promise.resolve(entity)),
    findOne: jest.fn(),
    find: jest.fn(),
    count: jest.fn(),
  };

  const mockQuestionRepo = {
    find: jest.fn(),
    count: jest.fn(),
  };

  const mockAuditLogRepo = {
    create: jest.fn((entity: any) => entity),
    save: jest.fn((entity: any) => Promise.resolve(entity)),
  };

  const adminUser = {
    id: 'admin-uuid-1',
    email: 'admin@codeskill.com',
    role: 'admin',
  };

  const studentUser = {
    id: 'student-uuid-1',
    name: 'Test Student',
    email: 'student@codeskill.com',
    uid: 'STD-001',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AssessmentsService(
      mockAssessmentRepo as any,
      mockAttemptRepo as any,
      mockQuestionRepo as any,
      mockAuditLogRepo as any,
      null as any,
      null as any,
    );
  });

  describe('Assessment Creation in Three Modes', () => {
    it('creates a Non-Proctored assessment with proctoring and penalties disabled', async () => {
      mockQuestionRepo.count.mockResolvedValue(1);
      const dto: any = {
        title: 'Non-Proctored Quiz',
        code: 'NP-QUIZ-1',
        mode: 'non_proctored',
        durationMinutes: 30,
        sections: [
          {
            title: 'Section 1',
            questions: [{ questionId: 'q-1', marks: 10, negativeMarks: 0, order: 0 }],
          },
        ],
      };

      const result = await service.create(dto, adminUser);
      expect(result.mode).toBe('non_proctored');
      expect(result.submissionPolicy).toBe('auto');
      expect(result.proctoring.enabled).toBe(false);
      expect(result.proctoring.useCamera).toBe(false);
      expect(result.proctoring.penaltiesEnabled).toBe(false);
    });

    it('creates a Proctored Assessment — Standard with auto submission on violation', async () => {
      mockQuestionRepo.count.mockResolvedValue(1);
      const dto: any = {
        title: 'Standard Proctored Exam',
        code: 'SP-EXAM-1',
        mode: 'proctored_standard',
        durationMinutes: 60,
        sections: [
          {
            title: 'Section 1',
            questions: [{ questionId: 'q-1', marks: 10, negativeMarks: 0, order: 0 }],
          },
        ],
        proctoring: {
          useCamera: true,
          enforceFullscreen: true,
          autoSubmitOnViolation: true,
        },
      };

      const result = await service.create(dto, adminUser);
      expect(result.mode).toBe('proctored_standard');
      expect(result.submissionPolicy).toBe('auto');
      expect(result.proctoring.enabled).toBe(true);
      expect(result.proctoring.useCamera).toBe(true);
      expect(result.proctoring.autoSubmitOnViolation).toBe(true);
    });

    it('creates a Proctored Assessment — Manual Submission with autoSubmitOnViolation forced to false', async () => {
      mockQuestionRepo.count.mockResolvedValue(1);
      const dto: any = {
        title: 'Manual Submission Proctored Exam',
        code: 'MP-EXAM-1',
        mode: 'proctored_manual',
        durationMinutes: 60,
        sections: [
          {
            title: 'Section 1',
            questions: [{ questionId: 'q-1', marks: 10, negativeMarks: 0, order: 0 }],
          },
        ],
        proctoring: {
          useCamera: true,
          enforceFullscreen: true,
          penaltiesEnabled: true,
          deductionPerViolation: 2,
          maxPenaltyCap: 6,
        },
      };

      const result = await service.create(dto, adminUser);
      expect(result.mode).toBe('proctored_manual');
      expect(result.submissionPolicy).toBe('manual');
      expect(result.proctoring.enabled).toBe(true);
      expect(result.proctoring.autoSubmitOnViolation).toBe(false);
      expect(result.proctoring.penaltiesEnabled).toBe(true);
      expect(result.proctoring.deductionPerViolation).toBe(2);
      expect(result.proctoring.maxPenaltyCap).toBe(6);
    });
  });

  describe('Proctoring Violation Tracking & Manual Mode Safety', () => {
    it('does NOT force-submit in proctored_manual mode even after exceeding 5 face warnings', async () => {
      const assessment: any = {
        id: 'assessment-manual-1',
        mode: 'proctored_manual',
        submissionPolicy: 'manual',
        proctoring: {
          enabled: true,
          autoSubmitOnViolation: false,
          penaltiesEnabled: true,
          deductionPerViolation: 1,
        },
      };

      const existingViolations = [
        { type: 'face_not_detected', timestamp: new Date(Date.now() - 5000) },
        { type: 'face_not_detected', timestamp: new Date(Date.now() - 4000) },
        { type: 'looking_away', timestamp: new Date(Date.now() - 3000) },
        { type: 'multiple_faces', timestamp: new Date(Date.now() - 2000) },
      ];

      const attempt: any = {
        id: 'attempt-1',
        assessmentId: assessment.id,
        studentId: studentUser.id,
        status: 'in_progress',
        violations: existingViolations,
      };

      mockAssessmentRepo.findOne.mockResolvedValue(assessment);
      mockAttemptRepo.findOne.mockResolvedValue(attempt);

      // 5th warning occurs
      const result = await service.recordViolation(
        assessment.id,
        { type: 'face_not_detected', details: 'No face detected in video frame' },
        studentUser,
      );

      expect(result.warnings).toBe(5);
      expect(result.forceSubmit).toBe(false); // MUST BE FALSE for manual submission mode
      expect(result.provisionalPenalty).toBeGreaterThan(0);
      expect(result.totalViolations).toBe(5);
    });

    it('forces submit in proctored_standard mode when face warnings reach limit', async () => {
      const assessment: any = {
        id: 'assessment-standard-1',
        mode: 'proctored_standard',
        submissionPolicy: 'auto',
        proctoring: {
          enabled: true,
          autoSubmitOnViolation: true,
          penaltiesEnabled: false,
        },
      };

      const existingViolations = [
        { type: 'face_not_detected', timestamp: new Date(Date.now() - 5000) },
        { type: 'face_not_detected', timestamp: new Date(Date.now() - 4000) },
        { type: 'looking_away', timestamp: new Date(Date.now() - 3000) },
        { type: 'multiple_faces', timestamp: new Date(Date.now() - 2000) },
      ];

      const attempt: any = {
        id: 'attempt-2',
        assessmentId: assessment.id,
        studentId: studentUser.id,
        status: 'in_progress',
        violations: existingViolations,
      };

      mockAssessmentRepo.findOne.mockResolvedValue(assessment);
      mockAttemptRepo.findOne.mockResolvedValue(attempt);

      const result = await service.recordViolation(
        assessment.id,
        { type: 'face_not_detected', details: 'No face detected' },
        studentUser,
      );

      expect(result.warnings).toBe(5);
      expect(result.forceSubmit).toBe(true); // TRUE for standard proctoring mode
    });
  });

  describe('Centralized Marks Deduction & Penalty Calculation', () => {
    it('calculates 0 penalty for Non-Proctored assessment regardless of events', () => {
      const assessment: any = {
        mode: 'non_proctored',
        proctoring: { penaltiesEnabled: false },
      };
      const violations = [
        { type: 'tab_switch', timestamp: new Date() },
        { type: 'fullscreen_exit', timestamp: new Date() },
      ];

      const calc = service.calculateProctoringPenalty(assessment, violations);
      expect(calc.applicablePenalty).toBe(0);
      expect(calc.penaltySum).toBe(0);
    });

    it('calculates category penalties and caps at maxPenaltyCap', () => {
      const assessment: any = {
        mode: 'proctored_manual',
        proctoring: {
          penaltiesEnabled: true,
          deductionPerViolation: 1,
          violationPenalties: {
            tab_switch: 3,
            multiple_faces: 5,
          },
          maxPenaltyCap: 10,
        },
      };

      const now = Date.now();
      const violations = [
        { type: 'tab_switch', timestamp: new Date(now - 10000) }, // 3
        { type: 'tab_switch', timestamp: new Date(now - 8000) },  // 3
        { type: 'multiple_faces', timestamp: new Date(now - 6000) }, // 5
        { type: 'other_event', timestamp: new Date(now - 4000) }, // 1 (default)
      ]; // total = 3 + 3 + 5 + 1 = 12

      const calc = service.calculateProctoringPenalty(assessment, violations);
      expect(calc.penaltySum).toBe(12);
      expect(calc.applicablePenalty).toBe(10); // capped at 10
      expect(calc.deductionsBreakdown.tab_switch.deduction).toBe(6);
      expect(calc.deductionsBreakdown.multiple_faces.deduction).toBe(5);
    });

    it('deduplicates events occurring within the same second to prevent double counting', () => {
      const assessment: any = {
        mode: 'proctored_manual',
        proctoring: {
          penaltiesEnabled: true,
          deductionPerViolation: 2,
        },
      };

      const timestamp = new Date('2026-10-16T12:00:00.123Z');
      const duplicateTimestamp = new Date('2026-10-16T12:00:00.850Z'); // same second
      const violations = [
        { type: 'tab_switch', timestamp },
        { type: 'tab_switch', timestamp: duplicateTimestamp },
      ];

      const calc = service.calculateProctoringPenalty(assessment, violations);
      expect(calc.violationsCount).toBe(1);
      expect(calc.applicablePenalty).toBe(2);
    });
  });

  describe('Server-Side Evaluation & Marks Deduction Application', () => {
    it('applies deduction cleanly: finalScore = max(0, rawScore - penalty) and never drops below zero', async () => {
      const assessment: any = {
        id: 'assessment-eval-1',
        title: 'Physics Test',
        mode: 'proctored_manual',
        submissionPolicy: 'manual',
        questions: ['q-1'],
        totalMarks: 10,
        passingMarks: 5,
        negativeMarking: false,
        proctoring: {
          penaltiesEnabled: true,
          deductionPerViolation: 4,
          maxPenaltyCap: 15,
        },
      };

      const attempt: any = {
        id: 'attempt-eval-1',
        assessmentId: assessment.id,
        studentId: studentUser.id,
        status: 'in_progress',
        violations: [
          { type: 'tab_switch', timestamp: new Date(Date.now() - 10000) }, // 4
          { type: 'tab_switch', timestamp: new Date(Date.now() - 5000) },  // 4
        ], // penalty = 8
      };

      mockAssessmentRepo.findOne.mockResolvedValue(assessment);
      mockAttemptRepo.findOne.mockResolvedValue(attempt);
      mockAttemptRepo.find.mockResolvedValue([]);
      mockQuestionRepo.find.mockResolvedValue([
        {
          id: 'q-1',
          question: 'What is G?',
          questionType: 'single_choice',
          marks: 5,
          correctAnswer: 1,
        },
      ]);

      // Student gets 5 marks raw score
      const dto: any = {
        responses: [{ questionId: 'q-1', selectedAnswer: 1 }],
      };

      const response: any = await service.submitAttempt(assessment.id, dto, studentUser);

      expect(response.success).toBe(true);
      expect(response.result.rawScore).toBe(5);
      expect(response.result.proctoringPenalty).toBe(8);
      // Final marks cannot be negative: max(0, 5 - 8) = 0
      expect(response.result.score).toBe(0);
      expect(response.result.passed).toBe(false);
      expect(attempt.rawScore).toBe(5);
      expect(attempt.proctoringPenalty).toBe(8);
      expect(attempt.score).toBe(0);
    });

    it('submission is idempotent and does not apply penalties multiple times', async () => {
      const assessment: any = {
        id: 'assessment-idem-1',
        mode: 'proctored_manual',
        totalMarks: 20,
        passingMarks: 10,
        allowReview: true,
        proctoring: { penaltiesEnabled: true },
      };

      const alreadySubmittedAttempt: any = {
        id: 'attempt-idem-1',
        assessmentId: assessment.id,
        studentId: studentUser.id,
        status: 'submitted',
        rawScore: 18,
        proctoringPenalty: 3,
        score: 15,
        maxScore: 20,
        percentage: 75,
        passed: true,
        responses: [],
      };

      mockAssessmentRepo.findOne.mockResolvedValue(assessment);
      mockAttemptRepo.findOne.mockResolvedValue(alreadySubmittedAttempt);
      mockAttemptRepo.count.mockResolvedValue(1);

      // Repeat submit
      const result: any = await service.submitAttempt(assessment.id, {} as any, studentUser);

      // Verify that score remains exactly 15 and penalty is not re-applied
      expect(result.attempt.score).toBe(15);
      expect(result.attempt.rawScore).toBe(18);
      expect(result.attempt.proctoringPenalty).toBe(3);
    });
  });
});
