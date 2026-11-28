import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserRole } from '../../common/enums';
import { Student } from '../../students/entities/student.entity';
import { StudentParent } from '../../students/entities/student-parent.entity';
import { User } from '../../users/entities/user.entity';
import { GuardianAccessException } from '../entities/guardian-access-exception.entity';
import { GuardianAccessPolicy } from '../entities/guardian-access-policy.entity';
import { GuardianAccessPolicyRule } from '../entities/guardian-access-policy-rule.entity';
import {
  GuardianAction,
  GuardianResource,
} from '../enums/guardian-permission.enums';
import {
  GuardianEffect,
  GuardianPolicyScope,
} from '../enums/guardian-policy.enums';
import { GuardianFeeMetricScope } from '../enums/guardian-condition.enums';
import {
  GuardianEvaluateInput,
  GuardianPolicyCandidate,
  GuardianPolicyDecision,
} from '../interfaces/guardian-decision.interface';
import {
  GuardianConditionGroup,
  GuardianFeeConditionConfig,
  GuardianStudentMetrics,
} from '../interfaces/guardian-condition.interface';
import { GuardianFeeMetric } from '../interfaces/guardian-fee-facts.interface';
import {
  DEFAULT_GUARDIAN_FEE_METRIC_KEY,
  collectGuardianFeeConditionConfigs,
  emptyGuardianFeeMetric,
} from '../interfaces/guardian-fee-condition.util';
import { GuardianAccessEvaluator } from './guardian-access-evaluator.service';
import { GuardianConditionValidator } from './guardian-condition-validator.service';
import { GuardianFeeMetricService } from './guardian-fee-metric.service';

export interface GuardianPreviewDraft {
  condition?: unknown;
  rules: Array<{
    resource: GuardianResource;
    action: GuardianAction;
    effect: GuardianEffect;
  }>;
}

@Injectable()
export class GuardianEnforcementService {
  private readonly schoolPolicyLoads = new Map<
    string,
    Promise<GuardianAccessPolicy[]>
  >();

  constructor(
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    @InjectRepository(StudentParent)
    private readonly studentParentRepo: Repository<StudentParent>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(GuardianAccessPolicy)
    private readonly policyRepo: Repository<GuardianAccessPolicy>,
    @InjectRepository(GuardianAccessException)
    private readonly exceptionRepo: Repository<GuardianAccessException>,
    private readonly evaluator: GuardianAccessEvaluator,
    private readonly feeMetricService: GuardianFeeMetricService,
    private readonly conditionValidator: GuardianConditionValidator,
  ) {}

  getDecision = async (
    guardianId: string,
    schoolId: string,
    studentId: string,
    resource: GuardianResource,
    action: GuardianAction,
    now?: Date,
  ): Promise<GuardianPolicyDecision> => {
    const student = await this.loadStudent(studentId, schoolId);
    const linked = await this.studentParentRepo.findOne({
      where: { studentId, parentId: guardianId },
    });
    const [policies, exceptions] = await Promise.all([
      this.loadSchoolPolicies(schoolId),
      this.exceptionRepo.find({ where: { schoolId, studentId } }),
    ]);
    const feeMetricsByStudent = await this.buildFeeMetricsForStudents(
      [student.id],
      schoolId,
      policies,
    );
    const metrics = this.buildMetrics(
      student,
      feeMetricsByStudent[student.id] ?? {},
    );
    const input: GuardianEvaluateInput = {
      user: { sub: guardianId, role: UserRole.PARENT, schoolId },
      studentId: student.id,
      studentSchoolId: student.schoolId,
      guardianLinked: Boolean(linked),
      resource,
      action,
      policies,
      exceptions,
      metrics,
      now,
    };
    return this.evaluator.evaluate(input);
  };

  assertPermission = async (
    guardianId: string,
    schoolId: string,
    studentId: string,
    resource: GuardianResource,
    action: GuardianAction,
  ): Promise<void> => {
    const decision = await this.getDecision(
      guardianId,
      schoolId,
      studentId,
      resource,
      action,
    );
    if (!decision.allowed) {
      throw new ForbiddenException(decision.reason);
    }
  };

  getAllowedChildren = async (
    guardianId: string,
    schoolId: string,
    resource: GuardianResource,
    action: GuardianAction,
  ): Promise<Array<{ studentId: string; classId: string | null }>> => {
    const links = await this.studentParentRepo.find({
      where: { parentId: guardianId },
      relations: ['student'],
    });
    const students = links
      .map((link) => link.student)
      .filter((student): student is Student =>
        Boolean(
          student && student.schoolId === schoolId && !student.isArchived,
        ),
      );
    const decisions = await Promise.all(
      students.map(async (student) => ({
        student,
        decision: await this.getDecision(
          guardianId,
          schoolId,
          student.id,
          resource,
          action,
        ),
      })),
    );
    return decisions
      .filter(({ decision }) => decision.allowed)
      .map(({ student }) => ({
        studentId: student.id,
        classId: student.currentClassId ?? null,
      }));
  };

  snapshot = async (guardianId: string, schoolId: string) => {
    const links = await this.studentParentRepo.find({
      where: { parentId: guardianId },
      relations: ['student', 'student.currentClass'],
    });
    const students = links
      .map((link) => link.student)
      .filter(
        (student) =>
          student && !student.isArchived && student.schoolId === schoolId,
      );
    const policies = await this.loadSchoolPolicies(schoolId);
    const feeMetricsByStudent = await this.buildFeeMetricsForStudents(
      students.map((student) => student.id),
      schoolId,
      policies,
    );
    const snapshots = await Promise.all(
      students.map((student) =>
        this.snapshotForStudent(
          student,
          guardianId,
          schoolId,
          policies,
          feeMetricsByStudent[student.id] ?? {},
        ),
      ),
    );
    return snapshots;
  };

  preview = async (
    adminSchoolId: string,
    guardianId: string,
    studentId: string,
    resource: GuardianResource,
    action: GuardianAction,
    draft?: GuardianPreviewDraft,
  ) => {
    const guardian = await this.userRepo.findOne({ where: { id: guardianId } });
    if (!guardian || guardian.schoolId !== adminSchoolId) {
      throw new ForbiddenException('Guardian is outside your school');
    }
    if (guardian.role !== UserRole.PARENT) {
      throw new ForbiddenException('The selected user is not a parent');
    }
    const [student, policies, exceptions] = await Promise.all([
      this.loadStudent(studentId, adminSchoolId),
      this.loadSchoolPolicies(adminSchoolId),
      this.exceptionRepo.find({
        where: { schoolId: adminSchoolId, studentId },
      }),
    ]);
    const draftCondition = draft?.condition
      ? this.conditionValidator.validate(draft.condition)
      : null;
    const draftPolicy: GuardianPolicyCandidate | null = draftCondition
      ? {
          id: 'DRAFT_POLICY',
          schoolId: adminSchoolId,
          name: 'Draft policy',
          scope: GuardianPolicyScope.DYNAMIC_SEGMENT,
          enabled: true,
          priority: Number.MAX_SAFE_INTEGER,
          condition: draftCondition,
          studentId: null,
          rules: (draft?.rules ?? []).map((rule, index) => ({
            ...rule,
            id: `DRAFT_RULE_${index}`,
          })),
        }
      : null;
    const evaluationPolicies = draftPolicy
      ? [...policies, draftPolicy]
      : policies;
    const feeMetricsByStudent = await this.buildFeeMetricsForStudents(
      [student.id],
      adminSchoolId,
      policies,
      draftCondition ? [draftCondition] : [],
    );
    const metrics = this.buildMetrics(
      student,
      feeMetricsByStudent[student.id] ?? {},
    );
    const linked = await this.studentParentRepo.findOne({
      where: { studentId, parentId: guardianId },
    });
    const decision = this.evaluator.evaluate({
      user: {
        sub: guardianId,
        role: UserRole.PARENT,
        schoolId: adminSchoolId,
      },
      studentId: student.id,
      studentSchoolId: student.schoolId,
      guardianLinked: Boolean(linked),
      resource,
      action,
      policies: evaluationPolicies,
      exceptions,
      metrics,
    });
    return { decision, metrics };
  };

  private snapshotForStudent = async (
    student: Student,
    guardianId: string,
    schoolId: string,
    policies: GuardianAccessPolicy[],
    feeMetrics: Record<string, GuardianFeeMetric>,
  ) => {
    const metrics = this.buildMetrics(student, feeMetrics);
    const exceptions = await this.exceptionRepo.find({
      where: { schoolId, studentId: student.id },
    });
    const permissions = Object.values(GuardianResource).flatMap((resource) =>
      Object.values(GuardianAction).map((action) => {
        const decision = this.evaluator.evaluate({
          user: {
            sub: guardianId,
            role: UserRole.PARENT,
            schoolId,
          },
          studentId: student.id,
          studentSchoolId: student.schoolId,
          guardianLinked: true,
          resource,
          action,
          policies,
          exceptions,
          metrics,
        });
        return {
          resource,
          action,
          allowed: decision.allowed,
          reason: decision.reason,
          sourceType: decision.sourceType,
          policyId: decision.policyId,
          ruleId: decision.ruleId,
          evaluatedAt: decision.evaluatedAt,
        };
      }),
    );
    return {
      studentId: student.id,
      schoolId: student.schoolId,
      studentName: `${student.firstName} ${student.lastName}`.trim(),
      permissions,
      generatedAt: new Date(),
    };
  };

  private buildFeeMetricsForStudents = async (
    studentIds: string[],
    schoolId: string,
    policies: GuardianAccessPolicy[],
    extraConditions: GuardianConditionGroup[] = [],
  ): Promise<Record<string, Record<string, GuardianFeeMetric>>> => {
    const configs = new Map<string, GuardianFeeConditionConfig>();
    policies.forEach((policy) => {
      collectGuardianFeeConditionConfigs(policy.condition).forEach(
        (config, key) => configs.set(key, config),
      );
    });
    extraConditions.forEach((condition) => {
      collectGuardianFeeConditionConfigs(condition).forEach((config, key) =>
        configs.set(key, config),
      );
    });
    const results = await Promise.all(
      Array.from(configs.entries()).map(async ([key, config]) => {
        const feeResults = await this.feeMetricService.calculateForStudents({
          schoolId,
          studentIds,
          scope: GuardianFeeMetricScope.ACTIVE_TERM_AND_SESSION_INVOICES,
          feeSelectionMode: config.selectionMode,
          feeCategoryIds: config.categoryIds,
          amountBasis: config.amountBasis,
        });
        return { key, feeResults };
      }),
    );
    return studentIds.reduce<Record<string, Record<string, GuardianFeeMetric>>>(
      (byStudent, studentId) => {
        byStudent[studentId] = results.reduce<
          Record<string, GuardianFeeMetric>
        >((byKey, result) => {
          const metric = result.feeResults.get(studentId);
          if (metric) byKey[result.key] = metric;
          return byKey;
        }, {});
        return byStudent;
      },
      {},
    );
  };

  private buildMetrics = (
    student: Student,
    feeMetrics?: Record<string, GuardianFeeMetric>,
  ): GuardianStudentMetrics => {
    const defaultFee =
      feeMetrics?.[DEFAULT_GUARDIAN_FEE_METRIC_KEY] ?? emptyGuardianFeeMetric();
    return {
      studentClassId: student.currentClassId ?? null,
      studentStatus: student.status,
      ...(defaultFee.feePaymentPercentage === undefined
        ? {}
        : { feePaymentPercentage: defaultFee.feePaymentPercentage }),
      ...(defaultFee.outstandingBalance === undefined
        ? {}
        : { outstandingBalance: defaultFee.outstandingBalance }),
      ...(feeMetrics ? { feeMetrics } : {}),
      unavailable: defaultFee.unavailable,
    };
  };

  private loadStudent = async (
    studentId: string,
    schoolId: string,
  ): Promise<Student> => {
    const student = await this.studentRepo.findOne({
      where: { id: studentId, schoolId, isArchived: false },
    });
    if (!student) throw new NotFoundException('Student not found');
    return student;
  };

  private loadSchoolPolicies = (
    schoolId: string,
  ): Promise<GuardianAccessPolicy[]> => {
    const inFlight = this.schoolPolicyLoads.get(schoolId);
    if (inFlight) return inFlight;

    const load = this.resolveSchoolPolicies(schoolId);
    this.schoolPolicyLoads.set(schoolId, load);
    return load.finally(() => {
      if (this.schoolPolicyLoads.get(schoolId) === load) {
        this.schoolPolicyLoads.delete(schoolId);
      }
    });
  };

  private resolveSchoolPolicies = async (
    schoolId: string,
  ): Promise<GuardianAccessPolicy[]> => {
    let policies = await this.policyRepo.find({
      where: { schoolId },
      relations: ['rules'],
      order: { priority: 'DESC' },
    });
    // Custom policies (for example student overrides or dynamic segments) do
    // not replace the school-wide fallback. Without a SCHOOL_DEFAULT policy,
    // linked guardians whose children match no custom rule are denied access
    // by default, causing myChildren to appear empty in the guardian app.
    const hasSchoolDefault = policies.some(
      (policy) => policy.scope === GuardianPolicyScope.SCHOOL_DEFAULT,
    );
    if (!hasSchoolDefault) {
      let defaults = await this.seedDefaultPolicy(schoolId);
      if (defaults.length === 0) {
        // The default access policy is the documented baseline for linked
        // guardians. Keep that baseline available even for a school that has
        // no user record available to own the persisted policy yet.
        defaults = [this.buildDefaultPolicy(schoolId)];
      }
      policies = [...policies, ...defaults];
    }
    return policies;
  };

  private buildDefaultPolicy = (schoolId: string): GuardianAccessPolicy => {
    const resources = Object.values(GuardianResource);
    return {
      id: `system-school-default-${schoolId}`,
      schoolId,
      name: 'School Default Access Policy',
      description:
        'Default policy granting linked guardians standard view and payment access.',
      scope: GuardianPolicyScope.SCHOOL_DEFAULT,
      enabled: true,
      priority: 0,
      condition: null,
      studentId: null,
      createdById: '',
      updatedById: '',
      rules: resources.map((resource) => ({
        id: `system-school-default-${resource}`,
        resource,
        action:
          resource === GuardianResource.PAYMENT_SUBMISSION
            ? GuardianAction.SUBMIT
            : GuardianAction.VIEW,
        effect: GuardianEffect.ALLOW,
      })) as GuardianAccessPolicyRule[],
    } as GuardianAccessPolicy;
  };

  private seedDefaultPolicy = async (
    schoolId: string,
  ): Promise<GuardianAccessPolicy[]> => {
    const admin = await this.userRepo.findOne({
      where: [{ schoolId, role: UserRole.SCHOOL_ADMIN }, { schoolId }],
    });
    if (!admin) return [];

    const resources = Object.values(GuardianResource);
    const policy = this.policyRepo.create({
      schoolId,
      name: 'School Default Access Policy',
      description:
        'Default policy granting linked guardians standard view and payment access.',
      scope: GuardianPolicyScope.SCHOOL_DEFAULT,
      enabled: true,
      priority: 0,
      createdById: admin.id,
      updatedById: admin.id,
    });
    const saved = await this.policyRepo.save(policy);
    const ruleRepo = this.policyRepo.manager.getRepository(
      GuardianAccessPolicyRule,
    );
    const rules = resources.map((res) => {
      const action =
        res === GuardianResource.PAYMENT_SUBMISSION
          ? GuardianAction.SUBMIT
          : GuardianAction.VIEW;
      return ruleRepo.create({
        policyId: saved.id,
        resource: res,
        action,
        effect: GuardianEffect.ALLOW,
      });
    });
    saved.rules = await ruleRepo.save(rules);
    return [saved];
  };
}
