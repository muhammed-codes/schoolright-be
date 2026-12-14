import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager } from 'typeorm';

import { Student } from './entities/student.entity';
import { StudentParent } from './entities/student-parent.entity';
import { AdmissionSequence } from './entities/admission-sequence.entity';
import { CreateStudentInput } from './dto/create-student.input';
import { UpdateStudentInput } from './dto/update-student.input';
import { PromoteStudentsInput } from './dto/promote-students.input';
import { BulkImportResult, FailedRow } from './dto/bulk-import-result.type';
import { PromotionResult } from './dto/promotion-result.type';
import { UsersService } from '../users/users.service';
import { UploadService } from '../upload/upload.service';
import { Gender, UserRole, StudentStatus } from '../common/enums';
import { ClassesService } from '../classes/classes.service';
import { SchoolsService } from '../schools/schools.service';
import { User } from '../users/entities/user.entity';
import { MailService } from '../mail/mail.service';
import { AutomationEventType } from '../automation/enums/automation-event.enums';
import { AutomationOutboxService } from '../automation/services/automation-outbox.service';
import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';

@Injectable()
export class StudentsService {
  constructor(
    @InjectRepository(Student)
    private readonly studentsRepository: Repository<Student>,
    @InjectRepository(StudentParent)
    private readonly studentParentsRepository: Repository<StudentParent>,
    @InjectRepository(AdmissionSequence)
    private readonly admissionSequenceRepository: Repository<AdmissionSequence>,
    private readonly usersService: UsersService,
    private readonly uploadService: UploadService,
    private readonly dataSource: DataSource,
    private readonly classesService: ClassesService,
    private readonly schoolsService: SchoolsService,
    private readonly mailService: MailService,
    @Optional() private readonly automationOutbox?: AutomationOutboxService,
  ) {}

  private emitAutomationEvent = async (
    manager: EntityManager,
    type: AutomationEventType,
    schoolId: string,
    aggregateId: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> => {
    if (!this.automationOutbox) return;
    await this.automationOutbox.enqueue(manager, {
      type,
      schoolId,
      aggregateType: 'Student',
      aggregateId,
      payload,
    });
  };

  private getAdmissionPrefix = (schoolCode: string, year: number) =>
    `STD-${String(year).slice(-2)}-${schoolCode}`;

  private getAdmissionNumber = (prefix: string, sequence: number) =>
    `${prefix}-${String(sequence).padStart(3, '0')}`;

  private readonly createParentAccessSetup = async () => {
    const resetToken = crypto.randomBytes(32).toString('hex');
    const hashedResetToken = crypto
      .createHash('sha256')
      .update(resetToken)
      .digest('hex');

    return {
      resetToken,
      passwordHash: await bcrypt.hash(
        crypto.randomBytes(48).toString('base64url'),
        12,
      ),
      resetPasswordToken: hashedResetToken,
      resetPasswordExpires: new Date(Date.now() + 30 * 60 * 1000),
    };
  };

  private readonly sendParentAccessSetupEmails = (
    setupEmails: { email: string; resetToken: string }[],
  ) =>
    Promise.all(
      setupEmails.map(({ email, resetToken }) =>
        Promise.resolve()
          .then(() =>
            this.mailService.sendParentAccountSetupEmail(email, resetToken),
          )
          .catch(() => false),
      ),
    );

  private getAdmissionContext = (schoolId: string, year: number) => {
    return this.schoolsService.findById(schoolId).then((school) => {
      const schoolCode = school.schoolCode?.trim().toUpperCase();

      if (!schoolCode) {
        throw new BadRequestException(
          'The school code has not been set. Please update school settings to continue.',
        );
      }

      return {
        prefix: this.getAdmissionPrefix(schoolCode, year),
        lockKey: `student-admission:${schoolId}:${year}`,
      };
    });
  };

  private getNextAdmissionSequence = async (
    manager: EntityManager,
    schoolId: string,
    year: number,
    lockKey: string,
    prefix: string,
    count: number = 1,
  ) => {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      lockKey,
    ]);

    const [sequence, maxRow] = await Promise.all([
      manager.findOne(AdmissionSequence, {
        where: { schoolId, year },
      }),
      manager
        .createQueryBuilder(Student, 'student')
        .select('student.admissionNumber', 'admissionNumber')
        .where('student.schoolId = :schoolId', { schoolId })
        .andWhere('student.admissionNumber LIKE :prefix', {
          prefix: `${prefix}-%`,
        })
        .orderBy('student.admissionNumber', 'DESC')
        .limit(1)
        .getRawOne<{ admissionNumber?: string }>(),
    ]);

    let maxExisting = 0;
    if (maxRow?.admissionNumber) {
      const suffix = maxRow.admissionNumber.slice(prefix.length + 1);
      const parsed = Number.parseInt(suffix, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        maxExisting = parsed;
      }
    }

    const base = Math.max(sequence?.lastSequence ?? 0, maxExisting);
    const start = base + 1;

    if (!sequence) {
      const newSequence = manager.create(AdmissionSequence, {
        schoolId,
        year,
        lastSequence: base + count,
      });
      await manager.save(AdmissionSequence, newSequence);
      return start;
    }

    sequence.lastSequence = base + count;
    await manager.save(AdmissionSequence, sequence);
    return start;
  };

  createStudent = (input: CreateStudentInput, schoolId: string) => {
    const admissionYear = new Date().getFullYear();
    const setupEmails: { email: string; resetToken: string }[] = [];
    const guardianIds: string[] = [];

    return this.classesService.getClassById(input.classId, schoolId).then(() =>
      this.getAdmissionContext(schoolId, admissionYear).then(
        ({ prefix, lockKey }) =>
          this.dataSource
            .transaction((manager) =>
              this.getNextAdmissionSequence(
                manager,
                schoolId,
                admissionYear,
                lockKey,
                prefix,
              ).then((sequence) => {
                const student = manager.create(Student, {
                  firstName: input.firstName,
                  middleName: input.middleName,
                  lastName: input.lastName,
                  admissionNumber: this.getAdmissionNumber(prefix, sequence),
                  dateOfBirth: input.dateOfBirth,
                  gender: input.gender,
                  nationality: input.nationality || 'Nigerian',
                  stateOfOrigin: input.stateOfOrigin,
                  lga: input.lga,
                  status: input.status,
                  dateOfAdmission: input.dateOfAdmission,
                  admissionClassId:
                    input.admissionClassId?.trim() || input.classId,
                  currentClassId: input.classId,
                  address: input.address,
                  medicalInfo: input.medicalInfo,
                  notes: input.notes,
                  passportPhotoUrl: input.passportPhotoUrl,
                  schoolId,
                });

                return manager
                  .save(Student, student)
                  .then(async (savedStudent) => {
                    if (input.guardians && input.guardians.length > 0) {
                      for (const g of input.guardians) {
                        if (!g.email || !g.email.trim()) continue;
                        const email = g.email.trim().toLowerCase();
                        const phone = g.phone?.trim();
                        let parentUser = await manager.findOne(User, {
                          where: { email, schoolId },
                        });

                        if (!parentUser) {
                          const [first, ...rest] = (g.name || 'Parent')
                            .trim()
                            .split(' ');
                          const last = rest.join(' ') || first;
                          const accessSetup =
                            await this.createParentAccessSetup();
                          parentUser = await manager.save(
                            User,
                            manager.create(User, {
                              firstName: first,
                              lastName: last,
                              email,
                              phone,
                              passwordHash: accessSetup.passwordHash,
                              resetPasswordToken:
                                accessSetup.resetPasswordToken,
                              resetPasswordExpires:
                                accessSetup.resetPasswordExpires,
                              role: UserRole.PARENT,
                              schoolId,
                              isActive: true,
                            }),
                          );
                          setupEmails.push({
                            email,
                            resetToken: accessSetup.resetToken,
                          });
                        }

                        const exists = await manager.findOne(StudentParent, {
                          where: {
                            studentId: savedStudent.id,
                            parentId: parentUser.id,
                          },
                        });
                        if (!exists) {
                          await manager.save(
                            StudentParent,
                            manager.create(StudentParent, {
                              studentId: savedStudent.id,
                              parentId: parentUser.id,
                            }),
                          );
                        }
                        guardianIds.push(parentUser.id);
                      }
                    }
                    await this.emitAutomationEvent(
                      manager,
                      AutomationEventType.STUDENT_STATUS_CHANGED,
                      schoolId,
                      savedStudent.id,
                      {
                        studentIds: [savedStudent.id],
                        status: savedStudent.status,
                        classId: savedStudent.currentClassId,
                      },
                    );
                    if (guardianIds.length > 0) {
                      await this.emitAutomationEvent(
                        manager,
                        AutomationEventType.GUARDIAN_RELATIONSHIP_ADDED,
                        schoolId,
                        savedStudent.id,
                        {
                          studentIds: [savedStudent.id],
                          guardianIds: Array.from(new Set(guardianIds)),
                        },
                      );
                    }
                    return savedStudent;
                  });
              }),
            )
            .then(async (savedStudent) => {
              await this.sendParentAccessSetupEmails(setupEmails);
              return savedStudent;
            }),
      ),
    );
  };

  updateStudent(id: string, input: UpdateStudentInput, schoolId: string) {
    return this.getStudentById(id, schoolId).then(() => {
      const updateData: Partial<Student> = {};

      if (input.firstName !== undefined) {
        updateData.firstName = input.firstName;
      }
      if (input.middleName !== undefined) {
        updateData.middleName = input.middleName;
      }
      if (input.lastName !== undefined) {
        updateData.lastName = input.lastName;
      }
      if (input.dateOfBirth !== undefined) {
        updateData.dateOfBirth = input.dateOfBirth;
      }
      if (input.gender !== undefined) {
        updateData.gender = input.gender;
      }
      if (input.nationality !== undefined) {
        updateData.nationality = input.nationality;
      }
      if (input.stateOfOrigin !== undefined) {
        updateData.stateOfOrigin = input.stateOfOrigin;
      }
      if (input.lga !== undefined) {
        updateData.lga = input.lga;
      }
      if (input.status !== undefined) {
        updateData.status = input.status;
        if (
          input.status === StudentStatus.WITHDRAWN ||
          input.status === StudentStatus.GRADUATED
        ) {
          updateData.isArchived = true;
        } else if (
          input.status === StudentStatus.ACTIVE ||
          input.status === StudentStatus.SUSPENDED
        ) {
          updateData.isArchived = false;
        }
      }
      if (input.dateOfAdmission !== undefined) {
        updateData.dateOfAdmission = input.dateOfAdmission;
      }
      if (input.admissionClassId !== undefined) {
        updateData.admissionClassId =
          input.admissionClassId?.trim() || undefined;
      }
      if (input.address !== undefined) {
        updateData.address = input.address;
      }
      if (input.medicalInfo !== undefined) {
        updateData.medicalInfo = input.medicalInfo;
      }
      if (input.notes !== undefined) {
        updateData.notes = input.notes;
      }
      if (input.passportPhotoUrl !== undefined) {
        updateData.passportPhotoUrl = input.passportPhotoUrl;
      }

      const validateClass = input.classId
        ? this.classesService
            .getClassById(input.classId, schoolId)
            .then((cls) => {
              if (!cls) throw new NotFoundException('Class not found');
              updateData.currentClassId = input.classId;
            })
        : Promise.resolve();

      return validateClass
        .then(() => this.studentsRepository.update(id, updateData))
        .then(async () => {
          if (input.guardians !== undefined) {
            const setupEmails: { email: string; resetToken: string }[] = [];
            const userRepo = this.dataSource.getRepository(User);
            const validGuardianEmails = (input.guardians || [])
              .map((g) => g.email?.trim().toLowerCase())
              .filter((e): e is string => Boolean(e));
            const newGuardianEmailSet = new Set(validGuardianEmails);

            // 1. Fetch currently linked parents for this student
            const currentLinks = await this.studentParentsRepository.find({
              where: { studentId: id },
              relations: ['parent'],
            });

            // 2. Unlink & delete any parent whose email was removed or changed from student profile
            for (const link of currentLinks) {
              const currentEmail = link.parent?.email?.toLowerCase();
              if (!currentEmail || !newGuardianEmailSet.has(currentEmail)) {
                await this.studentParentsRepository.remove(link);
                const remainingChildren =
                  await this.studentParentsRepository.count({
                    where: { parentId: link.parentId },
                  });
                if (remainingChildren === 0 && link.parent) {
                  await userRepo.remove(link.parent);
                }
              }
            }

            // 3. Provision or link parents for all guardians with emails
            if (input.guardians && input.guardians.length > 0) {
              for (const g of input.guardians) {
                if (!g.email || !g.email.trim()) continue;
                const email = g.email.trim().toLowerCase();
                const phone = g.phone?.trim();
                let parentUser = await userRepo.findOne({
                  where: { email, schoolId },
                });

                if (!parentUser) {
                  const [first, ...rest] = (g.name || 'Parent')
                    .trim()
                    .split(' ');
                  const last = rest.join(' ') || first;
                  const accessSetup = await this.createParentAccessSetup();
                  const newParent = userRepo.create({
                    firstName: first,
                    lastName: last,
                    email,
                    phone,
                    passwordHash: accessSetup.passwordHash,
                    resetPasswordToken: accessSetup.resetPasswordToken,
                    resetPasswordExpires: accessSetup.resetPasswordExpires,
                    role: UserRole.PARENT,
                    schoolId,
                    isActive: true,
                  });
                  parentUser = await userRepo.save(newParent);
                  setupEmails.push({
                    email,
                    resetToken: accessSetup.resetToken,
                  });
                } else if (phone && parentUser.phone !== phone) {
                  parentUser.phone = phone;
                  await userRepo.save(parentUser);
                }

                if (parentUser) {
                  const exists = await this.studentParentsRepository.findOne({
                    where: { studentId: id, parentId: parentUser.id },
                  });
                  if (!exists) {
                    await this.studentParentsRepository.save(
                      this.studentParentsRepository.create({
                        studentId: id,
                        parentId: parentUser.id,
                      }),
                    );
                  }
                }
              }
            }
            await this.sendParentAccessSetupEmails(setupEmails);
          }
          const manager = this.studentsRepository.manager;
          if (input.status !== undefined) {
            await this.emitAutomationEvent(
              manager,
              AutomationEventType.STUDENT_STATUS_CHANGED,
              schoolId,
              id,
              { studentIds: [id], status: input.status },
            );
          }
          if (input.classId !== undefined) {
            await this.emitAutomationEvent(
              manager,
              AutomationEventType.STUDENT_CLASS_CHANGED,
              schoolId,
              id,
              { studentIds: [id], classId: input.classId },
            );
          }
          if (input.guardians !== undefined) {
            await this.emitAutomationEvent(
              manager,
              AutomationEventType.GUARDIAN_RELATIONSHIP_CHANGED,
              schoolId,
              id,
              { studentIds: [id] },
            );
          }
          return this.getStudentById(id, schoolId);
        });
    });
  }

  getParentsByStudent = (studentId: string, schoolId: string) => {
    return this.getStudentById(studentId, schoolId).then(() =>
      this.studentParentsRepository.find({
        where: { studentId },
        relations: ['parent'],
      }),
    );
  };

  bulkImportStudents = (
    students: CreateStudentInput[],
    schoolId: string,
  ): Promise<BulkImportResult> => {
    const admissionYear = new Date().getFullYear();
    const failed: FailedRow[] = [];
    const validStudents: Partial<Student>[] = [];

    students.forEach((input, index) => {
      if (!input.firstName || !input.lastName) {
        failed.push({
          row: index + 1,
          reason: 'firstName and lastName are required',
        });
        return;
      }
      validStudents.push({
        firstName: input.firstName,
        middleName: input.middleName,
        lastName: input.lastName,
        dateOfBirth: input.dateOfBirth,
        gender: input.gender,
        nationality: input.nationality || 'Nigerian',
        stateOfOrigin: input.stateOfOrigin,
        lga: input.lga,
        status: input.status,
        dateOfAdmission: input.dateOfAdmission,
        admissionClassId: input.admissionClassId?.trim() || input.classId,
        currentClassId: input.classId,
        address: input.address,
        medicalInfo: input.medicalInfo,
        notes: input.notes,
        schoolId,
      });
    });

    return this.getAdmissionContext(schoolId, admissionYear)
      .then(({ prefix, lockKey }) =>
        this.dataSource.transaction((manager) =>
          this.getNextAdmissionSequence(
            manager,
            schoolId,
            admissionYear,
            lockKey,
            prefix,
            validStudents.length,
          ).then((sequenceStart) => {
            const studentEntities = validStudents.map((student, index) =>
              manager.create(Student, {
                ...student,
                admissionNumber: this.getAdmissionNumber(
                  prefix,
                  sequenceStart + index,
                ),
              }),
            );

            return manager
              .save(Student, studentEntities)
              .then(async (savedStudents) => {
                if (savedStudents.length > 0) {
                  await this.emitAutomationEvent(
                    manager,
                    AutomationEventType.STUDENT_STATUS_CHANGED,
                    schoolId,
                    schoolId,
                    {
                      studentIds: savedStudents.map((student) => student.id),
                      reason: 'bulk_import',
                    },
                  );
                }
                return savedStudents;
              });
          }),
        ),
      )
      .then((savedStudents) => ({
        imported: savedStudents.length,
        failed,
        students: savedStudents,
      }));
  };

  linkParent = (studentId: string, parentUserId: string, schoolId: string) => {
    return this.getStudentById(studentId, schoolId).then((student) =>
      this.usersService.findById(parentUserId).then((parentUser) => {
        if (!parentUser) throw new NotFoundException('Parent user not found');
        if (parentUser.role !== UserRole.PARENT) {
          throw new BadRequestException(
            'Only users with a parent role can be linked',
          );
        }
        if (parentUser.schoolId !== schoolId) {
          throw new ForbiddenException('Parent user is outside your school');
        }
        const record = this.studentParentsRepository.create({
          studentId: student.id,
          parentId: parentUser.id,
        });
        return this.studentParentsRepository.save(record).then(async () => {
          await this.emitAutomationEvent(
            this.studentParentsRepository.manager,
            AutomationEventType.GUARDIAN_RELATIONSHIP_ADDED,
            schoolId,
            student.id,
            { studentIds: [student.id], guardianIds: [parentUser.id] },
          );
          return this.getStudentById(studentId, schoolId);
        });
      }),
    );
  };

  unlinkParent = (
    studentId: string,
    parentUserId: string,
    schoolId: string,
  ) => {
    return this.getStudentById(studentId, schoolId).then(() =>
      this.usersService.findById(parentUserId).then((parentUser) => {
        if (!parentUser || parentUser.schoolId !== schoolId) {
          throw new ForbiddenException('Parent user is outside your school');
        }
        return this.studentParentsRepository
          .findOne({ where: { studentId, parentId: parentUserId } })
          .then((record) => {
            if (!record) {
              throw new NotFoundException('Parent link not found');
            }
            return this.studentParentsRepository
              .remove(record)
              .then(async () => {
                await this.emitAutomationEvent(
                  this.studentParentsRepository.manager,
                  AutomationEventType.GUARDIAN_RELATIONSHIP_REMOVED,
                  schoolId,
                  studentId,
                  { studentIds: [studentId], guardianIds: [parentUserId] },
                );
                return true;
              });
          });
      }),
    );
  };

  getStudentsByParent(parentUserId: string, schoolId?: string) {
    return this.studentParentsRepository
      .find({
        where: { parentId: parentUserId },
        relations: [
          'student',
          'student.currentClass',
          'student.currentClass.classTeacher',
        ],
      })
      .then((records) =>
        records
          .map((r) => r.student)
          .filter(
            (s) => s && !s.isArchived && (!schoolId || s.schoolId === schoolId),
          ),
      );
  }

  getStudentsByGuardian(guardianId: string, schoolId: string) {
    return this.usersService.findById(guardianId).then((guardian) => {
      if (!guardian || guardian.schoolId !== schoolId) {
        throw new ForbiddenException('Guardian is outside your school');
      }
      return this.getStudentsByParent(guardianId, schoolId);
    });
  }

  getLinkedStudentById(id: string, parentUserId: string, schoolId: string) {
    return this.studentParentsRepository
      .findOne({ where: { studentId: id, parentId: parentUserId } })
      .then((link) => {
        if (!link) throw new ForbiddenException('Student is not linked to you');
        return this.getStudentById(id, schoolId);
      });
  }

  uploadPassportPhoto = (
    studentId: string,
    imageUrl: string,
    schoolId: string,
  ) => {
    return this.getStudentById(studentId, schoolId).then(() => {
      return this.studentsRepository
        .update(studentId, {
          passportPhotoUrl: imageUrl,
        })
        .then(() => this.getStudentById(studentId, schoolId));
    });
  };

  private readonly excludedActiveStatuses = [
    StudentStatus.WITHDRAWN,
    StudentStatus.GRADUATED,
  ];

  getStudentsByClass(classId: string, schoolId: string) {
    return this.studentsRepository
      .createQueryBuilder('student')
      .leftJoinAndSelect('student.currentClass', 'currentClass')
      .where('student.currentClassId = :classId', { classId })
      .andWhere('student.schoolId = :schoolId', { schoolId })
      .andWhere('student.isArchived = false')
      .andWhere(
        '(student.status IS NULL OR student.status NOT IN (:...excludedStatuses))',
        { excludedStatuses: this.excludedActiveStatuses },
      )
      .orderBy('student.firstName', 'ASC')
      .getMany();
  }

  getStudentById(id: string, schoolId: string) {
    return this.studentsRepository
      .findOne({
        where: { id, schoolId },
        relations: ['currentClass', 'admissionClass'],
      })
      .then((student) => {
        if (!student) throw new NotFoundException('Student not found');
        return student;
      });
  }

  searchStudents = (
    query: string,
    schoolId?: string,
    classIds?: string[],
    limit: number = 5,
  ) => {
    if (classIds && classIds.length === 0) return Promise.resolve([]);

    const normalizedQuery = query?.trim();
    if (!normalizedQuery) return Promise.resolve([]);

    const builder = this.studentsRepository
      .createQueryBuilder('student')
      .leftJoinAndSelect('student.currentClass', 'currentClass')
      .where('student.isArchived = :isArchived', { isArchived: false })
      .andWhere(
        '(student.status IS NULL OR student.status NOT IN (:...excludedStatuses))',
        { excludedStatuses: this.excludedActiveStatuses },
      );

    if (schoolId) {
      builder.andWhere('student.schoolId = :schoolId', { schoolId });
    }

    if (classIds && classIds.length > 0) {
      builder.andWhere('student.currentClassId IN (:...classIds)', {
        classIds,
      });
    }

    builder.andWhere(
      "(student.firstName ILIKE :q OR student.lastName ILIKE :q OR student.admissionNumber ILIKE :q OR CONCAT(student.firstName, ' ', student.lastName) ILIKE :q)",
      { q: `%${normalizedQuery}%` },
    );

    return builder
      .orderBy('student.firstName', 'ASC')
      .addOrderBy('student.lastName', 'ASC')
      .take(limit)
      .getMany();
  };

  searchStudentsForTeacher = (
    query: string,
    teacherId: string,
    schoolId: string,
    limit: number = 5,
    role?: UserRole,
  ) =>
    this.classesService
      .getTeacherClassIds(teacherId, schoolId, role)
      .then((classIds) =>
        this.searchStudents(query, schoolId, classIds, limit),
      );

  getTeacherClassIds = (teacherId: string, schoolId: string, role?: UserRole) =>
    this.classesService.getTeacherClassIds(teacherId, schoolId, role);

  getPaginatedStudents = async (
    schoolId: string,
    options: {
      page: number;
      limit: number;
      query?: string;
      classId?: string;
      gender?: Gender;
      status?: StudentStatus;
      archived?: boolean;
      classIds?: string[];
    },
  ) => {
    const page = options.page || 1;
    const limit = options.limit || 50;
    const query = options.query?.trim();
    const builder = this.studentsRepository
      .createQueryBuilder('student')
      .leftJoinAndSelect('student.currentClass', 'currentClass')
      .where('student.schoolId = :schoolId', { schoolId });

    if (options.archived) {
      builder.andWhere(
        '(student.isArchived = true OR student.status IN (:...excludedStatuses))',
        { excludedStatuses: this.excludedActiveStatuses },
      );
    } else {
      builder.andWhere(
        '(student.isArchived = false AND (student.status IS NULL OR student.status NOT IN (:...excludedStatuses)))',
        { excludedStatuses: this.excludedActiveStatuses },
      );
    }

    if (options.classIds) {
      if (options.classIds.length === 0) {
        return { items: [], total: 0, page, totalPages: 0, hasMore: false };
      }
      builder.andWhere('student.currentClassId IN (:...classIds)', {
        classIds: options.classIds,
      });
    }
    if (options.classId) {
      builder.andWhere('student.currentClassId = :classId', {
        classId: options.classId,
      });
    }
    if (options.gender) {
      builder.andWhere('student.gender = :gender', { gender: options.gender });
    }
    if (options.status) {
      builder.andWhere('student.status = :status', { status: options.status });
    }
    if (query) {
      builder.andWhere(
        '(student.firstName ILIKE :query OR student.lastName ILIKE :query OR student.admissionNumber ILIKE :query)',
        { query: `%${query}%` },
      );
    }

    const [items, total] = await builder
      .orderBy('student.firstName', 'ASC')
      .addOrderBy('student.lastName', 'ASC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const totalPages = Math.ceil(total / limit);
    return { items, total, page, totalPages, hasMore: page < totalPages };
  };

  getStudentStatistics = async (
    schoolId: string,
    options: {
      query?: string;
      classId?: string;
      archived?: boolean;
      classIds?: string[];
    },
  ) => {
    const builder = this.studentsRepository
      .createQueryBuilder('student')
      .where('student.schoolId = :schoolId', { schoolId });

    if (options.archived) {
      builder.andWhere(
        '(student.isArchived = true OR student.status IN (:...excludedStatuses))',
        { excludedStatuses: this.excludedActiveStatuses },
      );
    } else {
      builder.andWhere(
        '(student.isArchived = false AND (student.status IS NULL OR student.status NOT IN (:...excludedStatuses)))',
        { excludedStatuses: this.excludedActiveStatuses },
      );
    }

    if (options.classIds) {
      if (options.classIds.length === 0) {
        return { total: 0, male: 0, female: 0, active: 0 };
      }
      builder.andWhere('student.currentClassId IN (:...classIds)', {
        classIds: options.classIds,
      });
    }
    if (options.classId) {
      builder.andWhere('student.currentClassId = :classId', {
        classId: options.classId,
      });
    }
    if (options.query?.trim()) {
      builder.andWhere(
        '(student.firstName ILIKE :query OR student.lastName ILIKE :query OR student.admissionNumber ILIKE :query)',
        { query: `%${options.query.trim()}%` },
      );
    }

    const count = (
      condition: string,
      parameters: Record<string, string> = {},
    ) => builder.clone().andWhere(condition, parameters).getCount();

    const [total, male, female, active] = await Promise.all([
      builder.getCount(),
      count('student.gender = :male', { male: Gender.MALE }),
      count('student.gender = :female', { female: Gender.FEMALE }),
      count('(student.status = :activeStatus OR student.status IS NULL)', {
        activeStatus: StudentStatus.ACTIVE,
      }),
    ]);

    return { total, male, female, active };
  };

  promoteStudents = (
    input: PromoteStudentsInput,
    schoolId: string,
  ): Promise<PromotionResult> => {
    const { fromClassId, toClassId, studentIds, archiveGraduated } = input;

    if (!studentIds || studentIds.length === 0) {
      return Promise.resolve({ promoted: 0, archived: 0 });
    }

    return this.studentsRepository
      .find({
        where: studentIds.map((id) => ({
          id,
          currentClassId: fromClassId,
          schoolId,
          isArchived: false,
        })),
      })
      .then((foundStudents) => {
        const students = foundStudents.filter(
          (s) =>
            !s.isArchived && !this.excludedActiveStatuses.includes(s.status),
        );
        if (students.length === 0) {
          return { promoted: 0, archived: 0 };
        }

        const ids = students.map((s) => s.id);

        if (archiveGraduated) {
          return this.studentsRepository
            .update(ids, { isArchived: true, status: StudentStatus.GRADUATED })
            .then(async () => {
              await this.emitAutomationEvent(
                this.studentsRepository.manager,
                AutomationEventType.STUDENT_STATUS_CHANGED,
                schoolId,
                fromClassId,
                {
                  studentIds: ids,
                  status: StudentStatus.GRADUATED,
                  reason: 'promotion_archive',
                },
              );
              return { promoted: 0, archived: students.length };
            });
        }

        if (!toClassId) {
          throw new BadRequestException(
            'Destination class (toClassId) is required when promoting students',
          );
        }

        return this.studentsRepository
          .update(ids, { currentClassId: toClassId })
          .then(async () => {
            await this.emitAutomationEvent(
              this.studentsRepository.manager,
              AutomationEventType.STUDENT_CLASS_CHANGED,
              schoolId,
              toClassId,
              {
                studentIds: ids,
                fromClassId,
                toClassId,
              },
            );
            return { promoted: students.length, archived: 0 };
          });
      });
  };

  getArchivedStudents = (schoolId: string) => {
    return this.studentsRepository
      .createQueryBuilder('student')
      .leftJoinAndSelect('student.currentClass', 'currentClass')
      .where('student.schoolId = :schoolId', { schoolId })
      .andWhere(
        '(student.isArchived = true OR student.status IN (:...excludedStatuses))',
        { excludedStatuses: this.excludedActiveStatuses },
      )
      .orderBy('student.firstName', 'ASC')
      .getMany();
  };
}
