import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  DataSource,
  EntityManager,
  In,
  IsNull,
  FindOptionsWhere,
} from 'typeorm';

import { FeeCategory } from './entities/fee-category.entity';
import { FeeStructure } from './entities/fee-structure.entity';
import {
  StudentFeeOverride,
  FeeOverrideApprovalStatus,
  FeeOverrideType,
} from './entities/student-fee-override.entity';
import { SchoolBankAccount } from './entities/school-bank-account.entity';
import {
  StudentInvoice,
  InvoiceStatus,
} from './entities/student-invoice.entity';
import { StudentInvoiceItem } from './entities/student-invoice-item.entity';
import { PaymentSubmissionBatch } from './entities/payment-submission-batch.entity';
import {
  PaymentSubmissionStudentShare,
  PaymentShareStatus,
} from './entities/payment-submission-student-share.entity';
import { PaymentAllocation } from './entities/payment-allocation.entity';
import {
  FeeApprovalConfig,
  ApprovalMode,
} from './entities/fee-approval-config.entity';
import {
  FeeApprovalStep,
  ApproverType,
} from './entities/fee-approval-step.entity';
import {
  PaymentApprovalDecision,
  ApprovalDecision,
} from './entities/payment-approval-decision.entity';
import { ReceiptTemplate } from './entities/receipt-template.entity';
import { Receipt } from './entities/receipt.entity';
import { ReceiptSerialSequence } from './entities/receipt-serial-sequence.entity';
import { StaffFeeVisibilityConfig } from './entities/staff-fee-visibility-config.entity';
import { Student } from '../students/entities/student.entity';
import { User } from '../users/entities/user.entity';
import { PaginationArgs } from '../common/pagination';
import { NotificationsService } from '../notifications/notifications.service';
import { StudentParent } from '../students/entities/student-parent.entity';
import { UserRole } from '../common/enums';
import { School } from '../schools/entities/school.entity';
import { PdfService } from '../pdf/pdf.service';
import {
  ReceiptTemplateConfig,
  getDefaultReceiptTemplateConfig,
} from './interfaces/receipt-template-config.interface';
import {
  renderReceiptHtml,
  ReceiptRenderData,
  ReceiptItemData,
  getDefaultLogoSvg,
} from './templates/receipt-renderer';

import { ClassEntity } from '../classes/entities/class.entity';
import { AutomationEventType } from '../automation/enums/automation-event.enums';
import { AutomationOutboxService } from '../automation/services/automation-outbox.service';

import {
  CreateFeeCategoryInput,
  UpdateFeeCategoryInput,
  CreateFeeStructureInput,
  BulkCreateFeeStructureInput,
  BulkCreateOverrideInput,
  CreateBankAccountInput,
  UpdateBankAccountInput,
  GenerateInvoicesInput,
  SubmitPaymentBatchInput,
  ApproveShareInput,
  RejectShareInput,
  UpsertApprovalConfigInput,
  UpdateVisibilityConfigInput,
  InvoiceFilterInput,
  RecordOfflinePaymentInput,
  CreateReceiptTemplateInput,
  UpdateReceiptTemplateInput,
} from './dto/fees.input';
import {
  ClassFeeSummary,
  FeeOverview,
  ClassFeeLedger,
  StudentFeeLedger,
  StudentFeeLedgerItem,
} from './dto/fee-overview.type';

@Injectable()
export class FeesService {
  constructor(
    @InjectRepository(FeeCategory)
    private readonly feeCategoryRepo: Repository<FeeCategory>,
    @InjectRepository(FeeStructure)
    private readonly feeStructureRepo: Repository<FeeStructure>,
    @InjectRepository(StudentFeeOverride)
    private readonly overrideRepo: Repository<StudentFeeOverride>,
    @InjectRepository(SchoolBankAccount)
    private readonly bankAccountRepo: Repository<SchoolBankAccount>,
    @InjectRepository(StudentInvoice)
    private readonly invoiceRepo: Repository<StudentInvoice>,
    @InjectRepository(StudentInvoiceItem)
    private readonly invoiceItemRepo: Repository<StudentInvoiceItem>,
    @InjectRepository(PaymentSubmissionBatch)
    private readonly batchRepo: Repository<PaymentSubmissionBatch>,
    @InjectRepository(PaymentSubmissionStudentShare)
    private readonly shareRepo: Repository<PaymentSubmissionStudentShare>,
    @InjectRepository(PaymentAllocation)
    private readonly allocationRepo: Repository<PaymentAllocation>,
    @InjectRepository(FeeApprovalConfig)
    private readonly approvalConfigRepo: Repository<FeeApprovalConfig>,
    @InjectRepository(FeeApprovalStep)
    private readonly approvalStepRepo: Repository<FeeApprovalStep>,
    @InjectRepository(PaymentApprovalDecision)
    private readonly decisionRepo: Repository<PaymentApprovalDecision>,
    @InjectRepository(ReceiptTemplate)
    private readonly receiptTemplateRepo: Repository<ReceiptTemplate>,
    @InjectRepository(Receipt)
    private readonly receiptRepo: Repository<Receipt>,
    @InjectRepository(ReceiptSerialSequence)
    private readonly serialSeqRepo: Repository<ReceiptSerialSequence>,
    @InjectRepository(StaffFeeVisibilityConfig)
    private readonly visibilityRepo: Repository<StaffFeeVisibilityConfig>,
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(StudentParent)
    private readonly studentParentRepo: Repository<StudentParent>,
    @InjectRepository(School)
    private readonly schoolRepo: Repository<School>,
    private readonly dataSource: DataSource,
    private readonly notificationsService: NotificationsService,
    private readonly pdfService: PdfService,
    @Optional() private readonly automationOutbox?: AutomationOutboxService,
  ) {}

  private emitAutomationEvent = async (
    manager: EntityManager,
    type: AutomationEventType,
    schoolId: string,
    aggregateType: string,
    aggregateId: string,
    payload: Record<string, unknown> = {},
    actorId: string | null = null,
  ): Promise<void> => {
    if (!this.automationOutbox) return;
    await this.automationOutbox.enqueue(manager, {
      type,
      schoolId,
      aggregateType,
      aggregateId,
      actorId,
      payload,
    });
  };

  // ─── BE-FM-2: Fee Category & Structure ───────────────────────────────────

  createFeeCategory(
    input: CreateFeeCategoryInput,
    schoolId: string,
    userId: string,
  ) {
    const cat = this.feeCategoryRepo.create({
      schoolId,
      name: input.name,
      recurrence: input.recurrence,
      createdBy: userId,
    });
    return this.feeCategoryRepo.save(cat);
  }

  getFeeCategories(schoolId: string) {
    return this.feeCategoryRepo.find({
      where: { schoolId, isActive: true },
      order: { name: 'ASC' },
    });
  }

  getAllFeeCategories(schoolId: string) {
    return this.feeCategoryRepo.find({
      where: { schoolId },
      order: { name: 'ASC' },
    });
  }

  updateFeeCategory(
    id: string,
    input: UpdateFeeCategoryInput,
    schoolId: string,
  ) {
    return this.feeCategoryRepo
      .findOne({ where: { id, schoolId } })
      .then((cat) => {
        if (!cat) throw new NotFoundException('Fee category not found');
        Object.assign(cat, {
          ...(input.name !== undefined && { name: input.name }),
          ...(input.recurrence !== undefined && {
            recurrence: input.recurrence,
          }),
          ...(input.isActive !== undefined && { isActive: input.isActive }),
        });
        return this.feeCategoryRepo.save(cat);
      });
  }

  createFeeStructure(
    input: CreateFeeStructureInput,
    schoolId: string,
    userId: string,
  ) {
    const struct = this.feeStructureRepo.create({
      schoolId,
      feeCategoryId: input.feeCategoryId,
      classId: input.classId ?? null,
      sessionId: input.sessionId,
      termId: input.termId ?? null,
      amount: input.amount,
      createdBy: userId,
    });
    return this.feeStructureRepo.save(struct).catch(() => {
      throw new BadRequestException(
        'A fee structure for this class, category, and term already exists',
      );
    });
  }

  bulkCreateFeeStructures(
    input: BulkCreateFeeStructureInput,
    schoolId: string,
    userId: string,
  ) {
    const structs = input.classIds.map((classId) =>
      this.feeStructureRepo.create({
        schoolId,
        feeCategoryId: input.feeCategoryId,
        classId,
        sessionId: input.sessionId,
        termId: input.termId ?? null,
        amount: input.amount,
        createdBy: userId,
      }),
    );
    return this.feeStructureRepo.save(structs);
  }

  getFeeStructures(
    schoolId: string,
    sessionId: string,
    termId?: string,
    classId?: string,
  ) {
    const qb = this.feeStructureRepo
      .createQueryBuilder('fs')
      .leftJoinAndSelect('fs.feeCategory', 'fc')
      .leftJoinAndSelect('fs.classEntity', 'cls')
      .where('fs.schoolId = :schoolId', { schoolId })
      .andWhere('fs.sessionId = :sessionId', { sessionId })
      .andWhere('fs.isActive = true');

    if (classId) {
      qb.andWhere('(fs.classId = :classId OR fs.classId IS NULL)', { classId });
    }

    if (termId) {
      qb.andWhere('(fs.termId = :termId OR fs.termId IS NULL)', { termId });
    }

    qb.orderBy('fs.createdAt', 'ASC');
    return qb.getMany();
  }

  updateFeeStructure(id: string, amount: number, schoolId: string) {
    return this.feeStructureRepo
      .findOne({ where: { id, schoolId } })
      .then((s) => {
        if (!s) throw new NotFoundException('Fee structure not found');
        s.amount = amount;
        return this.feeStructureRepo.save(s);
      });
  }

  deactivateFeeStructure(id: string, schoolId: string) {
    return this.feeStructureRepo
      .update({ id, schoolId }, { isActive: false })
      .then(() => true);
  }

  private async syncStudentInvoiceForStructure(
    manager: EntityManager,
    schoolId: string,
    studentId: string,
    struct: FeeStructure,
    newAmount: number,
    override?: StudentFeeOverride | null,
  ) {
    const whereCondition: FindOptionsWhere<StudentInvoice> = {
      schoolId,
      studentId,
      sessionId: struct.sessionId,
    };
    if (struct.termId) {
      whereCondition.termId = struct.termId;
    }

    const invoices = await manager.find(StudentInvoice, {
      where: whereCondition,
      relations: ['items'],
    });

    for (const invoice of invoices) {
      if (!invoice.items || invoice.items.length === 0) continue;
      const item = invoice.items.find(
        (i) => i.feeCategoryId === struct.feeCategoryId,
      );
      if (item) {
        item.originalAmount = struct.amount;
        item.amount = newAmount;
        item.overrideId = override?.id ?? null;
        item.overrideType = override?.type ?? null;
        item.overrideApprovalStatus = override?.approvalStatus ?? null;
        item.overrideAmount = override
          ? Math.max(0, struct.amount - override.overrideAmount)
          : 0;
        item.balance = Math.max(0, item.amount - item.amountPaid);
        await manager.save(StudentInvoiceItem, item);

        // Recalculate invoice totals
        const totalAmount = invoice.items.reduce((sum, i) => sum + i.amount, 0);
        const totalPaid = invoice.items.reduce(
          (sum, i) => sum + i.amountPaid,
          0,
        );
        invoice.totalAmount = totalAmount;
        invoice.totalPaid = totalPaid;
        invoice.balance = Math.max(0, totalAmount - totalPaid);
        invoice.status =
          invoice.balance === 0
            ? InvoiceStatus.PAID
            : totalPaid > 0
              ? InvoiceStatus.PARTIALLY_PAID
              : InvoiceStatus.OPEN;

        await manager.save(StudentInvoice, invoice);
      }
    }
  }

  // ─── BE-FM-3 + FM-4: Overrides / Discounts / Scholarships ────────────────

  async bulkCreateOverrides(
    input: BulkCreateOverrideInput,
    schoolId: string,
    userId: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const struct = await manager.findOne(FeeStructure, {
        where: { id: input.feeStructureId, schoolId },
      });
      if (!struct) throw new NotFoundException('Fee structure not found');

      const savedOverrides = await Promise.all(
        input.studentIds.map(async (studentId) => {
          let override = await manager.findOne(StudentFeeOverride, {
            where: {
              studentId,
              feeStructureId: input.feeStructureId,
              schoolId,
            },
          });
          if (override) {
            override.overrideAmount = input.overrideAmount;
            override.reason = input.reason ?? null;
            override.type = input.type ?? FeeOverrideType.ADJUSTMENT;
            override.createdBy = userId;
            override.approvalStatus = FeeOverrideApprovalStatus.APPROVED;
            override.approvedAt = new Date();
            override.approvedBy = userId;
          } else {
            override = manager.create(StudentFeeOverride, {
              schoolId,
              studentId,
              feeStructureId: input.feeStructureId,
              overrideAmount: input.overrideAmount,
              reason: input.reason ?? null,
              type: input.type ?? FeeOverrideType.ADJUSTMENT,
              createdBy: userId,
              approvalStatus: FeeOverrideApprovalStatus.APPROVED,
              approvedAt: new Date(),
              approvedBy: userId,
            });
          }
          const saved = await manager.save(StudentFeeOverride, override);

          // Update existing invoices for this student in this session/term
          await this.syncStudentInvoiceForStructure(
            manager,
            schoolId,
            studentId,
            struct,
            input.overrideAmount,
            saved,
          );

          return saved;
        }),
      );

      const overrideType = input.type ?? FeeOverrideType.ADJUSTMENT;
      await this.emitAutomationEvent(
        manager,
        overrideType === FeeOverrideType.WAIVER
          ? AutomationEventType.FEE_WAIVER_CHANGED
          : AutomationEventType.FEE_DISCOUNT_CHANGED,
        schoolId,
        'StudentFeeOverride',
        input.feeStructureId,
        {
          feeStructureId: input.feeStructureId,
          studentIds: savedOverrides.map((override) => override.studentId),
          overrideType,
        },
        userId,
      );

      return savedOverrides;
    });
  }

  getOverrides(
    schoolId: string,
    feeStructureId?: string,
    studentId?: string,
    sessionId?: string,
    termId?: string,
    classId?: string,
    userId?: string,
  ) {
    const hasAnyFilter =
      feeStructureId || studentId || sessionId || termId || classId;
    if (!hasAnyFilter) {
      return Promise.resolve([] as StudentFeeOverride[]);
    }
    const qb = this.overrideRepo.createQueryBuilder('o');
    qb.innerJoinAndSelect('o.feeStructure', 'fs');
    qb.innerJoinAndSelect('fs.feeCategory', 'fc');
    qb.innerJoinAndSelect('o.student', 'st');
    qb.leftJoinAndSelect('fs.classEntity', 'cls');
    qb.where('o.schoolId = :schoolId', { schoolId });
    if (userId) qb.andWhere('o.studentId = :userId', { userId });
    if (feeStructureId)
      qb.andWhere('o.feeStructureId = :feeStructureId', { feeStructureId });
    if (studentId) qb.andWhere('o.studentId = :studentId', { studentId });
    if (sessionId) qb.andWhere('fs.sessionId = :sessionId', { sessionId });
    if (termId) qb.andWhere('fs.termId = :termId', { termId });
    if (classId) qb.andWhere('fs.classId = :classId', { classId });
    qb.orderBy('o.createdAt', 'DESC');
    return qb.getMany();
  }

  async removeOverride(id: string, schoolId: string) {
    return this.dataSource.transaction(async (manager) => {
      const override = await manager.findOne(StudentFeeOverride, {
        where: { id, schoolId },
        relations: ['feeStructure'],
      });
      if (!override) throw new NotFoundException('Override not found');

      const struct = override.feeStructure;
      const studentId = override.studentId;

      await manager.remove(StudentFeeOverride, override);

      if (struct) {
        // Revert invoice back to base structure amount
        await this.syncStudentInvoiceForStructure(
          manager,
          schoolId,
          studentId,
          struct,
          struct.amount,
        );
      }

      await this.emitAutomationEvent(
        manager,
        AutomationEventType.FEE_DISCOUNT_CHANGED,
        schoolId,
        'StudentFeeOverride',
        id,
        { studentIds: [studentId], feeStructureId: override.feeStructureId },
      );

      return true;
    });
  }

  // ─── BE-FM-5: Bank Accounts ───────────────────────────────────────────────

  createBankAccount(
    input: CreateBankAccountInput,
    schoolId: string,
    userId: string,
  ) {
    const account = this.bankAccountRepo.create({
      schoolId,
      bankName: input.bankName,
      accountNumber: input.accountNumber,
      accountName: input.accountName,
      feeCategoryId: input.feeCategoryId ?? null,
      createdBy: userId,
    });
    return this.bankAccountRepo.save(account);
  }

  getBankAccounts(schoolId: string) {
    return this.bankAccountRepo.find({
      where: { schoolId },
      relations: ['feeCategory'],
      order: { createdAt: 'ASC' },
    });
  }

  updateBankAccount(
    id: string,
    input: UpdateBankAccountInput,
    schoolId: string,
  ) {
    return this.bankAccountRepo
      .findOne({ where: { id, schoolId } })
      .then((acc) => {
        if (!acc) throw new NotFoundException('Bank account not found');
        Object.assign(acc, {
          ...(input.bankName !== undefined && { bankName: input.bankName }),
          ...(input.accountNumber !== undefined && {
            accountNumber: input.accountNumber,
          }),
          ...(input.accountName !== undefined && {
            accountName: input.accountName,
          }),
          ...(input.feeCategoryId !== undefined && {
            feeCategoryId: input.feeCategoryId ?? null,
          }),
          ...(input.isActive !== undefined && { isActive: input.isActive }),
        });
        return this.bankAccountRepo.save(acc);
      });
  }

  /** Resolve the bank account(s) a parent should see for a given fee category */
  resolveBankAccountsForCategory(schoolId: string, feeCategoryId?: string) {
    return feeCategoryId
      ? this.bankAccountRepo
          .find({ where: { schoolId, feeCategoryId, isActive: true } })
          .then((accounts) =>
            accounts.length > 0
              ? accounts
              : this.bankAccountRepo.find({
                  where: { schoolId, feeCategoryId: IsNull(), isActive: true },
                }),
          )
      : this.bankAccountRepo.find({
          where: { schoolId, feeCategoryId: IsNull(), isActive: true },
        });
  }

  // ─── BE-FM-6: Invoice Generation ─────────────────────────────────────────

  generateInvoices(input: GenerateInvoicesInput, schoolId: string) {
    const { sessionId, termId, forceRegenerate } = input;

    return this.dataSource.transaction(async (manager) => {
      // Lock key to prevent concurrent generation races
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `invoice-gen:${schoolId}:${sessionId}:${termId ?? 'null'}`,
      ]);

      // Fetch all active fee structures for this session/term
      const structures = await manager.find(FeeStructure, {
        where: {
          schoolId,
          sessionId,
          ...(termId ? { termId } : { termId: IsNull() }),
          isActive: true,
        },
        relations: ['feeCategory'],
      });

      if (structures.length === 0) {
        throw new BadRequestException(
          'No active fee structures found for this session/term',
        );
      }

      // Fetch all non-archived students in the school
      const students = await manager.find(Student, {
        where: { schoolId, isArchived: false },
      });

      let generated = 0;
      let skipped = 0;
      const generatedStudentIds: string[] = [];

      for (const student of students) {
        // Match structures applicable to this student: school-wide (classId null) or student's current class
        const applicableStructures = structures.filter(
          (s) => s.classId === null || s.classId === student.currentClassId,
        );

        if (applicableStructures.length === 0) {
          continue;
        }

        // Check if invoice already exists
        const existing = await manager.findOne(StudentInvoice, {
          where: {
            studentId: student.id,
            sessionId,
            ...(termId ? { termId } : { termId: IsNull() }),
          },
        });

        if (existing && !forceRegenerate) {
          skipped++;
          continue;
        }

        if (existing && forceRegenerate) {
          // Void existing items and invoice
          await manager.delete(StudentInvoiceItem, {
            studentInvoiceId: existing.id,
          });
          await manager.remove(StudentInvoice, existing);
        }

        // Fetch overrides for this student
        const structureIds = applicableStructures.map((s) => s.id);
        const overrides = await manager.find(StudentFeeOverride, {
          where: { studentId: student.id, feeStructureId: In(structureIds) },
        });
        const overrideMap = new Map(
          overrides.map((o) => [o.feeStructureId, o]),
        );

        // Create invoice items
        const items: StudentInvoiceItem[] = applicableStructures.map(
          (struct) => {
            const override = overrideMap.get(struct.id);
            const amount = override ? override.overrideAmount : struct.amount;
            return manager.create(StudentInvoiceItem, {
              feeCategoryId: struct.feeCategoryId,
              description: struct.feeCategory?.name || 'Fee',
              amount,
              originalAmount: struct.amount,
              overrideId: override?.id ?? null,
              overrideType: override?.type ?? null,
              overrideApprovalStatus: override?.approvalStatus ?? null,
              overrideAmount: override
                ? Math.max(0, struct.amount - override.overrideAmount)
                : 0,
              amountPaid: 0,
              balance: amount,
            });
          },
        );

        const totalAmount = items.reduce((sum, item) => sum + item.amount, 0);

        const invoice = manager.create(StudentInvoice, {
          schoolId,
          studentId: student.id,
          sessionId,
          termId: termId ?? null,
          totalAmount,
          totalPaid: 0,
          balance: totalAmount,
          status: totalAmount === 0 ? InvoiceStatus.PAID : InvoiceStatus.OPEN,
          generatedAt: new Date(),
        });

        const savedInvoice = await manager.save(StudentInvoice, invoice);
        for (const item of items) {
          item.studentInvoiceId = savedInvoice.id;
        }
        await manager.save(StudentInvoiceItem, items);

        generatedStudentIds.push(student.id);
        generated++;
      }

      if (generatedStudentIds.length > 0) {
        await this.emitAutomationEvent(
          manager,
          AutomationEventType.INVOICE_CHANGED,
          schoolId,
          'StudentInvoice',
          sessionId,
          {
            studentIds: generatedStudentIds,
            sessionId,
            termId: termId ?? null,
            generated,
          },
        );
      }

      return { generated, skipped };
    });
  }

  getInvoice(
    studentId: string,
    sessionId: string,
    termId?: string,
    schoolId?: string,
  ) {
    return this.invoiceRepo
      .findOne({
        where: {
          studentId,
          sessionId,
          ...(termId ? { termId } : { termId: IsNull() }),
          ...(schoolId ? { schoolId } : {}),
        },
        relations: ['items'],
      })
      .then((inv) => {
        if (!inv) throw new NotFoundException('Invoice not found');
        return inv;
      });
  }

  getStudentInvoices(studentId: string, schoolId: string) {
    return this.invoiceRepo.find({
      where: { studentId, schoolId },
      relations: ['items'],
      order: { generatedAt: 'DESC' },
    });
  }

  async getStudentInvoicesForUser(
    studentId: string,
    userId: string,
    role: UserRole,
    schoolId: string,
  ) {
    if (role === UserRole.PARENT) {
      const link = await this.studentParentRepo.findOne({
        where: { studentId, parentId: userId },
      });
      if (!link) {
        throw new ForbiddenException('You do not have access to this invoice');
      }
    }
    const student = await this.studentRepo.findOne({
      where: { id: studentId, schoolId },
    });
    if (!student) {
      throw new NotFoundException('Student not found');
    }
    return this.getStudentInvoices(studentId, schoolId);
  }

  /** Returns all invoices for students in a class — for staff visibility */
  getClassInvoices(
    classId: string,
    schoolId: string,
    sessionId?: string,
    termId?: string,
  ) {
    return this.studentRepo
      .find({ where: { schoolId, currentClassId: classId, isArchived: false } })
      .then((students) => {
        if (students.length === 0) return [];
        const studentIds = students.map((s) => s.id);
        return this.invoiceRepo.find({
          where: [
            ...studentIds.map((studentId) => ({
              studentId,
              schoolId,
              ...(sessionId ? { sessionId } : {}),
              ...(termId ? { termId } : {}),
            })),
          ],
          relations: ['items'],
          order: { generatedAt: 'DESC' },
        });
      });
  }

  async getFeeClassLookup(schoolId: string, userId: string, role: UserRole) {
    const qb = this.studentRepo.manager
      .getRepository(ClassEntity)
      .createQueryBuilder('c')
      .select(['c.id', 'c.name'])
      .where('c.schoolId = :schoolId', { schoolId });
    if (role === UserRole.PARENT)
      throw new ForbiddenException('Use linked-child endpoints');
    if (role === UserRole.CLASS_TEACHER)
      qb.andWhere(
        '(c.classTeacherId = :userId OR :userId = ANY(c."classTeacherIds"))',
        { userId },
      );
    if (role === UserRole.SUBJECT_TEACHER)
      qb.andWhere(
        'EXISTS (SELECT 1 FROM class_subjects a WHERE a."schoolId" = c."schoolId" AND a."classId" = c.id AND (a."subjectTeacherId" = :userId OR :userId = ANY(a."teacherIds")))',
        { userId },
      );
    return qb.orderBy('c.name', 'ASC').getMany();
  }

  async getFeeStudentLookup(
    schoolId: string,
    userId: string,
    role: UserRole,
    classId?: string,
  ) {
    const classes = await this.getFeeClassLookup(schoolId, userId, role);
    const ids = classes
      .filter((c) => !classId || c.id === classId)
      .map((c) => c.id);
    if (!ids.length) return [];
    const students = await this.studentRepo.find({
      where: { schoolId, currentClassId: In(ids), isArchived: false },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        admissionNumber: true,
        currentClassId: true,
      },
      order: { lastName: 'ASC', firstName: 'ASC' },
    });
    return students.map((student) => ({
      id: student.id,
      firstName: student.firstName,
      lastName: student.lastName,
      fullName: `${student.firstName} ${student.lastName}`,
      admissionNumber: student.admissionNumber,
      currentClassId: student.currentClassId,
      currentClass: classes.find((c) => c.id === student.currentClassId),
    }));
  }

  async getInvoiceById(
    id: string,
    schoolId: string,
    userId: string,
    role: UserRole,
  ) {
    const invoice = await this.invoiceRepo.findOne({
      where: { id, schoolId },
      relations: [
        'items',
        'student',
        'student.currentClass',
        'session',
        'term',
      ],
    });
    if (!invoice) throw new NotFoundException('Invoice not found');

    if (role === UserRole.PARENT) {
      const link = await this.studentParentRepo.findOne({
        where: { studentId: invoice.studentId, parentId: userId },
      });
      if (!link) {
        throw new ForbiddenException('You do not have access to this invoice');
      }
    } else {
      const isFinanceOwner =
        role === UserRole.SCHOOL_ADMIN ||
        role === UserRole.BURSAR ||
        role === UserRole.SUPER_ADMIN ||
        role === UserRole.PRINCIPAL ||
        role === UserRole.VICE_PRINCIPAL ||
        role === UserRole.HEAD_TEACHER;
      if (!isFinanceOwner) {
        const cfg = await this.visibilityRepo.findOne({
          where: { schoolId, role },
        });
        if (!cfg || !cfg.canViewPaymentRecords) {
          throw new ForbiddenException(
            'Your role does not have permission to view payment records',
          );
        }
      }
    }

    return invoice;
  }

  getFeeStructureById(id: string, schoolId: string) {
    return this.feeStructureRepo.findOne({
      where: { id, schoolId },
      relations: ['feeCategory', 'classEntity'],
    });
  }

  async getPaymentSubmissionById(
    id: string,
    schoolId: string,
    userId: string,
    role: UserRole,
  ) {
    const batch = await this.batchRepo.findOne({
      where: { id, schoolId },
      relations: [
        'bankAccount',
        'shares',
        'shares.allocations',
        'shares.student',
      ],
    });
    if (!batch) throw new NotFoundException('Payment submission not found');
    if (role === UserRole.PARENT && batch.parentId !== userId) {
      throw new ForbiddenException(
        'You do not have access to this payment submission',
      );
    }
    return batch;
  }

  async getPaginatedInvoices(
    schoolId: string,
    filter?: InvoiceFilterInput,
    pagination?: PaginationArgs,
    userId?: string,
    role?: UserRole,
  ) {
    const page = pagination?.page || 1;
    const limit = pagination?.limit || 50;

    // Restrict teachers to only see invoices for their assigned classes
    let allowedClassIds: string[] | null = null;
    if (
      userId &&
      role &&
      (role === UserRole.CLASS_TEACHER || role === UserRole.SUBJECT_TEACHER)
    ) {
      const teacherClasses = await this.getFeeClassLookup(
        schoolId,
        userId,
        role,
      );
      allowedClassIds = teacherClasses.map((c) => c.id);
      if (allowedClassIds.length === 0) {
        return { items: [], total: 0, page, totalPages: 0 };
      }
    }

    const qb = this.invoiceRepo
      .createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.student', 'student')
      .leftJoinAndSelect('student.currentClass', 'classEntity')
      .leftJoinAndSelect('invoice.session', 'session')
      .leftJoinAndSelect('invoice.term', 'term')
      .leftJoinAndSelect('invoice.items', 'items')
      .where('invoice.schoolId = :schoolId', { schoolId });

    if (allowedClassIds !== null) {
      qb.andWhere('student.currentClassId IN (:...allowedClassIds)', {
        allowedClassIds,
      });
    }

    if (filter?.sessionId) {
      qb.andWhere('invoice.sessionId = :sessionId', {
        sessionId: filter.sessionId,
      });
    }
    if (filter?.termId) {
      qb.andWhere('invoice.termId = :termId', { termId: filter.termId });
    }
    if (filter?.studentId) {
      qb.andWhere('invoice.studentId = :studentId', {
        studentId: filter.studentId,
      });
    }
    if (filter?.classId) {
      qb.andWhere('student.currentClassId = :classId', {
        classId: filter.classId,
      });
    }
    if (filter?.search?.trim()) {
      qb.andWhere(
        '(student.firstName ILIKE :search OR student.lastName ILIKE :search OR student.admissionNumber ILIKE :search)',
        { search: `%${filter.search.trim()}%` },
      );
    }

    const [items, total] = await qb
      .orderBy('invoice.generatedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      items,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getFeeOverview(
    schoolId: string,
    sessionId?: string,
    termId?: string,
    classId?: string,
    userId?: string,
    role?: UserRole,
  ): Promise<FeeOverview> {
    if (role && role !== UserRole.PARENT) {
      const isFinanceOwner =
        role === UserRole.SCHOOL_ADMIN ||
        role === UserRole.BURSAR ||
        role === UserRole.SUPER_ADMIN ||
        role === UserRole.PRINCIPAL ||
        role === UserRole.VICE_PRINCIPAL ||
        role === UserRole.HEAD_TEACHER;
      if (!isFinanceOwner) {
        const cfg = await this.visibilityRepo.findOne({
          where: { schoolId, role },
        });
        if (!cfg || !cfg.canViewPaymentRecords) {
          throw new ForbiddenException(
            'Your role does not have permission to view payment records',
          );
        }
      }
    }

    let classEntities = classId
      ? await this.studentRepo.manager.find(ClassEntity, {
          where: { id: classId, schoolId },
          order: { name: 'ASC' },
        })
      : await this.studentRepo.manager.find(ClassEntity, {
          where: { schoolId },
          order: { name: 'ASC' },
        });

    if (
      userId &&
      role &&
      (role === UserRole.CLASS_TEACHER || role === UserRole.SUBJECT_TEACHER)
    ) {
      const teacherClasses = await this.getFeeClassLookup(
        schoolId,
        userId,
        role,
      );
      const allowedIds = new Set(teacherClasses.map((c) => c.id));
      classEntities = classEntities.filter((c) => allowedIds.has(c.id));
    }

    const classSummaries: ClassFeeSummary[] = [];
    let totalBilled = 0;
    let totalCollected = 0;
    let totalOutstanding = 0;
    let totalDiscounts = 0;
    let paidInvoicesCount = 0;
    let partiallyPaidInvoicesCount = 0;
    let openInvoicesCount = 0;

    // Load fee structures to compute discount differences against base prices
    const allStructures = await this.feeStructureRepo.find({
      where: {
        schoolId,
        ...(sessionId ? { sessionId } : {}),
        isActive: true,
      },
    });
    const structureMap = new Map<string, number>();
    for (const st of allStructures) {
      if (st.classId) {
        structureMap.set(`${st.feeCategoryId}_${st.classId}`, st.amount);
      } else {
        structureMap.set(`${st.feeCategoryId}_null`, st.amount);
      }
    }

    for (const cls of classEntities) {
      const qb = this.invoiceRepo
        .createQueryBuilder('inv')
        .leftJoinAndSelect('inv.items', 'items')
        .innerJoin('students', 'st', 'st.id = inv.studentId')
        .where('inv.schoolId = :schoolId', { schoolId })
        .andWhere('st.currentClassId = :classId', { classId: cls.id })
        .andWhere('st.isArchived = false');

      if (sessionId) {
        qb.andWhere('inv.sessionId = :sessionId', { sessionId });
      }
      if (termId) {
        qb.andWhere('inv.termId = :termId', { termId });
      }

      const invoices = await qb.getMany();
      const studentCount = await this.studentRepo.count({
        where: { schoolId, currentClassId: cls.id, isArchived: false },
      });

      const clsBilled = invoices.reduce((s, i) => s + (i.totalAmount || 0), 0);
      const clsPaid = invoices.reduce((s, i) => s + (i.totalPaid || 0), 0);
      const clsOutstanding = invoices.reduce((s, i) => s + (i.balance || 0), 0);
      const clsPaidCount = invoices.filter(
        (i) => i.status === InvoiceStatus.PAID,
      ).length;
      const clsPartialCount = invoices.filter(
        (i) => i.status === InvoiceStatus.PARTIALLY_PAID,
      ).length;
      const clsOpenCount = invoices.filter(
        (i) => i.status === InvoiceStatus.OPEN,
      ).length;

      let clsDiscounts = 0;
      for (const inv of invoices) {
        for (const item of inv.items || []) {
          const basePrice =
            structureMap.get(`${item.feeCategoryId}_${cls.id}`) ??
            structureMap.get(`${item.feeCategoryId}_null`) ??
            item.amount;
          if (basePrice > item.amount) {
            clsDiscounts += basePrice - item.amount;
          }
        }
      }

      totalBilled += clsBilled;
      totalCollected += clsPaid;
      totalOutstanding += clsOutstanding;
      totalDiscounts += clsDiscounts;
      paidInvoicesCount += clsPaidCount;
      partiallyPaidInvoicesCount += clsPartialCount;
      openInvoicesCount += clsOpenCount;

      classSummaries.push({
        classId: cls.id,
        className: cls.name,
        totalStudents: studentCount,
        totalBilled: clsBilled,
        totalPaid: clsPaid,
        totalOutstanding: clsOutstanding,
        totalDiscounts: clsDiscounts,
        paidCount: clsPaidCount,
        partiallyPaidCount: clsPartialCount,
        openCount: clsOpenCount,
      });
    }

    return {
      totalBilled,
      totalCollected,
      totalOutstanding,
      totalDiscounts,
      paidInvoicesCount,
      partiallyPaidInvoicesCount,
      openInvoicesCount,
      classSummaries,
    };
  }

  async getClassFeeLedger(
    classId: string,
    schoolId: string,
    sessionId?: string,
    termId?: string,
    role?: UserRole,
    search?: string,
    statusFilter?: InvoiceStatus,
    sortBy?: string,
    userId?: string,
  ): Promise<ClassFeeLedger> {
    if (role && role !== UserRole.PARENT) {
      const isFinanceOwner =
        role === UserRole.SCHOOL_ADMIN ||
        role === UserRole.BURSAR ||
        role === UserRole.SUPER_ADMIN ||
        role === UserRole.PRINCIPAL ||
        role === UserRole.VICE_PRINCIPAL ||
        role === UserRole.HEAD_TEACHER;
      if (!isFinanceOwner) {
        const cfg = await this.visibilityRepo.findOne({
          where: { schoolId, role },
        });
        if (!cfg || !cfg.canViewPaymentRecords) {
          throw new ForbiddenException(
            'Your role does not have permission to view payment records',
          );
        }
        // Verify teacher is actually assigned to this class
        if (
          userId &&
          (role === UserRole.CLASS_TEACHER || role === UserRole.SUBJECT_TEACHER)
        ) {
          const teacherClasses = await this.getFeeClassLookup(
            schoolId,
            userId,
            role,
          );
          const hasAccess = teacherClasses.some((c) => c.id === classId);
          if (!hasAccess) {
            throw new ForbiddenException('You are not assigned to this class');
          }
        }
      }
    }

    const classEntity = await this.studentRepo.manager.findOne(ClassEntity, {
      where: { id: classId, schoolId },
    });
    if (!classEntity) {
      throw new NotFoundException('Class not found');
    }

    const students = await this.studentRepo.find({
      where: { schoolId, currentClassId: classId, isArchived: false },
      order: { firstName: 'ASC', lastName: 'ASC' },
    });

    if (students.length === 0) {
      return {
        classId: classEntity.id,
        className: classEntity.name,
        sessionId,
        termId,
        totalStudents: 0,
        totalBilled: 0,
        totalPaid: 0,
        totalBalance: 0,
        totalDiscounts: 0,
        discountedStudentsCount: 0,
        paidCount: 0,
        partialCount: 0,
        partiallyPaidCount: 0,
        openCount: 0,
        collectionRate: 0,
        studentLedgers: [],
      };
    }

    const invoices = await this.invoiceRepo.find({
      where: students.map((s) => ({
        studentId: s.id,
        schoolId,
        ...(sessionId ? { sessionId } : {}),
        ...(termId ? { termId } : {}),
      })),
      relations: ['items', 'student'],
      order: { generatedAt: 'DESC' },
    });

    // Query fee structures for this class & session
    const classStructures = await this.feeStructureRepo.find({
      where: {
        schoolId,
        ...(sessionId ? { sessionId } : {}),
        isActive: true,
      },
      relations: ['feeCategory'],
    });

    const structureByCat = new Map<string, FeeStructure>();
    for (const st of classStructures) {
      if (st.classId === classId) {
        structureByCat.set(st.feeCategoryId, st);
      } else if (!st.classId && !structureByCat.has(st.feeCategoryId)) {
        structureByCat.set(st.feeCategoryId, st);
      }
    }

    // Query active student overrides
    const studentIds = students.map((s) => s.id);
    const overrides = await this.overrideRepo.find({
      where: {
        schoolId,
        studentId: In(studentIds),
      },
      relations: ['feeStructure', 'feeStructure.feeCategory'],
    });

    const overridesByStudent = new Map<string, StudentFeeOverride[]>();
    for (const ov of overrides) {
      if (!overridesByStudent.has(ov.studentId)) {
        overridesByStudent.set(ov.studentId, []);
      }
      overridesByStudent.get(ov.studentId)!.push(ov);
    }

    const invoicesByStudent = new Map<string, StudentInvoice[]>();
    for (const inv of invoices) {
      if (!invoicesByStudent.has(inv.studentId)) {
        invoicesByStudent.set(inv.studentId, []);
      }
      invoicesByStudent.get(inv.studentId)!.push(inv);
    }

    const allStudentLedgers: StudentFeeLedger[] = [];
    let totalBilled = 0;
    let totalPaid = 0;
    let totalBalance = 0;
    let totalDiscounts = 0;
    let discountedStudentsCount = 0;
    let paidCount = 0;
    let partiallyPaidCount = 0;
    let openCount = 0;

    for (const student of students) {
      const studentInvoices = invoicesByStudent.get(student.id) || [];
      const studentOverrides = overridesByStudent.get(student.id) || [];
      const overrideMap = new Map<string, StudentFeeOverride>();
      for (const ov of studentOverrides) {
        if (ov.feeStructure) {
          overrideMap.set(ov.feeStructure.feeCategoryId, ov);
        }
      }

      const sBilled = studentInvoices.reduce(
        (sum, inv) => sum + (inv.totalAmount || 0),
        0,
      );
      const sPaid = studentInvoices.reduce(
        (sum, inv) => sum + (inv.totalPaid || 0),
        0,
      );
      const sBalance = studentInvoices.reduce(
        (sum, inv) => sum + (inv.balance || 0),
        0,
      );

      let status: InvoiceStatus = InvoiceStatus.OPEN;
      if (studentInvoices.length > 0 && sBalance <= 0) {
        status = InvoiceStatus.PAID;
      } else if (sPaid > 0 && sBalance > 0) {
        status = InvoiceStatus.PARTIALLY_PAID;
      } else {
        status = InvoiceStatus.OPEN;
      }

      if (studentInvoices.length > 0) {
        if (status === InvoiceStatus.PAID) paidCount++;
        else if (status === InvoiceStatus.PARTIALLY_PAID) partiallyPaidCount++;
        else openCount++;
      }

      totalBilled += sBilled;
      totalPaid += sPaid;
      totalBalance += sBalance;

      let studentOriginalBilled = 0;
      let studentDiscountAmount = 0;
      let studentHasDiscount = false;
      let studentDiscountType: string | undefined = undefined;
      let studentDiscountReason: string | undefined = undefined;

      const items: StudentFeeLedgerItem[] = studentInvoices.flatMap((inv) =>
        (inv.items || []).map((item) => {
          const struct = structureByCat.get(item.feeCategoryId);
          const override = overrideMap.get(item.feeCategoryId);

          let originalAmount = item.amount;
          let discountAmount = 0;
          let hasDiscount = false;
          let discountType: string | undefined = undefined;
          let discountReason: string | undefined = undefined;

          if (override && struct) {
            originalAmount = struct.amount;
            discountAmount = Math.max(0, struct.amount - item.amount);
            hasDiscount = discountAmount > 0;
            discountType = override.type;
            discountReason = override.reason || undefined;
          } else if (struct && struct.amount > item.amount) {
            originalAmount = struct.amount;
            discountAmount = struct.amount - item.amount;
            hasDiscount = true;
          } else if (override && override.overrideAmount < item.amount) {
            originalAmount = item.amount;
            discountAmount = item.amount - override.overrideAmount;
            hasDiscount = true;
            discountType = override.type;
            discountReason = override.reason || undefined;
          }

          if (hasDiscount) {
            studentHasDiscount = true;
            if (!studentDiscountType && discountType)
              studentDiscountType = discountType;
            if (!studentDiscountReason && discountReason)
              studentDiscountReason = discountReason;
          }

          studentOriginalBilled += originalAmount;
          studentDiscountAmount += discountAmount;

          return {
            id: item.id,
            studentInvoiceId: item.studentInvoiceId,
            feeCategoryId: item.feeCategoryId,
            description: item.description,
            amount: item.amount,
            amountPaid: item.amountPaid,
            balance: item.balance,
            originalAmount,
            discountAmount,
            hasDiscount,
            discountType,
            discountReason,
          };
        }),
      );

      if (items.length === 0) {
        studentOriginalBilled = sBilled;
      }

      totalDiscounts += studentDiscountAmount;
      if (studentHasDiscount) discountedStudentsCount++;

      const dueDate = studentInvoices.find((i) => i.dueDate)?.dueDate;

      allStudentLedgers.push({
        studentId: student.id,
        student,
        totalBilled: sBilled,
        totalPaid: sPaid,
        balance: sBalance,
        totalOriginalBilled: studentOriginalBilled,
        totalDiscount: studentDiscountAmount,
        hasDiscount: studentHasDiscount,
        discountType: studentDiscountType,
        discountReason: studentDiscountReason,
        status,
        dueDate: dueDate ? new Date(dueDate).toISOString() : undefined,
        invoices: studentInvoices,
        items,
      });
    }

    let filteredLedgers = allStudentLedgers;
    if (statusFilter) {
      filteredLedgers = filteredLedgers.filter((sl) => {
        if (sl.status !== statusFilter) return false;
        if (statusFilter === InvoiceStatus.OPEN) {
          return (sl.invoices?.length ?? 0) > 0;
        }
        return true;
      });
    }

    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      filteredLedgers = filteredLedgers.filter((sl) => {
        const stu = sl.student;
        const fullName =
          `${stu?.firstName || ''} ${stu?.middleName || ''} ${stu?.lastName || ''}`.toLowerCase();
        const adm = (stu?.admissionNumber || '').toLowerCase();
        return fullName.includes(q) || adm.includes(q);
      });
    }

    if (sortBy) {
      filteredLedgers.sort((a, b) => {
        const nameA =
          `${a.student?.firstName || ''} ${a.student?.lastName || ''}`.trim();
        const nameB =
          `${b.student?.firstName || ''} ${b.student?.lastName || ''}`.trim();
        switch (sortBy) {
          case 'name':
            return nameA.localeCompare(nameB);
          case 'admission':
            return (a.student?.admissionNumber || '').localeCompare(
              b.student?.admissionNumber || '',
            );
          case 'balance_desc':
            return b.balance - a.balance;
          case 'balance_asc':
            return a.balance - b.balance;
          case 'billed_desc':
            return b.totalBilled - a.totalBilled;
          default:
            return 0;
        }
      });
    }

    const collectionRate =
      totalBilled > 0 ? (totalPaid / totalBilled) * 100 : 0;

    return {
      classId: classEntity.id,
      className: classEntity.name,
      sessionId,
      termId,
      totalStudents: students.length,
      totalBilled,
      totalPaid,
      totalBalance,
      totalDiscounts,
      discountedStudentsCount,
      paidCount,
      partialCount: partiallyPaidCount,
      partiallyPaidCount,
      openCount,
      collectionRate,
      studentLedgers: filteredLedgers,
    };
  }

  // ─── BE-FM-7: Payment Submission ─────────────────────────────────────────

  submitPaymentBatch(
    input: SubmitPaymentBatchInput,
    schoolId: string,
    parentId: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const linkedStudents = await this.studentParentRepo.find({
        where: { parentId },
      });
      const linkedStudentIds = new Set(
        linkedStudents.map((link) => link.studentId),
      );
      const students = await this.studentRepo.find({
        where: {
          id: In(input.shares.map((share) => share.studentId)),
          schoolId,
        },
      });
      if (
        students.length !== input.shares.length ||
        input.shares.some((share) => !linkedStudentIds.has(share.studentId))
      ) {
        throw new ForbiddenException(
          'You can only submit payments for your linked children',
        );
      }

      const batch = manager.create(PaymentSubmissionBatch, {
        schoolId,
        parentId,
        proofUrl: input.proofUrl,
        proofType: input.proofType,
        bankAccountId: input.bankAccountId ?? null,
        totalAmount: input.totalAmount,
        note: input.note ?? null,
        submittedAt: new Date(),
      });
      const savedBatch = await manager.save(PaymentSubmissionBatch, batch);

      for (const shareInput of input.shares) {
        const share = manager.create(PaymentSubmissionStudentShare, {
          batchId: savedBatch.id,
          studentId: shareInput.studentId,
          amount: shareInput.amount,
          status: PaymentShareStatus.PENDING,
        });
        const savedShare = await manager.save(
          PaymentSubmissionStudentShare,
          share,
        );

        if (shareInput.allocations && shareInput.allocations.length > 0) {
          const allocationItemIds = shareInput.allocations
            .map((allocation) => allocation.studentInvoiceItemId)
            .filter((id): id is string => !!id);
          const allocationItems = allocationItemIds.length
            ? await manager.find(StudentInvoiceItem, {
                where: { id: In(allocationItemIds) },
                relations: ['invoice'],
              })
            : [];
          const validAllocationItems = new Map(
            allocationItems
              .filter(
                (item) =>
                  item.invoice?.schoolId === schoolId &&
                  item.invoice.studentId === shareInput.studentId,
              )
              .map((item) => [item.id, item]),
          );
          if (
            validAllocationItems.size !== new Set(allocationItemIds).size ||
            shareInput.allocations.some(
              (allocation) =>
                allocation.studentInvoiceItemId &&
                !validAllocationItems.has(allocation.studentInvoiceItemId),
            )
          ) {
            throw new ForbiddenException(
              'You can only allocate payments to invoices for the selected child',
            );
          }

          const allocationSum = shareInput.allocations.reduce(
            (s, a) => s + a.amount,
            0,
          );
          if (allocationSum > shareInput.amount) {
            throw new BadRequestException(
              `Allocation total (${allocationSum}) exceeds share amount (${shareInput.amount}) for student ${shareInput.studentId}`,
            );
          }

          for (const alloc of shareInput.allocations) {
            await manager.save(
              PaymentAllocation,
              manager.create(PaymentAllocation, {
                studentShareId: savedShare.id,
                studentInvoiceItemId: alloc.studentInvoiceItemId ?? null,
                amount: alloc.amount,
                allocatedBy: parentId,
                allocatedAt: new Date(),
              }),
            );
          }
        }
      }

      // Notify resolved approvers
      await this.notifyApproversOfNewSubmission(savedBatch, schoolId).catch(
        () => {
          /* non-blocking */
        },
      );

      return manager.findOne(PaymentSubmissionBatch, {
        where: { id: savedBatch.id },
        relations: ['shares', 'shares.allocations'],
      });
    });
  }

  getParentSubmissions(parentId: string, schoolId: string) {
    return this.batchRepo.find({
      where: { parentId, schoolId },
      relations: [
        'shares',
        'shares.student',
        'shares.student.currentClass',
        'shares.allocations',
        'bankAccount',
        'parent',
      ],
      order: { submittedAt: 'DESC' },
    });
  }

  getParentSubmissionsPaginated(
    parentId: string,
    schoolId: string,
    pagination?: PaginationArgs,
  ) {
    const page = pagination?.page || 1;
    const limit = pagination?.limit || 50;
    const skip = (page - 1) * limit;

    return this.batchRepo
      .findAndCount({
        where: { parentId, schoolId },
        relations: [
          'shares',
          'shares.student',
          'shares.student.currentClass',
          'shares.allocations',
          'bankAccount',
          'parent',
        ],
        order: { submittedAt: 'DESC' },
        skip,
        take: limit,
      })
      .then(([items, total]) => ({
        items,
        total,
        page,
        totalPages: Math.ceil(total / limit),
      }));
  }

  getShareById(shareId: string) {
    return this.shareRepo.findOne({
      where: { id: shareId },
      relations: [
        'student',
        'student.currentClass',
        'batch',
        'batch.parent',
        'batch.bankAccount',
        'allocations',
      ],
    });
  }

  // ─── BE-FM-8: Approval Workflow ────────────────────────────────────────────

  /** Resolve which approval config applies to a given fee category (or school-wide default) */
  private resolveApprovalConfig(schoolId: string, feeCategoryId?: string) {
    if (feeCategoryId) {
      return this.approvalConfigRepo
        .findOne({
          where: { schoolId, feeCategoryId },
          relations: ['steps'],
        })
        .then(
          (config) =>
            config ??
            this.approvalConfigRepo.findOne({
              where: { schoolId, feeCategoryId: IsNull() },
              relations: ['steps'],
            }),
        );
    }
    return this.approvalConfigRepo.findOne({
      where: { schoolId, feeCategoryId: IsNull() },
      relations: ['steps'],
    });
  }

  /** Get the pending approval queue for the authenticated approver */
  getPendingQueue(userId: string, userRole: string, schoolId: string) {
    return this.shareRepo
      .find({
        where: { status: PaymentShareStatus.PENDING, batch: { schoolId } },
        relations: [
          'student',
          'student.currentClass',
          'batch',
          'batch.parent',
          'batch.bankAccount',
          'allocations',
        ],
        order: { createdAt: 'ASC' },
      })
      .then(async (shares) => {
        let scopedShares = shares;
        const roleEnum = userRole as UserRole;
        if (
          roleEnum === UserRole.CLASS_TEACHER ||
          roleEnum === UserRole.SUBJECT_TEACHER
        ) {
          const teacherClasses = await this.getFeeClassLookup(
            schoolId,
            userId,
            roleEnum,
          );
          const allowedIds = new Set(teacherClasses.map((c) => c.id));
          scopedShares = shares.filter(
            (s) =>
              s.student?.currentClassId &&
              allowedIds.has(s.student.currentClassId),
          );
        }

        const eligible: PaymentSubmissionStudentShare[] = [];

        for (const share of scopedShares) {
          const config = await this.resolveApprovalConfig(schoolId);
          if (!config) {
            // No config — any admin/bursar can approve
            eligible.push(share);
            continue;
          }

          if (config.mode === ApprovalMode.SINGLE_APPROVER) {
            const canApprove = config.steps.some(
              (step) =>
                (step.approverType === ApproverType.SPECIFIC_STAFF &&
                  step.approverId === userId) ||
                (step.approverType === ApproverType.ROLE &&
                  step.approverRole === userRole),
            );
            if (canApprove) eligible.push(share);
          } else {
            // Sequential — find the next step not yet decided
            const decisions = await this.decisionRepo.find({
              where: { studentShareId: share.id },
              order: { decidedAt: 'ASC' },
            });
            const decidedStepIds = new Set(
              decisions.map((d) => d.approvalStepId),
            );
            const sortedSteps = [...config.steps].sort(
              (a, b) => a.sequenceOrder - b.sequenceOrder,
            );
            const nextStep = sortedSteps.find((s) => !decidedStepIds.has(s.id));
            if (!nextStep) continue;

            const canApprove =
              (nextStep.approverType === ApproverType.SPECIFIC_STAFF &&
                nextStep.approverId === userId) ||
              (nextStep.approverType === ApproverType.ROLE &&
                nextStep.approverRole === userRole);
            if (canApprove) eligible.push(share);
          }
        }

        return eligible;
      });
  }

  /** Get all payment shares for the school, optionally filtered by status and search */
  async getSchoolPaymentShares(
    schoolId: string,
    status?: PaymentShareStatus,
    search?: string,
    userId?: string,
    role?: UserRole,
  ) {
    const qb = this.shareRepo
      .createQueryBuilder('share')
      .innerJoinAndSelect('share.batch', 'batch')
      .leftJoinAndSelect('share.student', 'student')
      .leftJoinAndSelect('student.currentClass', 'currentClass')
      .leftJoinAndSelect('batch.parent', 'parent')
      .leftJoinAndSelect('batch.bankAccount', 'bankAccount')
      .leftJoinAndSelect('share.allocations', 'allocations')
      .leftJoinAndSelect('allocations.invoiceItem', 'invoiceItem')
      .leftJoinAndSelect('share.finalizedByUser', 'finalizedByUser')
      .where('batch.schoolId = :schoolId', { schoolId });

    if (
      userId &&
      role &&
      (role === UserRole.CLASS_TEACHER || role === UserRole.SUBJECT_TEACHER)
    ) {
      const teacherClasses = await this.getFeeClassLookup(
        schoolId,
        userId,
        role,
      );
      const allowedIds = teacherClasses.map((c) => c.id);
      if (allowedIds.length === 0) {
        return [];
      }
      qb.andWhere('student.currentClassId IN (:...allowedIds)', { allowedIds });
    }

    if (status) {
      qb.andWhere('share.status = :status', { status });
    }

    if (search && search.trim()) {
      const q = `%${search.trim().toLowerCase()}%`;
      qb.andWhere(
        "(LOWER(student.firstName) LIKE :q OR LOWER(student.lastName) LIKE :q OR LOWER(COALESCE(student.admissionNumber, '')) LIKE :q OR LOWER(COALESCE(parent.firstName, '')) LIKE :q OR LOWER(COALESCE(parent.lastName, '')) LIKE :q)",
        { q },
      );
    }

    qb.orderBy('share.createdAt', 'DESC');
    return qb.getMany();
  }

  /** Record offline payment directly by school admin / bursar */
  async recordOfflinePayment(
    input: RecordOfflinePaymentInput,
    userId: string,
    schoolId: string,
  ): Promise<PaymentSubmissionStudentShare> {
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new BadRequestException('Payment amount must be greater than zero');
    }

    return this.dataSource.transaction(async (manager) => {
      const student = await manager.findOne(Student, {
        where: { id: input.studentId, schoolId, isArchived: false },
        relations: ['currentClass'],
      });
      if (!student) {
        throw new NotFoundException('Student not found in this school');
      }

      const studentInvoices = await manager.find(StudentInvoice, {
        where: { studentId: student.id, schoolId },
      });
      if (studentInvoices.length === 0) {
        throw new BadRequestException(
          'Cannot record payment: this student has no generated fee invoice. Generate invoices in Fee Setup first.',
        );
      }

      const totalOutstanding = studentInvoices.reduce(
        (sum, inv) =>
          sum +
          Math.max(0, inv.balance ?? inv.totalAmount - (inv.totalPaid || 0)),
        0,
      );
      if (totalOutstanding <= 0) {
        throw new BadRequestException(
          'Cannot record payment: this student has no outstanding fee balance.',
        );
      }
      if (input.amount > totalOutstanding) {
        throw new BadRequestException(
          `Payment amount (${input.amount}) exceeds the student's outstanding fee balance (${totalOutstanding}).`,
        );
      }

      // Create PaymentSubmissionBatch with the recording staff/admin userId as submitter
      const batch = manager.create(PaymentSubmissionBatch, {
        schoolId,
        parentId: userId,
        proofUrl: input.proofUrl || '',
        proofType: input.paymentMethod || 'CASH',
        bankAccountId: input.bankAccountId || null,
        totalAmount: input.amount,
        note: input.note || `Recorded offline payment (${input.paymentMethod})`,
        submittedAt: input.paidAt ? new Date(input.paidAt) : new Date(),
      });
      const savedBatch = await manager.save(PaymentSubmissionBatch, batch);

      // Create PaymentSubmissionStudentShare directly APPROVED
      const share = manager.create(PaymentSubmissionStudentShare, {
        batchId: savedBatch.id,
        studentId: student.id,
        amount: input.amount,
        status: PaymentShareStatus.APPROVED,
        finalizedAt: new Date(),
        finalizedBy: userId,
      });
      const savedShare = await manager.save(
        PaymentSubmissionStudentShare,
        share,
      );

      // Record approval decision
      await manager.save(
        PaymentApprovalDecision,
        manager.create(PaymentApprovalDecision, {
          studentShareId: savedShare.id,
          approvalStepId: null,
          decidedBy: userId,
          decision: ApprovalDecision.APPROVED,
          decidedAt: new Date(),
        }),
      );

      // Apply allocations to invoices/items
      await this.applyAllocationsToInvoice(manager, savedShare.id, schoolId);

      // Generate receipt
      await this.generateReceipt(manager, savedShare.id, schoolId);

      await this.emitAutomationEvent(
        manager,
        AutomationEventType.PAYMENT_APPROVED,
        schoolId,
        'PaymentSubmissionStudentShare',
        savedShare.id,
        {
          studentIds: [student.id],
          batchId: savedBatch.id,
          amount: input.amount,
        },
        userId,
      );

      // Re-fetch full share with relations
      const fullShare = await manager.findOne(PaymentSubmissionStudentShare, {
        where: { id: savedShare.id },
        relations: [
          'student',
          'student.currentClass',
          'batch',
          'batch.parent',
          'batch.bankAccount',
          'allocations',
          'finalizedByUser',
        ],
      });

      return fullShare || savedShare;
    });
  }

  approveShare(
    input: ApproveShareInput,
    userId: string,
    userRole: string,
    schoolId: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const share = await manager.findOne(PaymentSubmissionStudentShare, {
        where: { id: input.shareId },
        relations: ['batch'],
      });
      if (!share) throw new NotFoundException('Payment share not found');
      if (share.batch.schoolId !== schoolId) throw new ForbiddenException();
      if (share.status !== PaymentShareStatus.PENDING) {
        throw new BadRequestException('This share has already been finalized');
      }

      // Resolve config
      const config = await this.resolveApprovalConfig(schoolId);
      let stepId: string | null = null;

      if (config && config.mode === ApprovalMode.ALL_REQUIRED_SEQUENTIAL) {
        const decisions = await manager.find(PaymentApprovalDecision, {
          where: { studentShareId: share.id },
        });
        const decidedStepIds = new Set(decisions.map((d) => d.approvalStepId));
        const sortedSteps = [...config.steps].sort(
          (a, b) => a.sequenceOrder - b.sequenceOrder,
        );
        const nextStep = sortedSteps.find((s) => !decidedStepIds.has(s.id));

        if (!nextStep)
          throw new BadRequestException(
            'All approval steps have already been decided',
          );

        const isThisApprover =
          (nextStep.approverType === ApproverType.SPECIFIC_STAFF &&
            nextStep.approverId === userId) ||
          (nextStep.approverType === ApproverType.ROLE &&
            nextStep.approverRole === userRole);
        if (!isThisApprover)
          throw new ForbiddenException('Not your approval step');

        stepId = nextStep.id;
        // Check if this is the final step
        const isLastStep =
          sortedSteps[sortedSteps.length - 1].id === nextStep.id;

        await manager.save(
          PaymentApprovalDecision,
          manager.create(PaymentApprovalDecision, {
            studentShareId: share.id,
            approvalStepId: stepId,
            decidedBy: userId,
            decision: ApprovalDecision.APPROVED,
            decidedAt: new Date(),
          }),
        );

        if (!isLastStep) {
          // Chain not complete — just save the decision and return
          return share;
        }
      } else {
        // Single approver mode or no config — record decision directly
        await manager.save(
          PaymentApprovalDecision,
          manager.create(PaymentApprovalDecision, {
            studentShareId: share.id,
            approvalStepId: null,
            decidedBy: userId,
            decision: ApprovalDecision.APPROVED,
            decidedAt: new Date(),
          }),
        );
      }

      // Update allocations if approver re-specified them
      if (input.allocations && input.allocations.length > 0) {
        await manager.delete(PaymentAllocation, { studentShareId: share.id });
        for (const alloc of input.allocations) {
          await manager.save(
            PaymentAllocation,
            manager.create(PaymentAllocation, {
              studentShareId: share.id,
              studentInvoiceItemId: alloc.studentInvoiceItemId ?? null,
              amount: alloc.amount,
              allocatedBy: userId,
              allocatedAt: new Date(),
            }),
          );
        }
        await this.emitAutomationEvent(
          manager,
          AutomationEventType.FEE_ALLOCATION_CHANGED,
          schoolId,
          'PaymentSubmissionStudentShare',
          share.id,
          {
            studentIds: [share.studentId],
            batchId: share.batchId,
            allocationCount: input.allocations.length,
          },
          userId,
        );
      }

      // Finalize the share
      share.status = PaymentShareStatus.APPROVED;
      share.finalizedAt = new Date();
      share.finalizedBy = userId;
      await manager.save(PaymentSubmissionStudentShare, share);

      // Apply allocations to invoice
      await this.applyAllocationsToInvoice(manager, share.id, schoolId);

      // Generate receipt
      await this.generateReceipt(manager, share.id, schoolId);

      await this.emitAutomationEvent(
        manager,
        AutomationEventType.PAYMENT_APPROVED,
        schoolId,
        'PaymentSubmissionStudentShare',
        share.id,
        {
          studentIds: [share.studentId],
          batchId: share.batchId,
          amount: share.amount,
        },
        userId,
      );

      // Notify parent
      const parent = await manager.findOne(User, {
        where: { id: share.batch.parentId },
      });
      if (parent?.expoPushToken) {
        await this.notificationsService.sendPushNotification(
          parent.expoPushToken,
          '✅ Payment Approved',
          `Your payment has been approved. Your receipt is ready.`,
          { type: 'payment_approved', shareId: share.id },
        );
      }

      return share;
    });
  }

  rejectShare(input: RejectShareInput, userId: string, schoolId: string) {
    return this.dataSource.transaction(async (manager) => {
      const share = await manager.findOne(PaymentSubmissionStudentShare, {
        where: { id: input.shareId },
        relations: ['batch'],
      });
      if (!share) throw new NotFoundException('Payment share not found');
      if (share.batch.schoolId !== schoolId) throw new ForbiddenException();
      if (share.status !== PaymentShareStatus.PENDING) {
        throw new BadRequestException('This share has already been finalized');
      }

      await manager.save(
        PaymentApprovalDecision,
        manager.create(PaymentApprovalDecision, {
          studentShareId: share.id,
          approvalStepId: null,
          decidedBy: userId,
          decision: ApprovalDecision.REJECTED,
          reason: input.reason,
          decidedAt: new Date(),
        }),
      );

      share.status = PaymentShareStatus.REJECTED;
      share.rejectionReason = input.reason;
      share.finalizedAt = new Date();
      share.finalizedBy = userId;
      await manager.save(PaymentSubmissionStudentShare, share);

      await this.emitAutomationEvent(
        manager,
        AutomationEventType.PAYMENT_REJECTED,
        schoolId,
        'PaymentSubmissionStudentShare',
        share.id,
        {
          studentIds: [share.studentId],
          batchId: share.batchId,
          reason: input.reason ?? null,
        },
        userId,
      );

      // Notify parent
      const parent = await manager.findOne(User, {
        where: { id: share.batch.parentId },
      });
      if (parent?.expoPushToken) {
        await this.notificationsService.sendPushNotification(
          parent.expoPushToken,
          '❌ Payment Rejected',
          `Your payment was rejected: ${input.reason}`,
          { type: 'payment_rejected', shareId: share.id, reason: input.reason },
        );
      }

      return share;
    });
  }

  private async applyAllocationsToInvoice(
    manager: EntityManager,
    shareId: string,
    schoolId: string,
  ) {
    const share = await manager.findOne(PaymentSubmissionStudentShare, {
      where: { id: shareId },
    });
    if (!share) return;

    const allocations = await manager.find(PaymentAllocation, {
      where: { studentShareId: shareId },
    });

    let remainingToAllocate = share.amount;

    // 1. Apply any explicit allocations targeted at specific invoice items
    for (const alloc of allocations) {
      if (!alloc.studentInvoiceItemId) continue;

      const item = await manager.findOne(StudentInvoiceItem, {
        where: { id: alloc.studentInvoiceItemId },
      });
      if (!item) continue;

      const allocAmount = Math.min(alloc.amount, remainingToAllocate);
      if (allocAmount <= 0) continue;

      item.amountPaid = (item.amountPaid || 0) + allocAmount;
      item.balance = Math.max(0, item.amount - item.amountPaid);
      await manager.save(StudentInvoiceItem, item);

      remainingToAllocate -= allocAmount;

      // Update parent invoice
      await this.recalculateInvoice(manager, item.studentInvoiceId, schoolId);
    }

    // 2. If there is remaining unallocated amount (general payment share or unlinked allocation),
    // automatically deduct it from the student's open invoices in this school (oldest first)
    if (remainingToAllocate > 0) {
      const openInvoices = await manager.find(StudentInvoice, {
        where: { studentId: share.studentId, schoolId },
        relations: ['items'],
        order: { generatedAt: 'ASC' },
      });

      for (const invoice of openInvoices) {
        if (remainingToAllocate <= 0) break;

        if (!invoice.items || invoice.items.length === 0) {
          const needed = Math.max(
            0,
            invoice.totalAmount - (invoice.totalPaid || 0),
          );
          const applied = Math.min(needed, remainingToAllocate);
          invoice.totalPaid = (invoice.totalPaid || 0) + applied;
          invoice.balance = Math.max(
            0,
            invoice.totalAmount - invoice.totalPaid,
          );
          invoice.status =
            invoice.balance <= 0
              ? InvoiceStatus.PAID
              : invoice.totalPaid > 0
                ? InvoiceStatus.PARTIALLY_PAID
                : InvoiceStatus.OPEN;
          await manager.save(StudentInvoice, invoice);
          remainingToAllocate -= applied;
          continue;
        }

        // Allocate across items with remaining balance
        const sortedItems = [...invoice.items].sort(
          (a, b) => (b.balance || 0) - (a.balance || 0),
        );

        for (const item of sortedItems) {
          if (remainingToAllocate <= 0) break;
          const needed = Math.max(0, item.amount - (item.amountPaid || 0));
          if (needed <= 0) continue;

          const applied = Math.min(needed, remainingToAllocate);
          item.amountPaid = (item.amountPaid || 0) + applied;
          item.balance = Math.max(0, item.amount - item.amountPaid);
          await manager.save(StudentInvoiceItem, item);

          // Record allocation
          await manager.save(
            PaymentAllocation,
            manager.create(PaymentAllocation, {
              studentShareId: share.id,
              studentInvoiceItemId: item.id,
              amount: applied,
              allocatedBy: share.finalizedBy || 'SYSTEM',
              allocatedAt: new Date(),
            }),
          );

          remainingToAllocate -= applied;
        }

        await this.recalculateInvoice(manager, invoice.id, schoolId);
      }
    }

    if (share.amount > 0 && remainingToAllocate >= share.amount) {
      throw new BadRequestException(
        'Cannot apply payment: this student has no open fee invoice balance to allocate against.',
      );
    }
  }

  private async recalculateInvoice(
    manager: EntityManager,
    invoiceId: string,
    schoolId: string,
  ) {
    const invoice = await manager.findOne(StudentInvoice, {
      where: { id: invoiceId, schoolId },
      relations: ['items'],
    });
    if (!invoice) return;

    if (invoice.items && invoice.items.length > 0) {
      const totalPaid = invoice.items.reduce(
        (s, i) => s + (i.amountPaid || 0),
        0,
      );
      invoice.totalPaid = totalPaid;
      invoice.balance = Math.max(0, invoice.totalAmount - totalPaid);
      if (invoice.balance <= 0) {
        invoice.status = InvoiceStatus.PAID;
      } else if (totalPaid > 0) {
        invoice.status = InvoiceStatus.PARTIALLY_PAID;
      } else {
        invoice.status = InvoiceStatus.OPEN;
      }
      await manager.save(StudentInvoice, invoice);
    }
  }

  // ─── BE-FM-9: Receipt Generation ──────────────────────────────────────────

  private async generateReceipt(
    manager: EntityManager,
    shareId: string,
    schoolId: string,
  ): Promise<void> {
    // Lock the sequence
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `receipt-serial:${schoolId}`,
    ]);

    let seq = await manager.findOne(ReceiptSerialSequence, {
      where: { schoolId },
    });
    if (!seq) {
      seq = manager.create(ReceiptSerialSequence, {
        schoolId,
        prefix: 'RCP',
        lastSequence: 0,
      });
    }
    seq.lastSequence += 1;
    await manager.save(ReceiptSerialSequence, seq);

    const year = new Date().getFullYear();
    const serialNumber = `${seq.prefix}-${year}-${String(seq.lastSequence).padStart(6, '0')}`;

    // Get active/default template
    const template = await manager.findOne(ReceiptTemplate, {
      where: { schoolId, isDefault: true, isActive: true },
    });

    const receipt = manager.create(Receipt, {
      studentShareId: shareId,
      templateId: template?.id ?? null,
      serialNumber,
      generatedAt: new Date(),
    });
    await manager.save(Receipt, receipt);
  }

  async getReceipt(
    shareId: string,
    userId: string,
    role: UserRole,
    schoolId: string,
  ) {
    const share = await this.shareRepo.findOne({
      where: { id: shareId },
      relations: ['batch'],
    });
    if (!share || share.batch.schoolId !== schoolId) {
      throw new NotFoundException('Receipt not found');
    }
    if (role === UserRole.PARENT) {
      const isParentLinked = await this.studentParentRepo.findOne({
        where: { studentId: share.studentId, parentId: userId },
      });
      if (!isParentLinked && share.batch.parentId !== userId) {
        throw new ForbiddenException('You do not have access to this receipt');
      }
    }
    return this.receiptRepo.findOne({
      where: { studentShareId: shareId },
      relations: ['template'],
    });
  }

  // ─── Receipt Templates ────────────────────────────────────────────────────

  getReceiptTemplates(schoolId: string) {
    return this.receiptTemplateRepo.find({
      where: { schoolId },
      order: { isDefault: 'DESC', name: 'ASC' },
    });
  }

  async getReceiptTemplateById(id: string, schoolId: string) {
    const template = await this.receiptTemplateRepo.findOne({
      where: { id, schoolId },
    });
    if (!template) {
      throw new NotFoundException('Receipt template not found');
    }
    return template;
  }

  async createReceiptTemplate(
    input: CreateReceiptTemplateInput,
    schoolId: string,
  ) {
    if (input.isDefault) {
      await this.receiptTemplateRepo.update({ schoolId }, { isDefault: false });
    }

    const tpl = this.receiptTemplateRepo.create({
      schoolId,
      name: input.name,
      description: input.description ?? null,
      templateKey: input.templateKey || 'custom',
      thumbnailUrl: input.thumbnailUrl ?? null,
      isActive: true,
      isDefault: Boolean(input.isDefault),
      config: input.config || getDefaultReceiptTemplateConfig(),
    });
    return this.receiptTemplateRepo.save(tpl);
  }

  async updateReceiptTemplate(
    id: string,
    input: UpdateReceiptTemplateInput,
    schoolId: string,
  ) {
    const tpl = await this.getReceiptTemplateById(id, schoolId);

    if (input.isDefault) {
      await this.receiptTemplateRepo.update({ schoolId }, { isDefault: false });
    }

    if (input.name !== undefined) tpl.name = input.name;
    if (input.description !== undefined) tpl.description = input.description;
    if (input.templateKey !== undefined) tpl.templateKey = input.templateKey;
    if (input.thumbnailUrl !== undefined) tpl.thumbnailUrl = input.thumbnailUrl;
    if (input.isDefault !== undefined) tpl.isDefault = input.isDefault;
    if (input.isActive !== undefined) tpl.isActive = input.isActive;
    if (input.config !== undefined) tpl.config = input.config;

    return this.receiptTemplateRepo.save(tpl);
  }

  async duplicateReceiptTemplate(id: string, schoolId: string) {
    const original = await this.getReceiptTemplateById(id, schoolId);
    const duplicated = this.receiptTemplateRepo.create({
      schoolId,
      name: `${original.name} (Copy)`,
      description: original.description,
      templateKey: original.templateKey,
      thumbnailUrl: original.thumbnailUrl,
      isActive: true,
      isDefault: false,
      config: original.config,
    });
    return this.receiptTemplateRepo.save(duplicated);
  }

  async deleteReceiptTemplate(id: string, schoolId: string) {
    const tpl = await this.getReceiptTemplateById(id, schoolId);
    if (tpl.isDefault) {
      throw new BadRequestException(
        'Cannot delete the default receipt template. Set another template as default first.',
      );
    }
    await this.receiptTemplateRepo.remove(tpl);
    return true;
  }

  setDefaultReceiptTemplate(id: string, schoolId: string) {
    return this.dataSource.transaction(async (manager) => {
      // Clear all defaults for this school first
      await manager.update(ReceiptTemplate, { schoolId }, { isDefault: false });
      await manager.update(
        ReceiptTemplate,
        { id, schoolId },
        { isDefault: true },
      );
      return manager.findOne(ReceiptTemplate, { where: { id, schoolId } });
    });
  }

  async getResolvedReceiptTemplate(schoolId: string): Promise<ReceiptTemplate> {
    const defaultTpl = await this.receiptTemplateRepo.findOne({
      where: { schoolId, isDefault: true, isActive: true },
    });
    if (defaultTpl) return defaultTpl;

    const anyActive = await this.receiptTemplateRepo.findOne({
      where: { schoolId, isActive: true },
      order: { createdAt: 'ASC' },
    });
    if (anyActive) return anyActive;

    const school = await this.schoolRepo.findOne({ where: { id: schoolId } });
    const fallback = new ReceiptTemplate();
    fallback.id = 'default';
    fallback.schoolId = schoolId;
    fallback.name = 'Standard Receipt';
    fallback.templateKey = 'classic';
    fallback.isActive = true;
    fallback.isDefault = true;
    fallback.config = getDefaultReceiptTemplateConfig(school?.name);
    return fallback;
  }

  async previewReceiptTemplateHtml(
    config: any,
    schoolId: string,
  ): Promise<string> {
    const school = await this.schoolRepo.findOne({ where: { id: schoolId } });
    const resolvedConfig: ReceiptTemplateConfig =
      config || getDefaultReceiptTemplateConfig(school?.name);

    const dummyData: ReceiptRenderData = {
      school: {
        name: school?.name || 'SchoolRight Academy',
        logoUrl:
          school?.logoUrl ||
          getDefaultLogoSvg(
            school?.name || 'SchoolRight Academy',
            resolvedConfig.branding?.primaryColor,
          ),
        stampUrl: school?.stampUrl || null,
        address:
          school?.address ||
          'Plot 123 Education Boulevard, Victoria Island, Lagos',
        phone: school?.phone || '+234 800 000 0000',
        email: school?.email || 'accounts@school.edu',
      },
      student: {
        fullName: 'Chukwuebuka Daniel Okafor',
        admissionNumber: 'SCH/2026/0142',
        className: 'Senior Secondary School 2 Science',
      },
      guardian: {
        fullName: 'Dr. Michael Okafor',
        email: 'michael.okafor@example.com',
        phone: '+234 803 111 2233',
      },
      payment: {
        serialNumber: 'RCP-2026-00482',
        generatedAt: new Date(),
        amount: 150000,
        paymentMethod: 'Direct Bank Transfer',
        reference: 'TXN-883920194',
        bankName: 'First Bank Nigeria',
      },
      financialSummary: {
        previousBalance: 0,
        totalDue: 200000,
        amountPaid: 150000,
        outstandingBalance: 50000,
      },
      items: [
        {
          description: 'First Term Tuition Fee',
          amount: 120000,
          amountPaid: 100000,
          balance: 20000,
        },
        {
          description: 'Science Laboratory & Practical Fee',
          amount: 20000,
          amountPaid: 20000,
          balance: 0,
        },
        {
          description: 'School Sports & Development Levy',
          amount: 10000,
          amountPaid: 10000,
          balance: 0,
        },
        {
          description: 'ICT Resource & Library Access',
          amount: 50000,
          amountPaid: 20000,
          balance: 30000,
        },
      ],
    };

    return renderReceiptHtml(dummyData, resolvedConfig);
  }

  async getReceiptFullData(
    shareId: string,
    schoolId: string,
  ): Promise<{ data: ReceiptRenderData; template: ReceiptTemplate }> {
    const share = await this.shareRepo.findOne({
      where: { id: shareId },
      relations: [
        'batch',
        'batch.parent',
        'batch.bankAccount',
        'student',
        'student.currentClass',
        'allocations',
        'allocations.invoiceItem',
      ],
    });
    if (!share || share.batch?.schoolId !== schoolId) {
      throw new NotFoundException('Payment share record not found');
    }

    const receipt = await this.receiptRepo.findOne({
      where: { studentShareId: shareId },
      relations: ['template'],
    });

    const template =
      receipt?.template || (await this.getResolvedReceiptTemplate(schoolId));

    const school = await this.schoolRepo.findOne({ where: { id: schoolId } });

    // Invoices for student to calculate totals
    const invoices = await this.invoiceRepo.find({
      where: { studentId: share.studentId, schoolId },
    });
    const totalDue = invoices.reduce(
      (acc, inv) => acc + (inv.totalAmount || 0),
      0,
    );
    const totalPaidAcrossInvoices = invoices.reduce(
      (acc, inv) => acc + (inv.totalPaid || 0),
      0,
    );
    const outstandingBalance = Math.max(0, totalDue - totalPaidAcrossInvoices);

    const items: ReceiptItemData[] = (share.allocations || []).map((alloc) => ({
      description: alloc.invoiceItem?.description || 'Tuition & School Fees',
      amount: alloc.amount,
      amountPaid: alloc.amount,
      balance: alloc.invoiceItem?.balance ?? 0,
    }));

    if (items.length === 0) {
      items.push({
        description: share.batch?.note || 'School Fees Payment',
        amount: share.amount,
        amountPaid: share.amount,
        balance: 0,
      });
    }

    const renderData: ReceiptRenderData = {
      school: {
        name: school?.name || 'SchoolRight Academy',
        logoUrl: school?.logoUrl || null,
        stampUrl: school?.stampUrl || null,
        address: school?.address || null,
        phone: school?.phone || null,
        email: school?.email || null,
      },
      student: {
        fullName: share.student?.fullName || 'Student',
        admissionNumber: share.student?.admissionNumber || '—',
        className: share.student?.currentClass?.name || null,
      },
      guardian: share.batch?.parent
        ? {
            fullName: share.batch.parent.fullName,
            email: share.batch.parent.email,
            phone: share.batch.parent.phone,
          }
        : null,
      payment: {
        serialNumber:
          receipt?.serialNumber || `REC-${share.id.slice(0, 8).toUpperCase()}`,
        generatedAt:
          receipt?.generatedAt || share.batch?.createdAt || new Date(),
        amount: share.amount,
        paymentMethod: share.batch?.bankAccount
          ? `Bank Transfer (${share.batch.bankAccount.bankName})`
          : 'Bank Transfer',
        reference: share.batch?.id
          ? `REF-${share.batch.id.slice(0, 10).toUpperCase()}`
          : undefined,
        bankName: share.batch?.bankAccount?.bankName,
        accountNumber: share.batch?.bankAccount?.accountNumber,
      },
      financialSummary: {
        totalDue: totalDue > 0 ? totalDue : undefined,
        amountPaid: share.amount,
        outstandingBalance: totalDue > 0 ? outstandingBalance : undefined,
      },
      items,
    };

    return { data: renderData, template };
  }

  async generateReceiptHtml(
    shareId: string,
    userId: string,
    role: UserRole,
    schoolId: string,
  ): Promise<string> {
    if (role === UserRole.PARENT) {
      const share = await this.shareRepo.findOne({
        where: { id: shareId },
        relations: ['batch'],
      });
      if (!share || share.batch?.schoolId !== schoolId) {
        throw new NotFoundException('Receipt not found');
      }
      const isParentLinked = await this.studentParentRepo.findOne({
        where: { studentId: share.studentId, parentId: userId },
      });
      if (!isParentLinked && share.batch.parentId !== userId) {
        throw new ForbiddenException('You do not have access to this receipt');
      }
    }

    const { data, template } = await this.getReceiptFullData(shareId, schoolId);
    const config =
      template.config || getDefaultReceiptTemplateConfig(data.school.name);
    return renderReceiptHtml(data, config);
  }

  async generateReceiptPdf(
    shareId: string,
    userId: string,
    role: UserRole,
    schoolId: string,
  ): Promise<string> {
    const html = await this.generateReceiptHtml(
      shareId,
      userId,
      role,
      schoolId,
    );
    const { template } = await this.getReceiptFullData(shareId, schoolId);
    const isThermal = template.config?.layout?.paperSize === 'THERMAL_80MM';

    const pdfBuffer = await this.pdfService.generatePdfFromHtml(html, {
      width: isThermal ? '80mm' : undefined,
      margin: isThermal
        ? { top: '3mm', bottom: '3mm', left: '2mm', right: '2mm' }
        : undefined,
    });

    return `data:application/pdf;base64,${pdfBuffer.toString('base64')}`;
  }

  // ─── BE-FM-10: Notification helpers ────────────────────────────────────────

  private async notifyApproversOfNewSubmission(
    batch: PaymentSubmissionBatch,
    schoolId: string,
  ): Promise<void> {
    const config = await this.resolveApprovalConfig(schoolId);
    if (!config || config.steps.length === 0) {
      // Notify all bursars and school admins
      await this.notificationsService.notifyUsersByRole(
        schoolId,
        'bursar' as never,
        '📥 New Payment Submitted',
        'A parent has submitted a payment for approval.',
      );
      return;
    }

    if (config.mode === ApprovalMode.SINGLE_APPROVER) {
      for (const step of config.steps) {
        if (
          step.approverType === ApproverType.SPECIFIC_STAFF &&
          step.approverId
        ) {
          await this.notificationsService.notifyUser(
            step.approverId,
            '📥 New Payment Submitted',
            'A parent has submitted a payment for your approval.',
            { type: 'payment_submitted', batchId: batch.id },
          );
        } else if (
          step.approverType === ApproverType.ROLE &&
          step.approverRole
        ) {
          await this.notificationsService.notifyUsersByRole(
            schoolId,
            step.approverRole as never,
            '📥 New Payment Submitted',
            'A parent has submitted a payment for approval.',
          );
        }
      }
    } else {
      // Sequential — notify only the first step's approver(s)
      const firstStep = [...config.steps].sort(
        (a, b) => a.sequenceOrder - b.sequenceOrder,
      )[0];
      if (!firstStep) return;
      if (
        firstStep.approverType === ApproverType.SPECIFIC_STAFF &&
        firstStep.approverId
      ) {
        await this.notificationsService.notifyUser(
          firstStep.approverId,
          '📥 New Payment Submitted',
          'A parent has submitted a payment for your approval.',
          { type: 'payment_submitted', batchId: batch.id },
        );
      } else if (
        firstStep.approverType === ApproverType.ROLE &&
        firstStep.approverRole
      ) {
        await this.notificationsService.notifyUsersByRole(
          schoolId,
          firstStep.approverRole as never,
          '📥 New Payment Submitted',
          'A parent has submitted a payment for approval.',
        );
      }
    }
  }

  // ─── BE-FM-11: Staff Visibility ────────────────────────────────────────────

  getVisibilityConfig(schoolId: string) {
    return this.visibilityRepo.find({
      where: { schoolId },
      order: { role: 'ASC' },
    });
  }

  upsertVisibilityConfig(
    input: UpdateVisibilityConfigInput,
    schoolId: string,
    userId: string,
  ) {
    return this.visibilityRepo
      .findOne({ where: { schoolId, role: input.role } })
      .then((existing) => {
        if (existing) {
          existing.canViewPaymentRecords = input.canViewPaymentRecords;
          existing.updatedBy = userId;
          return this.visibilityRepo.save(existing);
        }
        const config = this.visibilityRepo.create({
          schoolId,
          role: input.role,
          canViewPaymentRecords: input.canViewPaymentRecords,
          updatedBy: userId,
        });
        return this.visibilityRepo.save(config);
      });
  }

  /** Checks if a role has visibility, then returns class invoices or throws */
  getClassInvoicesForStaff(
    userId: string,
    userRole: UserRole,
    classId: string,
    schoolId: string,
    sessionId?: string,
    termId?: string,
  ) {
    // Finance-owning roles always have full access to payment records —
    // the staff visibility config only gates teaching/leadership staff, so a
    // school admin never needs a config row to be present.
    const isFinanceOwner =
      userRole === UserRole.SCHOOL_ADMIN ||
      userRole === UserRole.BURSAR ||
      userRole === UserRole.SUPER_ADMIN ||
      userRole === UserRole.PRINCIPAL ||
      userRole === UserRole.VICE_PRINCIPAL ||
      userRole === UserRole.HEAD_TEACHER;

    if (isFinanceOwner) {
      return this.getClassInvoices(classId, schoolId, sessionId, termId);
    }

    return this.visibilityRepo
      .findOne({ where: { schoolId, role: userRole } })
      .then(async (cfg) => {
        if (!cfg || !cfg.canViewPaymentRecords) {
          throw new ForbiddenException(
            'Your role does not have permission to view payment records',
          );
        }
        // Verify teacher is assigned to this class
        if (
          userRole === UserRole.CLASS_TEACHER ||
          userRole === UserRole.SUBJECT_TEACHER
        ) {
          const teacherClasses = await this.getFeeClassLookup(
            schoolId,
            userId,
            userRole,
          );
          const hasAccess = teacherClasses.some((c) => c.id === classId);
          if (!hasAccess) {
            throw new ForbiddenException('You are not assigned to this class');
          }
        }
        return this.getClassInvoices(classId, schoolId, sessionId, termId);
      });
  }

  // ─── Approval Config CRUD ─────────────────────────────────────────────────

  upsertApprovalConfig(
    input: UpsertApprovalConfigInput,
    schoolId: string,
    userId: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      let config = await manager.findOne(FeeApprovalConfig, {
        where: {
          schoolId,
          ...(input.feeCategoryId
            ? { feeCategoryId: input.feeCategoryId }
            : { feeCategoryId: IsNull() }),
        },
        relations: ['steps'],
      });

      if (config) {
        // Delete existing steps
        await manager.delete(FeeApprovalStep, { approvalConfigId: config.id });
        config.mode = input.mode;
      } else {
        config = manager.create(FeeApprovalConfig, {
          schoolId,
          feeCategoryId: input.feeCategoryId ?? null,
          mode: input.mode,
          createdBy: userId,
        });
        config = await manager.save(FeeApprovalConfig, config);
      }

      const steps = input.steps.map((s) =>
        manager.create(FeeApprovalStep, {
          approvalConfigId: config.id,
          sequenceOrder: s.sequenceOrder,
          approverType: s.approverType,
          approverId: s.approverId ?? null,
          approverRole: s.approverRole ?? null,
        }),
      );
      await manager.save(FeeApprovalStep, steps);

      config.mode = input.mode;
      return manager.save(FeeApprovalConfig, config);
    });
  }

  getApprovalConfigs(schoolId: string) {
    return this.approvalConfigRepo.find({
      where: { schoolId },
      relations: ['steps'],
      order: { createdAt: 'ASC' },
    });
  }
}
