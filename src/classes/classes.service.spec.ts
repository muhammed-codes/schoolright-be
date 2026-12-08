import { ClassesService } from './classes.service';

describe('ClassesService DEF-005 flexible class search', () => {
  it('queries with case-insensitive and whitespace/hyphen-insensitive matching', async () => {
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    };
    const classesRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    };
    const service = new ClassesService(
      classesRepository as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.getClassesBySchool('school-1', { page: 1, limit: 50 }, 'JSS 1');

    expect(classesRepository.createQueryBuilder).toHaveBeenCalledWith('cls');
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('cls.name ILIKE :search'),
      {
        search: '%JSS 1%',
        compactSearch: '%JSS1%',
      },
    );
  });
});
