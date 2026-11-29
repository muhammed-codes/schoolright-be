import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  FindOptionsWhere,
  In,
  Not,
  DataSource,
  IsNull,
} from 'typeorm';
import { Room } from '../entities/room.entity';
import { SchoolDay } from '../entities/school-day.entity';
import { Period } from '../entities/period.entity';
import { NonTeachingSlot } from '../entities/non-teaching-slot.entity';
import { TeacherAvailability } from '../entities/teacher-availability.entity';
import { TimetableEntry } from '../entities/timetable-entry.entity';
import { TimetablePublication } from '../entities/timetable-publication.entity';
import { User } from '../../users/entities/user.entity';
import { ClassEntity } from '../../classes/entities/class.entity';
import { Subject } from '../../subjects/entities/subject.entity';
import { ClassSubject } from '../../classes/entities/class-subject.entity';
import { Student } from '../../students/entities/student.entity';
import { StudentParent } from '../../students/entities/student-parent.entity';
import { Term } from '../../terms/entities/term.entity';
import { School } from '../../schools/entities/school.entity';
import { UserRole } from '../../common/enums/role.enum';
import { TermStatus } from '../../common/enums/term-status.enum';
import {
  AvailabilitySource,
  ApprovalStatus,
  ConflictSeverity,
  TimetableExportView,
} from '../enums/timetable.enums';
import {
  CreateRoomInput,
  UpdateRoomInput,
  UpdateSchoolDayInput,
  CreatePeriodInput,
  UpdatePeriodInput,
  ReorderPeriodItem,
  CreateNonTeachingSlotInput,
  UpdateNonTeachingSlotInput,
  AssignClassSubjectInput,
  UpdateClassSubjectAssignmentInput,
  SubmitTeacherAvailabilityInput,
  AdminSetTeacherAvailabilityInput,
  ReviewTeacherAvailabilityInput,
  CreateTimetableEntryInput,
  UpdateTimetableEntryInput,
  CopyDayLayoutInput,
  CloneClassTimetableInput,
  UpdateTeacherWorkloadInput,
  UpdateTeachersWorkloadInput,
  ExportTimetablePdfInput,
  PreviewSchoolDayScheduleInput,
  GenerateSchoolDayScheduleInput,
} from '../dto/timetable-inputs.dto';
import {
  TimetableMutationResult,
  TeacherTimetableResult,
  ChildTimetableResult,
  TimetablePdfResult,
  SchoolDaySchedulePreviewResult,
  SchoolDayScheduleGenerationResult,
} from '../dto/timetable-results.dto';
import { ConflictValidatorService } from './conflict-validator.service';
import {
  ScheduleGeneratorService,
  GenerateScheduleInput,
} from './schedule-generator.service';
import {
  renderTimetableHtml,
  TimetablePdfRenderData,
} from '../templates/timetable-pdf.template';

@Injectable()
export class TimetableService implements OnModuleInit {
  constructor(
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
    @InjectRepository(SchoolDay)
    private readonly schoolDayRepo: Repository<SchoolDay>,
    @InjectRepository(Period)
    private readonly periodRepo: Repository<Period>,
    @InjectRepository(NonTeachingSlot)
    private readonly nonTeachingSlotRepo: Repository<NonTeachingSlot>,
    @InjectRepository(TeacherAvailability)
    private readonly availabilityRepo: Repository<TeacherAvailability>,
    @InjectRepository(TimetableEntry)
    private readonly entryRepo: Repository<TimetableEntry>,
    @InjectRepository(TimetablePublication)
    private readonly publicationRepo: Repository<TimetablePublication>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(ClassEntity)
    private readonly classRepo: Repository<ClassEntity>,
    @InjectRepository(Subject)
    private readonly subjectRepo: Repository<Subject>,
    @InjectRepository(ClassSubject)
    private readonly classSubjectRepo: Repository<ClassSubject>,
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    @InjectRepository(StudentParent)
    private readonly studentParentRepo: Repository<StudentParent>,
    @InjectRepository(Term)
    private readonly termRepo: Repository<Term>,
    @InjectRepository(School)
    private readonly schoolRepo: Repository<School>,
    private readonly conflictValidator: ConflictValidatorService,
    private readonly dataSource: DataSource,
    private readonly scheduleGenerator: ScheduleGeneratorService,
  ) {}

  async onModuleInit() {
    await this.ensureTableColumns();
  }

  private async validateScheduleScope(
    input: PreviewSchoolDayScheduleInput,
    schoolId: string,
  ): Promise<void> {
    if (
      input.dayOfWeeks.some(
        (day) => !Number.isInteger(day) || day < 1 || day > 7,
      )
    ) {
      throw new BadRequestException(
        'Please select valid days from Monday to Sunday.',
      );
    }

    const uniqueClassIds = new Set(input.classIds || []);
    if (uniqueClassIds.size !== (input.classIds || []).length) {
      throw new BadRequestException('Each class can only be selected once.');
    }
    if (uniqueClassIds.size > 0) {
      const matchingClasses = await this.classRepo.count({
        where: { schoolId, id: In([...uniqueClassIds]) },
      });
      if (matchingClasses !== uniqueClassIds.size) {
        throw new BadRequestException(
          'One or more selected classes could not be found.',
        );
      }
    }
  }

  private async previewSchedule(
    input: PreviewSchoolDayScheduleInput,
    schoolId: string,
  ): Promise<SchoolDaySchedulePreviewResult> {
    await this.validateScheduleScope(input, schoolId);
    const generated = this.scheduleGenerator.generate(
      input as GenerateScheduleInput,
    );
    return {
      dayOfWeeks: [...input.dayOfWeeks].sort((a, b) => a - b),
      classIds: input.classIds || [],
      unallocatedTimeAsPeriod: input.unallocatedTimeAsPeriod ?? false,
      ...generated,
      blocks: generated.blocks as any,
    };
  }

  async previewSchoolDaySchedule(
    input: PreviewSchoolDayScheduleInput,
    schoolId: string,
  ): Promise<SchoolDaySchedulePreviewResult> {
    return this.previewSchedule(input, schoolId);
  }

  async generateSchoolDaySchedule(
    input: GenerateSchoolDayScheduleInput,
    schoolId: string,
  ): Promise<SchoolDayScheduleGenerationResult> {
    const preview = await this.previewSchedule(input, schoolId);

    if (!preview.valid) {
      return {
        success: false,
        message:
          'The schedule configuration is invalid. No periods were generated.',
        existingPeriodCount: 0,
        existingAssignmentCount: 0,
        preview,
        createdPeriods: [],
      };
    }

    const targetDays = new Set(preview.dayOfWeeks);
    const targetClassIds = preview.classIds || [];

    const [allPeriods, allEntries] = await Promise.all([
      this.periodRepo.find({
        where: { schoolId, isActive: true },
      }),
      this.entryRepo.find({
        where: { schoolId },
      }),
    ]);

    const conflictingPeriods = allPeriods.filter((p) => {
      if (p.dayOfWeek && !targetDays.has(p.dayOfWeek)) return false;
      const pClassIds = p.classIds || [];
      if (
        targetClassIds.length > 0 &&
        pClassIds.length > 0 &&
        !pClassIds.some((cId) => targetClassIds.includes(cId))
      ) {
        return false;
      }
      return true;
    });

    const conflictingEntries = allEntries.filter((e) => {
      if (!targetDays.has(e.dayOfWeek)) return false;
      if (targetClassIds.length > 0 && !targetClassIds.includes(e.classId)) {
        return false;
      }
      return true;
    });

    const existingPeriodCount = conflictingPeriods.length;
    const existingAssignmentCount = conflictingEntries.length;

    if (existingPeriodCount > 0 || existingAssignmentCount > 0) {
      return {
        success: false,
        message:
          existingAssignmentCount > 0
            ? 'Existing timetable assignments were found for the selected day(s). Generation was stopped to protect them.'
            : 'Existing timetable periods were found for the selected day(s). Generation was stopped to avoid duplicate schedules.',
        existingPeriodCount,
        existingAssignmentCount,
        preview,
        createdPeriods: [],
      };
    }

    const createdPeriods = await this.dataSource.transaction(
      async (manager) => {
        const periodRepo = manager.getRepository(Period);
        const entities = preview.dayOfWeeks.flatMap((dayOfWeek) =>
          preview.blocks.map((block) =>
            periodRepo.create({
              schoolId,
              name: block.name,
              startTime: block.startTime,
              endTime: block.endTime,
              orderIndex: block.order,
              isActive: true,
              dayOfWeek,
              slotType: block.type as any,
              classIds: preview.classIds,
            }),
          ),
        );
        return periodRepo.save(entities);
      },
    );

    return {
      success: true,
      message: `Generated ${preview.teachingPeriodCount} teaching periods and ${preview.blocks.length - preview.teachingPeriodCount} non-teaching blocks.`,
      existingPeriodCount,
      existingAssignmentCount,
      preview,
      createdPeriods,
    };
  }

  private hasEnsuredColumns = false;
  private async ensureTableColumns(): Promise<void> {
    if (this.hasEnsuredColumns) return;
    try {
      await this.schoolDayRepo.query(`
        ALTER TABLE "school_days" ADD COLUMN IF NOT EXISTS "openingTime" varchar NOT NULL DEFAULT '08:00';
        ALTER TABLE "school_days" ADD COLUMN IF NOT EXISTS "closingTime" varchar NOT NULL DEFAULT '15:00';
        ALTER TABLE "periods" ADD COLUMN IF NOT EXISTS "dayOfWeek" int NULL;
        ALTER TABLE "periods" ADD COLUMN IF NOT EXISTS "slotType" varchar NOT NULL DEFAULT 'TEACHING';
        ALTER TABLE "periods" ADD COLUMN IF NOT EXISTS "classIds" uuid[] NOT NULL DEFAULT '{}';
        ALTER TABLE "periods" ADD COLUMN IF NOT EXISTS "teacherIds" uuid[] NOT NULL DEFAULT '{}';
        ALTER TABLE "non_teaching_slots" ADD COLUMN IF NOT EXISTS "teacherIds" uuid[] NOT NULL DEFAULT '{}';
        ALTER TABLE "class_subjects" ADD COLUMN IF NOT EXISTS "teacherIds" uuid[] NOT NULL DEFAULT '{}';
        ALTER TABLE "timetable_entries" ADD COLUMN IF NOT EXISTS "useClassTeacher" boolean NOT NULL DEFAULT false;
        ALTER TABLE "timetable_entries" ADD COLUMN IF NOT EXISTS "teacherIds" uuid[] NOT NULL DEFAULT '{}';
        UPDATE "periods" SET "isActive" = true WHERE "isActive" IS NULL;
        UPDATE "periods" SET "slotType" = 'TEACHING' WHERE "slotType" IS NULL;
        UPDATE "periods" SET "classIds" = '{}' WHERE "classIds" IS NULL;
        UPDATE "periods" SET "teacherIds" = '{}' WHERE "teacherIds" IS NULL;
        UPDATE "non_teaching_slots" SET "teacherIds" = '{}' WHERE "teacherIds" IS NULL;
        UPDATE "class_subjects" SET "teacherIds" = '{}' WHERE "teacherIds" IS NULL;
        UPDATE "timetable_entries" SET "useClassTeacher" = false WHERE "useClassTeacher" IS NULL;
        UPDATE "timetable_entries" SET "teacherIds" = '{}' WHERE "teacherIds" IS NULL;
        ALTER TABLE "periods" ALTER COLUMN "isActive" SET DEFAULT true;
        ALTER TABLE "periods" ALTER COLUMN "isActive" SET NOT NULL;
        ALTER TABLE "rooms" ALTER COLUMN "capacity" DROP NOT NULL;
      `);
      this.hasEnsuredColumns = true;
    } catch (err) {
      console.warn('Could not auto-add timetable columns:', err);
    }
  }

  private async validateTeacherIds(
    teacherIds: string[] | undefined,
    schoolId: string,
  ): Promise<string[]> {
    const ids = [...new Set(teacherIds || [])];
    if (ids.length === 0) return [];
    const count = await this.userRepo.count({
      where: { schoolId, id: In(ids) },
    });
    if (count !== ids.length)
      throw new BadRequestException(
        'One or more selected staff members could not be found.',
      );
    return ids;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // ROOMS CRUD
  // ══════════════════════════════════════════════════════════════════════════
  async getRooms(schoolId: string): Promise<Room[]> {
    return this.roomRepo.find({
      where: { schoolId },
      order: { name: 'ASC' },
    });
  }

  async createRoom(input: CreateRoomInput, schoolId: string): Promise<Room> {
    const room = this.roomRepo.create({ ...input, schoolId });
    return this.roomRepo.save(room);
  }

  async updateRoom(input: UpdateRoomInput, schoolId: string): Promise<Room> {
    const room = await this.roomRepo.findOne({
      where: { id: input.id, schoolId },
    });
    if (!room) throw new NotFoundException('Room not found');
    Object.assign(room, input);
    return this.roomRepo.save(room);
  }

  async deleteRoom(id: string, schoolId: string): Promise<boolean> {
    const room = await this.roomRepo.findOne({ where: { id, schoolId } });
    if (!room) throw new NotFoundException('Room not found');
    await this.roomRepo.remove(room);
    return true;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // SCHOOL DAYS
  // ══════════════════════════════════════════════════════════════════════════
  async getSchoolDays(schoolId: string): Promise<SchoolDay[]> {
    await this.ensureTableColumns();
    const days = await this.schoolDayRepo.find({
      where: { schoolId },
      order: { orderIndex: 'ASC' },
    });
    if (days.length === 0) {
      return this.initDefaultSchoolDays(schoolId);
    }
    return days;
  }

  async initDefaultSchoolDays(schoolId: string): Promise<SchoolDay[]> {
    await this.ensureTableColumns();
    const defaultDays = [
      {
        dayOfWeek: 1,
        dayName: 'Monday',
        isTeachingDay: true,
        orderIndex: 1,
        openingTime: '08:00',
        closingTime: '15:00',
      },
      {
        dayOfWeek: 2,
        dayName: 'Tuesday',
        isTeachingDay: true,
        orderIndex: 2,
        openingTime: '08:00',
        closingTime: '15:00',
      },
      {
        dayOfWeek: 3,
        dayName: 'Wednesday',
        isTeachingDay: true,
        orderIndex: 3,
        openingTime: '08:00',
        closingTime: '15:00',
      },
      {
        dayOfWeek: 4,
        dayName: 'Thursday',
        isTeachingDay: true,
        orderIndex: 4,
        openingTime: '08:00',
        closingTime: '15:00',
      },
      {
        dayOfWeek: 5,
        dayName: 'Friday',
        isTeachingDay: true,
        orderIndex: 5,
        openingTime: '08:00',
        closingTime: '15:00',
      },
      {
        dayOfWeek: 6,
        dayName: 'Saturday',
        isTeachingDay: false,
        orderIndex: 6,
        openingTime: '08:00',
        closingTime: '13:00',
      },
      {
        dayOfWeek: 7,
        dayName: 'Sunday',
        isTeachingDay: false,
        orderIndex: 7,
        openingTime: '08:00',
        closingTime: '13:00',
      },
    ];

    const entities = defaultDays.map((d) =>
      this.schoolDayRepo.create({ ...d, schoolId }),
    );
    return this.schoolDayRepo.save(entities);
  }

  async updateSchoolDay(
    input: UpdateSchoolDayInput,
    schoolId: string,
  ): Promise<SchoolDay> {
    const day = await this.schoolDayRepo.findOne({
      where: { id: input.id, schoolId },
    });
    if (!day) throw new NotFoundException('School day not found');
    day.isTeachingDay = input.isTeachingDay;
    if (input.dayName) day.dayName = input.dayName;
    if (input.openingTime) day.openingTime = input.openingTime;
    if (input.closingTime) day.closingTime = input.closingTime;
    return this.schoolDayRepo.save(day);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PERIODS
  // ══════════════════════════════════════════════════════════════════════════
  private async validatePeriodTime(
    schoolId: string,
    startTime: string,
    endTime: string,
    dayOfWeek?: number | null,
    excludePeriodId?: string,
    classIds: string[] = [],
  ): Promise<void> {
    if (startTime >= endTime) {
      throw new BadRequestException(
        'The start time must be before the end time.',
      );
    }

    // 1. Check against school operating hours
    const days = await this.getSchoolDays(schoolId);
    const activeDays = days.filter((d) => d.isTeachingDay);
    const targetDays = dayOfWeek
      ? activeDays.filter((d) => d.dayOfWeek === dayOfWeek)
      : activeDays;

    for (const day of targetDays) {
      const open = day.openingTime || '08:00';
      const close = day.closingTime || '15:00';
      if (startTime < open || endTime > close) {
        throw new BadRequestException(
          `Period time (${startTime} – ${endTime}) must be between school opening (${open}) and closing (${close}) time for ${day.dayName}.`,
        );
      }
    }

    // 2. Check overlap with existing periods for that day
    const allPeriods = await this.periodRepo.find({
      where: { schoolId, isActive: true },
    });

    const candidatePeriods = allPeriods.filter((p) => {
      if (excludePeriodId && p.id === excludePeriodId) return false;
      if (dayOfWeek && p.dayOfWeek && p.dayOfWeek !== dayOfWeek) return false;
      const existingClassIds = p.classIds || [];
      return (
        existingClassIds.length === 0 ||
        classIds.length === 0 ||
        existingClassIds.some((classId) => classIds.includes(classId))
      );
    });

    for (const p of candidatePeriods) {
      // Overlap condition: startTime < p.endTime && endTime > p.startTime
      if (startTime < p.endTime && endTime > p.startTime) {
        throw new BadRequestException(
          `The time frame is already chosen for this day (${p.name}: ${p.startTime} – ${p.endTime}).`,
        );
      }
    }
  }

  async getPeriods(schoolId: string): Promise<Period[]> {
    await this.ensureTableColumns();
    const periods = await this.periodRepo.find({
      where: { schoolId },
      order: { orderIndex: 'ASC', createdAt: 'ASC' },
    });

    // Prune exact duplicates for the same day and timeslot
    const seenExactKeys = new Set<string>();
    const toDeleteIds: string[] = [];
    const uniquePeriods: Period[] = [];

    for (const period of periods) {
      const classKey = [...(period.classIds || [])].sort().join(',');
      const exactKey = `${period.name}_${period.startTime}_${period.endTime}_${period.dayOfWeek ?? 'ALL'}_${classKey}_${period.slotType || 'TEACHING'}`;
      if (seenExactKeys.has(exactKey)) {
        toDeleteIds.push(period.id);
      } else {
        seenExactKeys.add(exactKey);
        uniquePeriods.push(period);
      }
    }

    if (toDeleteIds.length > 0) {
      this.periodRepo.delete(toDeleteIds).catch((err) => {
        console.warn('Failed to prune duplicate period rows from DB:', err);
      });
    }

    const groups = new Map<string, Period[]>();
    for (const period of uniquePeriods) {
      const key = JSON.stringify([
        period.name,
        period.startTime,
        period.endTime,
        period.orderIndex,
        period.slotType || 'TEACHING',
        [...(period.classIds || [])].sort(),
      ]);
      const group = groups.get(key) || [];
      group.push(period);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const dayOfWeeks = group
        .filter(
          (period) =>
            period.dayOfWeek !== null && period.dayOfWeek !== undefined,
        )
        .map((period) => period.dayOfWeek as number)
        .sort((a, b) => a - b);
      const groupedIds = group.map((period) => period.id);
      for (const period of group) {
        period.dayOfWeeks = dayOfWeeks;
        period.groupedIds = groupedIds;
      }
    }
    return uniquePeriods;
  }

  async initDefaultPeriods(schoolId: string): Promise<Period[]> {
    await this.ensureTableColumns();
    const defaultSlots = [
      { name: 'Period 1', startTime: '08:00', endTime: '08:45', orderIndex: 1 },
      { name: 'Period 2', startTime: '08:45', endTime: '09:30', orderIndex: 2 },
      { name: 'Period 3', startTime: '09:30', endTime: '10:15', orderIndex: 3 },
      { name: 'Period 4', startTime: '10:45', endTime: '11:30', orderIndex: 4 },
      { name: 'Period 5', startTime: '11:30', endTime: '12:15', orderIndex: 5 },
      { name: 'Period 6', startTime: '13:00', endTime: '13:45', orderIndex: 6 },
      { name: 'Period 7', startTime: '13:45', endTime: '14:30', orderIndex: 7 },
    ];

    const entities = defaultSlots.map((p) =>
      this.periodRepo.create({ ...p, schoolId, isActive: true }),
    );
    return this.periodRepo.save(entities);
  }

  async createPeriod(
    input: CreatePeriodInput,
    schoolId: string,
  ): Promise<Period> {
    await this.ensureTableColumns();
    if (input.classIds?.length) {
      const classCount = await this.classRepo.count({
        where: { schoolId, id: In(input.classIds) },
      });
      if (classCount !== new Set(input.classIds).size) {
        throw new BadRequestException(
          'One or more selected classes are invalid.',
        );
      }
    }
    const teacherIds = await this.validateTeacherIds(
      input.teacherIds,
      schoolId,
    );
    await this.validatePeriodTime(
      schoolId,
      input.startTime,
      input.endTime,
      input.dayOfWeek,
      undefined,
      input.classIds || [],
    );

    const period = this.periodRepo.create({
      ...input,
      classIds: input.classIds || [],
      teacherIds,
      schoolId,
      isActive: true,
    });
    return this.periodRepo.save(period);
  }

  async updatePeriod(
    input: UpdatePeriodInput,
    schoolId: string,
  ): Promise<Period> {
    const period = await this.periodRepo.findOne({
      where: { id: input.id, schoolId },
    });
    if (!period) throw new NotFoundException('Period not found');

    // Older period rows may predate the non-null GraphQL fields.
    period.isActive = period.isActive ?? true;
    period.slotType = period.slotType ?? ('TEACHING' as any);
    period.classIds = period.classIds ?? [];
    period.teacherIds = period.teacherIds ?? [];

    const newStart = input.startTime ?? period.startTime;
    const newEnd = input.endTime ?? period.endTime;
    const newDay =
      input.dayOfWeek !== undefined ? input.dayOfWeek : period.dayOfWeek;
    const newClassIds = input.classIds ?? period.classIds ?? [];
    const newTeacherIds =
      input.teacherIds !== undefined
        ? await this.validateTeacherIds(input.teacherIds, schoolId)
        : period.teacherIds;
    if (input.classIds?.length) {
      const classCount = await this.classRepo.count({
        where: { schoolId, id: In(input.classIds) },
      });
      if (classCount !== new Set(input.classIds).size) {
        throw new BadRequestException(
          'One or more selected classes are invalid.',
        );
      }
    }

    await this.validatePeriodTime(
      schoolId,
      newStart,
      newEnd,
      newDay,
      period.id,
      newClassIds,
    );

    // Do not assign GraphQL's undefined optional fields: doing so can overwrite
    // legacy defaults such as isActive and make GraphQL return null.
    const updates = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined),
    );
    Object.assign(period, updates);
    period.isActive = period.isActive ?? true;
    period.slotType = period.slotType ?? ('TEACHING' as any);
    period.classIds = period.classIds ?? [];
    period.teacherIds = newTeacherIds ?? [];
    return this.periodRepo.save(period);
  }

  async deletePeriod(
    id: string,
    schoolId: string,
    deleteGroup = true,
  ): Promise<boolean> {
    const period = await this.periodRepo.findOne({ where: { id, schoolId } });
    if (!period) throw new NotFoundException('Period not found');
    if (!deleteGroup) {
      await this.periodRepo.remove(period);
      return true;
    }
    const candidates = await this.periodRepo.find({ where: { schoolId } });
    const classIds = [...(period.classIds || [])].sort();
    const matchingPeriods = candidates.filter(
      (candidate) =>
        candidate.name === period.name &&
        candidate.startTime === period.startTime &&
        candidate.endTime === period.endTime &&
        candidate.orderIndex === period.orderIndex &&
        (candidate.slotType || 'TEACHING') ===
          (period.slotType || 'TEACHING') &&
        JSON.stringify([...(candidate.classIds || [])].sort()) ===
          JSON.stringify(classIds),
    );
    await this.periodRepo.remove(matchingPeriods);
    return true;
  }

  async reorderPeriods(
    items: ReorderPeriodItem[],
    schoolId: string,
  ): Promise<Period[]> {
    for (const item of items) {
      await this.periodRepo.update(
        { id: item.id, schoolId },
        { orderIndex: item.orderIndex },
      );
    }
    return this.getPeriods(schoolId);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // NON-TEACHING SLOTS (BREAKS, ASSEMBLY)
  // ══════════════════════════════════════════════════════════════════════════
  async getNonTeachingSlots(schoolId: string): Promise<NonTeachingSlot[]> {
    return this.nonTeachingSlotRepo.find({
      where: { schoolId },
      relations: ['period'],
      order: { createdAt: 'ASC' },
    });
  }

  async createNonTeachingSlot(
    input: CreateNonTeachingSlotInput,
    schoolId: string,
  ): Promise<NonTeachingSlot> {
    const slot = this.nonTeachingSlotRepo.create({
      ...input,
      teacherIds: await this.validateTeacherIds(input.teacherIds, schoolId),
      schoolId,
    });
    return this.nonTeachingSlotRepo.save(slot);
  }

  async updateNonTeachingSlot(
    input: UpdateNonTeachingSlotInput,
    schoolId: string,
  ): Promise<NonTeachingSlot> {
    const slot = await this.nonTeachingSlotRepo.findOne({
      where: { id: input.id, schoolId },
    });
    if (!slot) throw new NotFoundException('Slot not found');
    if (input.teacherIds !== undefined) {
      input.teacherIds = await this.validateTeacherIds(
        input.teacherIds,
        schoolId,
      );
    }
    Object.assign(slot, input);
    return this.nonTeachingSlotRepo.save(slot);
  }

  async deleteNonTeachingSlot(id: string, schoolId: string): Promise<boolean> {
    const slot = await this.nonTeachingSlotRepo.findOne({
      where: { id, schoolId },
    });
    if (!slot) throw new NotFoundException('Slot not found');
    await this.nonTeachingSlotRepo.remove(slot);
    return true;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // CLASS - SUBJECT - TEACHER ASSIGNMENTS
  // ══════════════════════════════════════════════════════════════════════════
  async getClassSubjectAssignments(
    classId: string,
    schoolId: string,
  ): Promise<ClassSubject[]> {
    const schoolClass = await this.classRepo.findOne({
      where: { id: classId, schoolId },
    });
    if (!schoolClass) throw new NotFoundException('Class not found');

    const assignments = await this.classSubjectRepo.find({
      where: { classId },
      relations: ['classEntity', 'subject', 'subjectTeacher'],
      order: { createdAt: 'ASC' },
    });

    const withoutSchoolId = assignments.filter((a) => !a.schoolId);
    if (withoutSchoolId.length > 0) {
      await this.classSubjectRepo.update(
        { classId, schoolId: IsNull() },
        { schoolId },
      );
    }

    return assignments;
  }

  async assignClassSubject(
    input: AssignClassSubjectInput,
    schoolId: string,
  ): Promise<ClassSubject> {
    const [schoolClass, subject] = await Promise.all([
      this.classRepo.findOne({ where: { id: input.classId, schoolId } }),
      this.subjectRepo.findOne({ where: { id: input.subjectId, schoolId } }),
    ]);
    if (!schoolClass || !subject) {
      throw new NotFoundException('Class or subject not found');
    }

    if (input.teacherId) {
      const teacher = await this.userRepo.findOne({
        where: { id: input.teacherId, schoolId },
      });
      if (!teacher) throw new NotFoundException('Teacher not found');
    }
    const teacherIds = await this.validateTeacherIds(
      input.teacherIds?.length
        ? input.teacherIds
        : input.teacherId
          ? [input.teacherId]
          : [],
      schoolId,
    );

    let mapping = await this.classSubjectRepo.findOne({
      where: { classId: input.classId, subjectId: input.subjectId },
    });

    if (mapping) {
      mapping.subjectTeacherId = input.teacherId || mapping.subjectTeacherId;
      mapping.teacherIds = teacherIds.length
        ? teacherIds
        : mapping.teacherIds || [];
      mapping.isDoublePeriod = input.isDoublePeriod;
      mapping.periodsPerWeek = input.periodsPerWeek;
      mapping.schoolId = schoolId;
    } else {
      mapping = this.classSubjectRepo.create({
        classId: input.classId,
        subjectId: input.subjectId,
        subjectTeacherId: input.teacherId,
        teacherIds,
        isDoublePeriod: input.isDoublePeriod,
        periodsPerWeek: input.periodsPerWeek,
        schoolId,
      });
    }

    const saved = await this.classSubjectRepo.save(mapping);
    const loaded = await this.classSubjectRepo.findOne({
      where: { id: saved.id },
      relations: ['classEntity', 'subject', 'subjectTeacher'],
    });
    return loaded || saved;
  }

  async updateClassSubjectAssignment(
    input: UpdateClassSubjectAssignmentInput,
    schoolId: string,
  ): Promise<ClassSubject> {
    const mapping = await this.classSubjectRepo.findOne({
      where: { id: input.id, schoolId },
    });
    if (!mapping) throw new NotFoundException('Assignment not found');

    if (input.teacherId !== undefined) {
      if (input.teacherId) {
        const teacher = await this.userRepo.findOne({
          where: { id: input.teacherId, schoolId },
        });
        if (!teacher) throw new NotFoundException('Teacher not found');
      }
      mapping.subjectTeacherId = input.teacherId || '';
    }
    if (input.teacherIds !== undefined) {
      mapping.teacherIds = await this.validateTeacherIds(
        input.teacherIds,
        schoolId,
      );
      mapping.subjectTeacherId = mapping.teacherIds[0] || '';
    }
    mapping.teacherIds = mapping.teacherIds || [];
    if (input.isDoublePeriod !== undefined) {
      mapping.isDoublePeriod = input.isDoublePeriod;
    }
    if (input.periodsPerWeek !== undefined) {
      mapping.periodsPerWeek = input.periodsPerWeek;
    }

    await this.classSubjectRepo.save(mapping);
    const loaded = await this.classSubjectRepo.findOne({
      where: { id: mapping.id },
      relations: ['classEntity', 'subject', 'subjectTeacher'],
    });
    return loaded || mapping;
  }

  async removeClassSubjectAssignment(
    id: string,
    schoolId: string,
  ): Promise<boolean> {
    const mapping = await this.classSubjectRepo.findOne({
      where: { id, schoolId },
    });
    if (!mapping) throw new NotFoundException('Assignment not found');
    await this.classSubjectRepo.remove(mapping);
    return true;
  }

  async updateTeacherWorkload(
    input: UpdateTeacherWorkloadInput,
    schoolId: string,
  ): Promise<User> {
    const teacher = await this.userRepo.findOne({
      where: { id: input.teacherId, schoolId },
    });
    if (!teacher) throw new NotFoundException('Teacher not found');

    teacher.maxPeriodsPerDay = input.maxPeriodsPerDay;
    teacher.maxPeriodsPerWeek = input.maxPeriodsPerWeek;
    return this.userRepo.save(teacher);
  }

  async updateTeachersWorkload(
    input: UpdateTeachersWorkloadInput,
    schoolId: string,
  ): Promise<User[]> {
    let teachers: User[] = [];
    if (
      input.applyToAll ||
      !input.teacherIds ||
      input.teacherIds.length === 0
    ) {
      teachers = await this.userRepo.find({
        where: { schoolId, role: Not(UserRole.PARENT) },
      });
    } else {
      teachers = await this.userRepo.find({
        where: {
          schoolId,
          id: In(input.teacherIds),
        },
      });
    }

    if (teachers.length === 0) {
      throw new NotFoundException('No matching teachers found to update');
    }

    for (const teacher of teachers) {
      teacher.maxPeriodsPerDay = input.maxPeriodsPerDay;
      teacher.maxPeriodsPerWeek = input.maxPeriodsPerWeek;
    }

    return this.userRepo.save(teachers);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // TEACHER AVAILABILITY
  // ══════════════════════════════════════════════════════════════════════════
  async submitMyAvailability(
    teacherId: string,
    input: SubmitTeacherAvailabilityInput,
    schoolId: string,
  ): Promise<TeacherAvailability> {
    let record = await this.availabilityRepo.findOne({
      where: {
        schoolId,
        teacherId,
        dayOfWeek: input.dayOfWeek,
        periodId: input.periodId,
      },
    });

    if (record) {
      record.status = input.status;
      record.notes = input.notes || record.notes;
      record.source = AvailabilitySource.SELF_SUBMITTED;
      record.approvalStatus = ApprovalStatus.PENDING;
    } else {
      record = this.availabilityRepo.create({
        schoolId,
        teacherId,
        dayOfWeek: input.dayOfWeek,
        periodId: input.periodId,
        status: input.status,
        notes: input.notes,
        source: AvailabilitySource.SELF_SUBMITTED,
        approvalStatus: ApprovalStatus.PENDING,
      });
    }

    const saved = await this.availabilityRepo.save(record);
    const loaded = await this.availabilityRepo.findOne({
      where: { id: saved.id },
      relations: ['teacher', 'period'],
    });
    const result = loaded || saved;
    result.approvalStatus = result.approvalStatus || ApprovalStatus.PENDING;
    return result;
  }

  async adminSetTeacherAvailability(
    input: AdminSetTeacherAvailabilityInput,
    schoolId: string,
  ): Promise<TeacherAvailability> {
    let record = await this.availabilityRepo.findOne({
      where: {
        schoolId,
        teacherId: input.teacherId,
        dayOfWeek: input.dayOfWeek,
        periodId: input.periodId,
      },
    });

    const approvalStatus = input.approvalStatus || ApprovalStatus.APPROVED;

    if (record) {
      record.status = input.status;
      record.approvalStatus = approvalStatus;
      record.source = AvailabilitySource.ADMIN_SET;
      record.notes = input.notes || record.notes;
    } else {
      record = this.availabilityRepo.create({
        schoolId,
        teacherId: input.teacherId,
        dayOfWeek: input.dayOfWeek,
        periodId: input.periodId,
        status: input.status,
        approvalStatus: approvalStatus,
        source: AvailabilitySource.ADMIN_SET,
        notes: input.notes,
      });
    }

    const saved = await this.availabilityRepo.save(record);
    const loaded = await this.availabilityRepo.findOne({
      where: { id: saved.id },
      relations: ['teacher', 'period'],
    });
    const result = loaded || saved;
    result.approvalStatus = result.approvalStatus || approvalStatus;
    return result;
  }

  async reviewTeacherAvailability(
    input: ReviewTeacherAvailabilityInput,
    schoolId: string,
  ): Promise<TeacherAvailability> {
    const record = await this.availabilityRepo.findOne({
      where: { id: input.id, schoolId },
      relations: ['teacher', 'period'],
    });
    if (!record) throw new NotFoundException('Availability record not found');

    record.approvalStatus = input.approvalStatus || ApprovalStatus.PENDING;
    if (input.notes) record.notes = input.notes;

    const saved = await this.availabilityRepo.save(record);
    const loaded = await this.availabilityRepo.findOne({
      where: { id: saved.id },
      relations: ['teacher', 'period'],
    });
    const result = loaded || saved;
    result.approvalStatus =
      result.approvalStatus || input.approvalStatus || ApprovalStatus.PENDING;
    return result;
  }

  async getTeacherAvailabilities(
    schoolId: string,
    teacherId?: string,
    approvalStatus?: ApprovalStatus,
  ): Promise<TeacherAvailability[]> {
    const where: FindOptionsWhere<TeacherAvailability> = { schoolId };
    if (teacherId) where.teacherId = teacherId;
    if (approvalStatus) where.approvalStatus = approvalStatus;

    const list = await this.availabilityRepo.find({
      where,
      relations: ['teacher', 'period'],
      order: { dayOfWeek: 'ASC' },
    });
    return list.map((item) => {
      item.approvalStatus = item.approvalStatus || ApprovalStatus.PENDING;
      return item;
    });
  }

  async getMyAvailabilities(
    teacherId: string,
    schoolId: string,
  ): Promise<TeacherAvailability[]> {
    const list = await this.availabilityRepo.find({
      where: { schoolId, teacherId },
      relations: ['period'],
      order: { dayOfWeek: 'ASC' },
    });
    return list.map((item) => {
      item.approvalStatus = item.approvalStatus || ApprovalStatus.PENDING;
      return item;
    });
  }

  // ══════════════════════════════════════════════════════════════════════════
  // TIMETABLE BUILDER & CONFLICT VALIDATION
  // ══════════════════════════════════════════════════════════════════════════
  private async populateTeachersForEntries(
    entries: TimetableEntry[],
    schoolId: string,
  ): Promise<TimetableEntry[]> {
    if (entries.length === 0) return entries;

    const allTeacherIds = new Set<string>();
    entries.forEach((e) => {
      if (e.teacherId) allTeacherIds.add(e.teacherId);
      (e.teacherIds || []).forEach((tId) => allTeacherIds.add(tId));
      if (e.classEntity?.classTeacherId) {
        allTeacherIds.add(e.classEntity.classTeacherId);
      }
    });

    const teachersMap = new Map<string, User>();
    if (allTeacherIds.size > 0) {
      const users = await this.userRepo.find({
        where: { schoolId, id: In(Array.from(allTeacherIds)) },
      });
      users.forEach((u) => teachersMap.set(u.id, u));
    }

    for (const e of entries) {
      const teacherList: User[] = [];
      const seen = new Set<string>();

      // 1. If useClassTeacher is true, include the class teacher
      if (e.useClassTeacher) {
        const ctId = e.classEntity?.classTeacherId;
        const ct = ctId
          ? teachersMap.get(ctId) || e.classEntity?.classTeacher
          : null;
        if (ct && !seen.has(ct.id)) {
          seen.add(ct.id);
          teacherList.push(ct);
        }
      }

      // 2. Include all specific teacherIds
      for (const tId of e.teacherIds || []) {
        const t = teachersMap.get(tId);
        if (t && !seen.has(t.id)) {
          seen.add(t.id);
          teacherList.push(t);
        }
      }

      // 3. Fallback to e.teacher or e.teacherId if not already included
      if (e.teacherId && !seen.has(e.teacherId)) {
        const t = teachersMap.get(e.teacherId) || e.teacher;
        if (t) {
          seen.add(t.id);
          teacherList.push(t);
        }
      }

      e.teachers = teacherList;
    }

    return entries;
  }

  async getTimetableEntries(params: {
    schoolId: string;
    viewer?: { sub: string; role: UserRole };
    termId: string;
    classId?: string;
    teacherId?: string;
    roomId?: string;
  }): Promise<TimetableEntry[]> {
    const qb = this.entryRepo
      .createQueryBuilder('entry')
      .leftJoinAndSelect('entry.term', 'term')
      .leftJoinAndSelect('entry.classEntity', 'classEntity')
      .leftJoinAndSelect('classEntity.classTeacher', 'classTeacher')
      .leftJoinAndSelect('entry.subject', 'subject')
      .leftJoinAndSelect('entry.teacher', 'teacher')
      .leftJoinAndSelect('entry.room', 'room')
      .leftJoinAndSelect('entry.period', 'period')
      .where('entry.schoolId = :schoolId', { schoolId: params.schoolId })
      .andWhere('entry.termId = :termId', { termId: params.termId });

    if (params.viewer?.role === UserRole.CLASS_TEACHER) {
      qb.andWhere('classEntity.classTeacherId = :viewerId', {
        viewerId: params.viewer.sub,
      });
    } else if (params.viewer?.role === UserRole.SUBJECT_TEACHER) {
      qb.andWhere(
        'EXISTS (SELECT 1 FROM class_subjects assignment WHERE assignment."schoolId" = entry."schoolId" AND assignment."classId" = entry."classId" AND assignment."subjectId" = entry."subjectId" AND (assignment."subjectTeacherId" = :viewerId OR :viewerId = ANY(assignment."teacherIds")))',
        { viewerId: params.viewer.sub },
      );
    }

    if (params.classId) {
      qb.andWhere('entry.classId = :classId', { classId: params.classId });
    }
    if (params.teacherId) {
      qb.andWhere(
        '(entry.teacherId = :teacherId OR :teacherId = ANY(entry.teacherIds) OR (entry.useClassTeacher = true AND classEntity.classTeacherId = :teacherId))',
        { teacherId: params.teacherId },
      );
    }
    if (params.roomId) {
      qb.andWhere('entry.roomId = :roomId', { roomId: params.roomId });
    }

    qb.orderBy('entry.dayOfWeek', 'ASC');

    const entries = await qb.getMany();
    return this.populateTeachersForEntries(entries, params.schoolId);
  }

  private async markTimetableDraft(
    schoolId: string,
    termId: string,
    classId: string,
  ): Promise<void> {
    const publication = await this.publicationRepo.findOne({
      where: { schoolId, termId, classId },
    });
    if (!publication?.isPublished) return;
    publication.isPublished = false;
    publication.publishedAt = null;
    publication.publishedById = null;
    await this.publicationRepo.save(publication);
  }

  async getTimetablePublicationStatus(
    schoolId: string,
    termId: string,
    classId: string,
  ) {
    const [term, timetableClass, publication] = await Promise.all([
      this.termRepo.findOne({ where: { id: termId, schoolId } }),
      this.classRepo.findOne({ where: { id: classId, schoolId } }),
      this.publicationRepo.findOne({ where: { schoolId, termId, classId } }),
    ]);
    if (!term || !timetableClass) {
      throw new NotFoundException('Class or term not found');
    }
    return {
      termId,
      classId,
      isPublished: !!publication?.isPublished,
      publishedAt: publication?.publishedAt || null,
    };
  }

  async setTimetablePublished(
    schoolId: string,
    termId: string,
    classId: string,
    published: boolean,
    publishedById: string,
  ) {
    const [term, timetableClass] = await Promise.all([
      this.termRepo.findOne({ where: { id: termId, schoolId } }),
      this.classRepo.findOne({ where: { id: classId, schoolId } }),
    ]);
    if (!term || !timetableClass) {
      throw new NotFoundException('Class or term not found');
    }
    if (published) {
      const entryCount = await this.entryRepo.count({
        where: { schoolId, termId, classId },
      });
      if (!entryCount) {
        throw new BadRequestException('Add timetable lessons before publishing.');
      }
    }
    const publication =
      (await this.publicationRepo.findOne({ where: { schoolId, termId, classId } })) ||
      this.publicationRepo.create({ schoolId, termId, classId });
    publication.isPublished = published;
    publication.publishedAt = published ? new Date() : null;
    publication.publishedById = published ? publishedById : null;
    const saved = await this.publicationRepo.save(publication);
    return {
      termId,
      classId,
      isPublished: saved.isPublished,
      publishedAt: saved.publishedAt || null,
    };
  }

  async createTimetableEntry(
    input: CreateTimetableEntryInput,
    schoolId: string,
  ): Promise<TimetableMutationResult> {
    // 1. If double period, resolve consecutive next period
    let nextPeriod: Period | null = null;
    if (input.isDoublePeriod) {
      const allPeriods = await this.periodRepo.find({
        where: { schoolId, isActive: true },
        order: { orderIndex: 'ASC' },
      });
      const curPeriod = allPeriods.find((p) => p.id === input.periodId);
      if (!curPeriod) {
        throw new NotFoundException('Period not found');
      }
      nextPeriod =
        allPeriods.find((p) => p.orderIndex > curPeriod.orderIndex) || null;
      if (!nextPeriod) {
        throw new BadRequestException(
          'Cannot assign a double period on the last period of the day.',
        );
      }
    }

    const validatedTeacherIds = await this.validateTeacherIds(
      input.teacherIds,
      schoolId,
    );
    const useClassTeacher = !!input.useClassTeacher;
    const primaryTeacherId = validatedTeacherIds[0] || input.teacherId || null;

    // 2. Run conflict validation on primary slot
    const violations = await this.conflictValidator.validateSlot({
      schoolId,
      termId: input.termId,
      classId: input.classId,
      subjectId: input.subjectId,
      teacherId: primaryTeacherId,
      teacherIds: validatedTeacherIds,
      useClassTeacher,
      roomId: input.roomId,
      dayOfWeek: input.dayOfWeek,
      periodId: input.periodId,
      isDoublePeriod: input.isDoublePeriod,
      allowOverride: input.allowOverride,
    });

    // If double period, also validate second consecutive slot
    if (input.isDoublePeriod && nextPeriod) {
      const nextViolations = await this.conflictValidator.validateSlot({
        schoolId,
        termId: input.termId,
        classId: input.classId,
        subjectId: input.subjectId,
        teacherId: primaryTeacherId,
        teacherIds: validatedTeacherIds,
        useClassTeacher,
        roomId: input.roomId,
        dayOfWeek: input.dayOfWeek,
        periodId: nextPeriod.id,
        isDoublePeriod: true,
        allowOverride: input.allowOverride,
      });
      violations.push(...nextViolations);
    }

    const hasBlocking = violations.some(
      (v) => v.severity === ConflictSeverity.BLOCKING,
    );

    if (hasBlocking) {
      return {
        success: false,
        entry: null,
        violations,
      };
    }

    // 3. Save first slot
    const entity = this.entryRepo.create({
      schoolId,
      termId: input.termId,
      classId: input.classId,
      subjectId: input.subjectId,
      teacherId: primaryTeacherId,
      teacherIds: validatedTeacherIds,
      useClassTeacher,
      roomId: input.roomId,
      dayOfWeek: input.dayOfWeek,
      periodId: input.periodId,
      isDoublePeriod: input.isDoublePeriod,
    });

    const saved = await this.entryRepo.save(entity);

    // Save second slot so it takes 2 boxes
    if (input.isDoublePeriod && nextPeriod) {
      const secondEntity = this.entryRepo.create({
        schoolId,
        termId: input.termId,
        classId: input.classId,
        subjectId: input.subjectId,
        teacherId: primaryTeacherId,
        teacherIds: validatedTeacherIds,
        useClassTeacher,
        roomId: input.roomId,
        dayOfWeek: input.dayOfWeek,
        periodId: nextPeriod.id,
        isDoublePeriod: true,
      });
      await this.entryRepo.save(secondEntity);
    }
    await this.markTimetableDraft(schoolId, input.termId, input.classId);

    const loaded = await this.entryRepo.findOne({
      where: { id: saved.id },
      relations: [
        'term',
        'classEntity',
        'classEntity.classTeacher',
        'subject',
        'teacher',
        'room',
        'period',
      ],
    });

    if (loaded) {
      await this.populateTeachersForEntries([loaded], schoolId);
    }

    return {
      success: true,
      entry: loaded || saved,
      violations,
    };
  }

  async updateTimetableEntry(
    input: UpdateTimetableEntryInput,
    schoolId: string,
  ): Promise<TimetableMutationResult> {
    const existing = await this.entryRepo.findOne({
      where: { id: input.id, schoolId },
    });
    if (!existing) throw new NotFoundException('Timetable entry not found');

    const targetClassId = existing.classId;
    const targetSubjectId = input.subjectId || existing.subjectId;
    const targetUseClassTeacher =
      input.useClassTeacher !== undefined
        ? input.useClassTeacher
        : existing.useClassTeacher;
    const targetTeacherIds =
      input.teacherIds !== undefined
        ? await this.validateTeacherIds(input.teacherIds, schoolId)
        : existing.teacherIds || [];
    const targetTeacherId =
      input.teacherId !== undefined
        ? input.teacherId || null
        : targetTeacherIds[0] || existing.teacherId;
    const targetRoomId =
      input.roomId !== undefined ? input.roomId : existing.roomId;
    const targetDayOfWeek = input.dayOfWeek ?? existing.dayOfWeek;
    const targetPeriodId = input.periodId ?? existing.periodId;
    const targetIsDouble =
      input.isDoublePeriod !== undefined
        ? input.isDoublePeriod
        : existing.isDoublePeriod;

    // Run conflict validation
    const violations = await this.conflictValidator.validateSlot({
      entryId: existing.id,
      schoolId,
      termId: existing.termId,
      classId: targetClassId,
      subjectId: targetSubjectId,
      teacherId: targetTeacherId,
      teacherIds: targetTeacherIds,
      useClassTeacher: targetUseClassTeacher,
      roomId: targetRoomId,
      dayOfWeek: targetDayOfWeek,
      periodId: targetPeriodId,
      isDoublePeriod: targetIsDouble,
      allowOverride: input.allowOverride,
    });

    const hasBlocking = violations.some(
      (v) => v.severity === ConflictSeverity.BLOCKING,
    );

    if (hasBlocking) {
      return {
        success: false,
        entry: existing,
        violations,
      };
    }

    existing.subjectId = targetSubjectId;
    existing.teacherId = targetTeacherId;
    existing.teacherIds = targetTeacherIds;
    existing.useClassTeacher = targetUseClassTeacher;
    existing.roomId = targetRoomId;
    existing.dayOfWeek = targetDayOfWeek;
    existing.periodId = targetPeriodId;
    existing.isDoublePeriod = targetIsDouble;

    const saved = await this.entryRepo.save(existing);
    await this.markTimetableDraft(schoolId, existing.termId, existing.classId);
    const loaded = await this.entryRepo.findOne({
      where: { id: saved.id },
      relations: [
        'term',
        'classEntity',
        'classEntity.classTeacher',
        'subject',
        'teacher',
        'room',
        'period',
      ],
    });

    if (loaded) {
      await this.populateTeachersForEntries([loaded], schoolId);
    }

    return {
      success: true,
      entry: loaded || saved,
      violations,
    };
  }

  async deleteTimetableEntry(id: string, schoolId: string): Promise<boolean> {
    const existing = await this.entryRepo.findOne({
      where: { id, schoolId },
      relations: ['period'],
    });
    if (!existing) throw new NotFoundException('Timetable entry not found');

    // If double period, also delete adjacent partner slot if present
    if (existing.isDoublePeriod) {
      const curOrder = existing.period?.orderIndex;
      const partnerWhere: FindOptionsWhere<TimetableEntry> = {
        schoolId,
        termId: existing.termId,
        classId: existing.classId,
        subjectId: existing.subjectId,
        dayOfWeek: existing.dayOfWeek,
        isDoublePeriod: true,
      };
      if (existing.teacherId) {
        partnerWhere.teacherId = existing.teacherId;
      }
      const partnerEntries = await this.entryRepo.find({
        where: partnerWhere,
        relations: ['period'],
      });

      for (const partner of partnerEntries) {
        if (
          partner.id !== existing.id &&
          partner.period &&
          curOrder !== undefined &&
          Math.abs(partner.period.orderIndex - curOrder) === 1
        ) {
          await this.entryRepo.remove(partner);
        }
      }
    }

    await this.entryRepo.remove(existing);
    await this.markTimetableDraft(schoolId, existing.termId, existing.classId);
    return true;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // BULK MUTATIONS: COPY DAY & CLONE CLASS
  // ══════════════════════════════════════════════════════════════════════════
  async copyDayLayout(
    input: CopyDayLayoutInput,
    schoolId: string,
  ): Promise<TimetableMutationResult[]> {
    const where: FindOptionsWhere<TimetableEntry> = {
      schoolId,
      termId: input.termId,
      dayOfWeek: input.fromDayOfWeek,
    };
    if (input.classId) where.classId = input.classId;

    const sourceEntries = await this.entryRepo.find({ where });
    if (sourceEntries.length === 0) {
      return [];
    }

    const results: TimetableMutationResult[] = [];

    for (const src of sourceEntries) {
      const res = await this.createTimetableEntry(
        {
          termId: input.termId,
          classId: src.classId,
          subjectId: src.subjectId,
          teacherId: src.teacherId || undefined,
          teacherIds: src.teacherIds || [],
          useClassTeacher: src.useClassTeacher,
          roomId: src.roomId || undefined,
          dayOfWeek: input.toDayOfWeek,
          periodId: src.periodId,
          isDoublePeriod: src.isDoublePeriod,
          allowOverride: input.allowOverride,
        },
        schoolId,
      );
      results.push(res);
    }

    return results;
  }

  async cloneClassTimetable(
    input: CloneClassTimetableInput,
    schoolId: string,
  ): Promise<TimetableMutationResult[]> {
    const sourceEntries = await this.entryRepo.find({
      where: {
        schoolId,
        termId: input.termId,
        classId: input.sourceClassId,
      },
    });

    if (sourceEntries.length === 0) {
      return [];
    }

    const results: TimetableMutationResult[] = [];

    for (const src of sourceEntries) {
      let teacherId = src.teacherId;
      let teacherIds = src.teacherIds || [];
      let useClassTeacher = src.useClassTeacher;
      if (!input.copyTeachers) {
        teacherId = null;
        teacherIds = [];
        useClassTeacher = false;
      }

      const res = await this.createTimetableEntry(
        {
          termId: input.termId,
          classId: input.targetClassId,
          subjectId: src.subjectId,
          teacherId: teacherId || undefined,
          teacherIds: teacherIds,
          useClassTeacher: useClassTeacher,
          roomId: src.roomId || undefined,
          dayOfWeek: src.dayOfWeek,
          periodId: src.periodId,
          isDoublePeriod: src.isDoublePeriod,
          allowOverride: input.allowOverride,
        },
        schoolId,
      );
      results.push(res);
    }

    return results;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // TEACHER & PARENT TIMETABLE READ VIEWS
  // ══════════════════════════════════════════════════════════════════════════
  async getMyTimetable(
    userId: string,
    schoolId: string,
    termId?: string,
    role?: UserRole,
  ): Promise<TeacherTimetableResult> {
    // 1. Check if teacher is assigned as Class Teacher
    const assignedClass =
      role === UserRole.SUBJECT_TEACHER
        ? null
        : await this.classRepo.findOne({
            where: { classTeacherId: userId, schoolId },
          });

    let effectiveTermId = termId;
    if (!effectiveTermId) {
      const activeTerm = await this.termRepo.findOne({
        where: { schoolId, status: TermStatus.ACTIVE },
        order: { startDate: 'DESC' },
      });
      effectiveTermId = activeTerm?.id;
    }

    if (!effectiveTermId) {
      return {
        isClassTeacher: !!assignedClass,
        assignedClass: assignedClass || null,
        entries: [],
      };
    }

    if (assignedClass) {
      // Return full timetable of their assigned class
      const entries = await this.getTimetableEntries({
        schoolId,
        termId: effectiveTermId,
        classId: assignedClass.id,
      });

      return {
        isClassTeacher: true,
        assignedClass,
        entries,
      };
    } else {
      // Subject teacher: return periods they teach
      const entries = await this.getTimetableEntries({
        schoolId,
        termId: effectiveTermId,
        teacherId: userId,
      });

      return {
        isClassTeacher: false,
        assignedClass: null,
        entries,
      };
    }
  }

  async getChildTimetable(
    studentId: string,
    parentId: string,
    userRole: UserRole,
    schoolId: string,
    termId?: string,
  ): Promise<ChildTimetableResult> {
    const student = await this.studentRepo.findOne({
      where: { id: studentId, schoolId },
      relations: ['currentClass'],
    });
    if (!student) throw new NotFoundException('Student not found');

    if (userRole === UserRole.PARENT) {
      const link = await this.studentParentRepo.findOne({
        where: { studentId, parentId },
      });
      if (!link) {
        throw new ForbiddenException('You do not have access to this student');
      }
    }

    let effectiveTermId = termId;
    if (!effectiveTermId) {
      const activeTerm = await this.termRepo.findOne({
        where: { schoolId, status: TermStatus.ACTIVE },
        order: { startDate: 'DESC' },
      });
      effectiveTermId = activeTerm?.id;
    }

    if (!student.currentClassId || !effectiveTermId) {
      return {
        student,
        classEntity: student.currentClass || null,
        entries: [],
      };
    }

    const publication = await this.publicationRepo.findOne({
      where: {
        schoolId,
        termId: effectiveTermId,
        classId: student.currentClassId,
        isPublished: true,
      },
    });
    if (!publication) {
      return {
        student,
        classEntity: student.currentClass || null,
        entries: [],
      };
    }

    const entries = await this.getTimetableEntries({
      schoolId,
      termId: effectiveTermId,
      classId: student.currentClassId,
    });

    return {
      student,
      classEntity: student.currentClass || null,
      entries,
    };
  }

  async getMyChildrenTimetables(
    parentId: string,
    schoolId: string,
    termId?: string,
  ): Promise<ChildTimetableResult[]> {
    const parentLinks = await this.studentParentRepo.find({
      where: { parentId },
      relations: ['student', 'student.currentClass'],
    });

    const results: ChildTimetableResult[] = [];
    for (const link of parentLinks) {
      if (link.student) {
        const res = await this.getChildTimetable(
          link.student.id,
          parentId,
          UserRole.PARENT,
          schoolId,
          termId,
        );
        results.push(res);
      }
    }
    return results;
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PDF EXPORT
  // ══════════════════════════════════════════════════════════════════════════
  async exportTimetablePdf(
    input: ExportTimetablePdfInput,
    schoolId: string,
    viewer?: { sub: string; role: UserRole },
  ): Promise<TimetablePdfResult> {
    const [school, term, days, periods] = await Promise.all([
      this.schoolRepo.findOne({ where: { id: schoolId } }),
      this.termRepo.findOne({ where: { id: input.termId, schoolId } }),
      this.getSchoolDays(schoolId),
      this.getPeriods(schoolId),
    ]);

    if (!term) throw new NotFoundException('Term not found');

    const activeDays = days.filter((d) => d.isTeachingDay);
    const activePeriods = periods.filter((p) => p.isActive);

    let title = 'Master Timetable';
    const subtitle = '';

    if (input.viewType === TimetableExportView.CLASS && input.targetId) {
      const targetClass = await this.classRepo.findOne({
        where: { id: input.targetId, schoolId },
      });
      title = `Class Timetable: ${targetClass?.name || 'Class'}`;
    } else if (
      input.viewType === TimetableExportView.TEACHER &&
      input.targetId
    ) {
      const targetTeacher = await this.userRepo.findOne({
        where: { id: input.targetId, schoolId },
      });
      title = `Teacher Schedule: ${targetTeacher?.fullName || 'Teacher'}`;
    } else if (input.viewType === TimetableExportView.ROOM && input.targetId) {
      const targetRoom = await this.roomRepo.findOne({
        where: { id: input.targetId, schoolId },
      });
      title = `Room Allocation: ${targetRoom?.name || 'Room'}`;
    }

    const entries = await this.getTimetableEntries({
      schoolId,
      viewer,
      termId: input.termId,
      classId:
        input.viewType === TimetableExportView.CLASS
          ? input.targetId
          : undefined,
      teacherId:
        input.viewType === TimetableExportView.TEACHER
          ? input.targetId
          : undefined,
      roomId:
        input.viewType === TimetableExportView.ROOM
          ? input.targetId
          : undefined,
    });

    const cellMap = new Map<
      string,
      TimetablePdfRenderData['cells'][0]['items']
    >();
    entries.forEach((e) => {
      const key = `${e.dayOfWeek}_${e.periodId}`;
      if (!cellMap.has(key)) cellMap.set(key, []);
      const teacherNames = e.teachers?.length
        ? e.teachers
            .map((t) => t.fullName || `${t.firstName} ${t.lastName}`.trim())
            .join(', ')
        : e.teacher?.fullName || '';

      cellMap.get(key)!.push({
        subjectName: e.subject?.name || 'Subject',
        className: e.classEntity?.name || '',
        teacherName: teacherNames,
        roomName: e.room?.name,
        isDoublePeriod: e.isDoublePeriod,
      });
    });

    const cells = Array.from(cellMap.entries()).map(([key, items]) => {
      const [dayOfWeekStr, periodId] = key.split('_');
      return {
        dayOfWeek: Number(dayOfWeekStr),
        periodId,
        items,
      };
    });

    const renderData: TimetablePdfRenderData = {
      schoolName: school?.name || 'SchoolRight Academy',
      schoolAddress: school?.address || undefined,
      termName: term.name,
      title,
      subtitle,
      viewType: input.viewType,
      days: activeDays.map((d) => ({
        dayOfWeek: d.dayOfWeek,
        dayName: d.dayName,
      })),
      periods: activePeriods.map((p) => ({
        id: p.id,
        name: p.name,
        startTime: p.startTime,
        endTime: p.endTime,
        orderIndex: p.orderIndex,
      })),
      cells,
    };

    const html = renderTimetableHtml(renderData);

    return {
      html,
      title,
    };
  }
}
