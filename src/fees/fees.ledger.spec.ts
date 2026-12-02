import { FeesService } from './fees.service';
import { InvoiceStatus } from './entities/student-invoice.entity';
import { UserRole } from '../common/enums';

describe('FeesService DEF-010 uninvoiced students excluded from openCount and OPEN filter', () => {
  const makeService = () => {
    const studentRepo = {
      manager: {
        findOne: jest.fn().mockResolvedValue({ id: 'cls-1', name: 'JSS 1 - A', schoolId: 'school-1' }),
      },
      find: jest.fn().mockResolvedValue([
        { id: 'stu-invoiced', firstName: 'Ade', lastName: 'One', admissionNumber: 'STD-1' },
        { id: 'stu-uninvoiced', firstName: 'QA', lastName: 'Two', admissionNumber: 'STD-2' },
      ]),
    };
    const invoiceRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'inv-1',
          studentId: 'stu-invoiced',
          totalAmount: 137500,
          totalPaid: 0,
          balance: 137500,
          status: InvoiceStatus.OPEN,
          items: [],
        },
      ]),
    };
    const feeStructureRepo = { find: jest.fn().mockResolvedValue([]) };
    const overrideRepo = { find: jest.fn().mockResolvedValue([]) };

    const service = Object.create(FeesService.prototype) as FeesService;
    Object.assign(service, {
      studentRepo,
      invoiceRepo,
      feeStructureRepo,
      overrideRepo,
    });
    return { service };
  };

  it('does not count uninvoiced students in openCount', async () => {
    const { service } = makeService();
    const ledger = await service.getClassFeeLedger(
      'cls-1',
      'school-1',
      undefined,
      undefined,
      UserRole.SCHOOL_ADMIN,
    );

    expect(ledger.totalStudents).toBe(2);
    expect(ledger.openCount).toBe(1);
    expect(ledger.paidCount).toBe(0);
    expect(ledger.partiallyPaidCount).toBe(0);
    expect(ledger.totalBilled).toBe(137500);
  });

  it('excludes uninvoiced students when filtering by OPEN status', async () => {
    const { service } = makeService();
    const ledger = await service.getClassFeeLedger(
      'cls-1',
      'school-1',
      undefined,
      undefined,
      UserRole.SCHOOL_ADMIN,
      undefined,
      InvoiceStatus.OPEN,
    );

    expect(ledger.studentLedgers.map((s) => s.studentId)).toEqual(['stu-invoiced']);
  });
});
