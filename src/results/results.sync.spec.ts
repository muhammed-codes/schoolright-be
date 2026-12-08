import { ResultsService } from './results.service';
import { ResultStatus, StudentStatus } from '../common/enums';
import { StudentResult } from './entities/student-result.entity';
import { SubjectScore } from './entities/subject-score.entity';
import { Student } from '../students/entities/student.entity';
import { ClassSubject } from '../classes/entities/class-subject.entity';

describe('ResultsService unpublished sheet sync', () => {
  const setup = (status: ResultStatus) => {
    const sheet = {
      id: 'sheet-1',
      schoolId: 'school-1',
      classId: 'class-1',
      status,
      isArchived: false,
      createdByUserId: 'creator-1',
    };
    const students = [
      { id: 'stu-old', status: StudentStatus.ACTIVE, isArchived: false },
      { id: 'stu-new', status: StudentStatus.ACTIVE, isArchived: false },
      { id: 'stu-gone', status: StudentStatus.WITHDRAWN, isArchived: false },
    ];
    const classSubjects = [{ subjectId: 'math' }, { subjectId: 'bio' }];
    const studentResults = [
      {
        id: 'sr-old',
        studentId: 'stu-old',
        subjectScores: [
          {
            id: 'ss-math',
            subjectId: 'math',
            scores: [{ component: 'Exam', score: 50 }],
            totalScore: 50,
          },
          {
            id: 'ss-art-empty',
            subjectId: 'art',
            scores: null,
            totalScore: null,
          },
          { id: 'ss-geo-scored', subjectId: 'geo', scores: [], totalScore: 30 },
        ],
      },
      {
        id: 'sr-moved',
        studentId: 'stu-moved',
        subjectScores: [
          { id: 'ss-moved', subjectId: 'math', scores: null, totalScore: null },
        ],
      },
    ];
    type Row = Record<string, string>;
    const saved: { entity: unknown; rows: Row[] }[] = [];
    const deleted: { entity: unknown; ids: string[] }[] = [];
    const manager = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(sheet),
      find: jest.fn((entity: unknown) => {
        if (entity === Student) return Promise.resolve(students);
        if (entity === ClassSubject) return Promise.resolve(classSubjects);
        if (entity === StudentResult) return Promise.resolve(studentResults);
        return Promise.resolve([]);
      }),
      create: jest.fn((_entity: unknown, row: unknown) => ({
        ...(row as object),
      })),
      save: jest.fn((entity: unknown, rows: Row[]) => {
        const withIds = rows.map((row, i) => ({
          id: `new-${saved.length}-${i}`,
          ...row,
        }));
        saved.push({ entity, rows: withIds });
        return Promise.resolve(withIds);
      }),
      delete: jest.fn((entity: unknown, where: { id: { value: string[] } }) => {
        deleted.push({ entity, ids: where.id.value });
        return Promise.resolve();
      }),
    };
    const dataSource = {
      transaction: jest.fn((fn: (m: typeof manager) => unknown) => fn(manager)),
    };
    const service = new ResultsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      dataSource as never,
    );
    return { service, manager, saved, deleted };
  };

  it('adds new class students and subjects and drops empty stale rows', async () => {
    const { service, saved, deleted } = setup(ResultStatus.DRAFT);
    await service.syncUnpublishedSheetWithClass(
      'sheet-1',
      'school-1',
      'teacher-1',
    );

    const newResults = saved.find((s) => s.entity === StudentResult)!.rows;
    expect(newResults.map((r) => r.studentId)).toEqual(['stu-new']);

    const newScores = saved.find((s) => s.entity === SubjectScore)!.rows;
    expect(
      newScores.map((r) => `${r.studentResultId}:${r.subjectId}`).sort(),
    ).toEqual(['new-0-0:bio', 'new-0-0:math', 'sr-old:bio'].sort());
    expect(newScores.every((r) => r.enteredByUserId === 'teacher-1')).toBe(
      true,
    );

    expect(deleted.find((d) => d.entity === SubjectScore)!.ids.sort()).toEqual(
      ['ss-art-empty', 'ss-moved'].sort(),
    );
    expect(deleted.find((d) => d.entity === StudentResult)!.ids).toEqual([
      'sr-moved',
    ]);
  });

  it('leaves published sheets untouched', async () => {
    const { service, manager } = setup(ResultStatus.PUBLISHED);
    await service.syncUnpublishedSheetWithClass('sheet-1', 'school-1');
    expect(manager.find).not.toHaveBeenCalled();
    expect(manager.save).not.toHaveBeenCalled();
    expect(manager.delete).not.toHaveBeenCalled();
  });
});
