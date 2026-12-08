import { ResultsService } from './results.service';
import { ResultStatus, StudentStatus, UserRole } from '../common/enums';

describe('ResultsService withdrawn & graduated visibility rules', () => {
  const makeSheet = (status: ResultStatus, studentStatus: StudentStatus, isArchived: boolean) => ({
    id: 'sheet-1',
    schoolId: 'school-1',
    status,
    scoreComponents: [{ component: 'Exam', maxScore: 100 }],
    gradingSystem: 'NIGERIAN_BASIC',
    classEntity: { id: 'cls-1', classTeacherId: 't-1', classSubjects: [] },
    studentResults: [
      {
        id: 'sr-active',
        studentId: 'stu-active',
        student: { id: 'stu-active', status: StudentStatus.ACTIVE, isArchived: false },
        subjectScores: [{ id: 'ss-1', subjectId: 'sub-1', totalScore: 80, scores: [{ component: 'Exam', score: 80 }] }],
      },
      {
        id: 'sr-target',
        studentId: 'stu-target',
        student: { id: 'stu-target', status: studentStatus, isArchived },
        subjectScores: [{ id: 'ss-2', subjectId: 'sub-1', totalScore: 75, scores: [{ component: 'Exam', score: 75 }] }],
      },
    ],
  });

  const makeService = (sheet: unknown) => {
    const resultSheetRepo = {
      findOne: jest.fn().mockResolvedValue(sheet),
    };
    const service = new ResultsService(
      resultSheetRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { transaction: jest.fn().mockResolvedValue(undefined) } as never,
    );
    return { service, resultSheetRepo };
  };

  it('hides WITHDRAWN and GRADUATED students with existing scores on unpublished result sheets', async () => {
    const { service: s1 } = makeService(makeSheet(ResultStatus.DRAFT, StudentStatus.WITHDRAWN, true));
    const draftWithdrawn = await s1.getResultSheet('sheet-1', 'school-1', 'admin-1', UserRole.SCHOOL_ADMIN);
    expect(draftWithdrawn.studentResults.map((r) => r.studentId)).toEqual(['stu-active']);

    const { service: s2 } = makeService(makeSheet(ResultStatus.DRAFT, StudentStatus.GRADUATED, true));
    const draftGraduated = await s2.getResultSheet('sheet-1', 'school-1', 'admin-1', UserRole.SCHOOL_ADMIN);
    expect(draftGraduated.studentResults.map((r) => r.studentId)).toEqual(['stu-active']);
  });

  it('preserves WITHDRAWN and GRADUATED students on PUBLISHED result sheets', async () => {
    const { service: s1 } = makeService(makeSheet(ResultStatus.PUBLISHED, StudentStatus.WITHDRAWN, true));
    const pubWithdrawn = await s1.getResultSheet('sheet-1', 'school-1', 'admin-1', UserRole.SCHOOL_ADMIN);
    expect(pubWithdrawn.studentResults.map((r) => r.studentId)).toEqual(['stu-active', 'stu-target']);

    const { service: s2 } = makeService(makeSheet(ResultStatus.PUBLISHED, StudentStatus.GRADUATED, true));
    const pubGraduated = await s2.getResultSheet('sheet-1', 'school-1', 'admin-1', UserRole.SCHOOL_ADMIN);
    expect(pubGraduated.studentResults.map((r) => r.studentId)).toEqual(['stu-active', 'stu-target']);
  });

  it('restores student with earlier scores when status changes back to ACTIVE', async () => {
    const { service } = makeService(makeSheet(ResultStatus.DRAFT, StudentStatus.ACTIVE, false));
    const restored = await service.getResultSheet('sheet-1', 'school-1', 'admin-1', UserRole.SCHOOL_ADMIN);
    expect(restored.studentResults.map((r) => r.studentId)).toEqual(['stu-active', 'stu-target']);
    const restoredTarget = restored.studentResults.find((r) => r.studentId === 'stu-target');
    expect(restoredTarget?.subjectScores[0]?.totalScore).toBe(75);
  });
});
