import { StudentsService } from './students.service';
import { StudentStatus } from '../common/enums';

describe('StudentsService withdrawn & graduated visibility', () => {
  const makeQb = (items: unknown[] = [], total = 0) => {
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(items),
      getManyAndCount: jest.fn().mockResolvedValue([items, total]),
    };
    return qb;
  };

  it('excludes WITHDRAWN and GRADUATED students from normal paginated student list', async () => {
    const qb = makeQb([], 0);
    const studentsRepository = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
    const service = new StudentsService(
      studentsRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.getPaginatedStudents('school-1', {
      page: 1,
      limit: 50,
      archived: false,
    });

    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('student.status NOT IN (:...excludedStatuses)'),
      { excludedStatuses: [StudentStatus.WITHDRAWN, StudentStatus.GRADUATED] },
    );
  });

  it('excludes WITHDRAWN and GRADUATED students from getStudentsByClass (graduation list)', async () => {
    const qb = makeQb([], 0);
    const studentsRepository = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
    const service = new StudentsService(
      studentsRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.getStudentsByClass('cls-1', 'school-1');

    expect(qb.andWhere).toHaveBeenCalledWith('student.isArchived = false');
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('student.status NOT IN (:...excludedStatuses)'),
      { excludedStatuses: [StudentStatus.WITHDRAWN, StudentStatus.GRADUATED] },
    );
  });

  it('skips already GRADUATED or WITHDRAWN students in promoteStudents', async () => {
    const studentsRepository = {
      find: jest.fn().mockResolvedValue([
        { id: 's-grad', status: StudentStatus.GRADUATED, isArchived: false },
        { id: 's-wd', status: StudentStatus.WITHDRAWN, isArchived: false },
      ]),
      update: jest.fn(),
    };
    const service = new StudentsService(
      studentsRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = await service.promoteStudents(
      {
        fromClassId: 'cls-1',
        toClassId: '',
        studentIds: ['s-grad', 's-wd'],
        archiveGraduated: true,
      },
      'school-1',
    );

    expect(result).toEqual({ promoted: 0, archived: 0 });
    expect(studentsRepository.update).not.toHaveBeenCalled();
  });

  it('archives on WITHDRAWN/GRADUATED and unarchives when status returns to ACTIVE', async () => {
    const studentsRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'stu-1',
        schoolId: 'school-1',
        status: StudentStatus.ACTIVE,
        isArchived: false,
      }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const service = new StudentsService(
      studentsRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(service, 'getStudentById').mockResolvedValue({ id: 'stu-1' } as never);

    await service.updateStudent('stu-1', { status: StudentStatus.WITHDRAWN }, 'school-1');
    expect(studentsRepository.update).toHaveBeenLastCalledWith(
      'stu-1',
      expect.objectContaining({ status: StudentStatus.WITHDRAWN, isArchived: true }),
    );

    await service.updateStudent('stu-1', { status: StudentStatus.ACTIVE }, 'school-1');
    expect(studentsRepository.update).toHaveBeenLastCalledWith(
      'stu-1',
      expect.objectContaining({ status: StudentStatus.ACTIVE, isArchived: false }),
    );
  });
});
