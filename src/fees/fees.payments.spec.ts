import { BadRequestException } from '@nestjs/common';
import { FeesService } from './fees.service';
import { Student } from '../students/entities/student.entity';
import { StudentInvoice } from './entities/student-invoice.entity';

describe('FeesService DEF-002 offline payment & allocation guards', () => {
  const makeService = (student: Partial<Student> | null, invoices: Partial<StudentInvoice>[]) => {
    const manager = {
      findOne: jest.fn().mockImplementation((entity) => {
        if (entity === Student) return Promise.resolve(student);
        return Promise.resolve(null);
      }),
      find: jest.fn().mockImplementation((entity) => {
        if (entity === StudentInvoice) return Promise.resolve(invoices);
        return Promise.resolve([]);
      }),
      create: jest.fn((_entity, data) => data),
      save: jest.fn((_entity, data) => Promise.resolve({ id: 'saved-id', ...data })),
    };
    const dataSource = {
      transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) => cb(manager)),
    };
    const service = Object.create(FeesService.prototype) as FeesService;
    Object.assign(service, { dataSource });
    return { service, manager };
  };

  it('rejects zero or negative payment amounts', async () => {
    const { service } = makeService({ id: 'stu-1' }, [{ totalAmount: 10000, totalPaid: 0, balance: 10000 }]);
    await expect(
      service.recordOfflinePayment(
        { studentId: 'stu-1', amount: 0, paymentMethod: 'CASH' },
        'admin-1',
        'school-1',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.recordOfflinePayment(
        { studentId: 'stu-1', amount: -500, paymentMethod: 'CASH' },
        'admin-1',
        'school-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects offline payment when student has no generated invoice', async () => {
    const { service, manager } = makeService({ id: 'stu-1', schoolId: 'school-1' }, []);
    await expect(
      service.recordOfflinePayment(
        { studentId: 'stu-1', amount: 5000, paymentMethod: 'CASH' },
        'admin-1',
        'school-1',
      ),
    ).rejects.toThrow(/no generated fee invoice/i);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('rejects offline payment when student has zero outstanding balance', async () => {
    const { service, manager } = makeService(
      { id: 'stu-1', schoolId: 'school-1' },
      [{ totalAmount: 137500, totalPaid: 137500, balance: 0 }],
    );
    await expect(
      service.recordOfflinePayment(
        { studentId: 'stu-1', amount: 5000, paymentMethod: 'CASH' },
        'admin-1',
        'school-1',
      ),
    ).rejects.toThrow(/no outstanding fee balance/i);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('rejects offline payment that exceeds total outstanding balance', async () => {
    const { service, manager } = makeService(
      { id: 'stu-1', schoolId: 'school-1' },
      [{ totalAmount: 137500, totalPaid: 130000, balance: 7500 }],
    );
    await expect(
      service.recordOfflinePayment(
        { studentId: 'stu-1', amount: 10000, paymentMethod: 'CASH' },
        'admin-1',
        'school-1',
      ),
    ).rejects.toThrow(/exceeds the student's outstanding fee balance/i);
    expect(manager.save).not.toHaveBeenCalled();
  });
});
