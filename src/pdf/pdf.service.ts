import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { pathToFileURL } from 'url';
import * as fs from 'fs';

import { StudentResult } from '../results/entities/student-result.entity';
import { ResultSheet } from '../results/entities/result-sheet.entity';
import { Student } from '../students/entities/student.entity';
import { School } from '../schools/entities/school.entity';
import { Term } from '../terms/entities/term.entity';
import { Session } from '../terms/entities/session.entity';
import { ClassEntity } from '../classes/entities/class.entity';
import { UploadService } from '../upload/upload.service';
import { AttendanceService } from '../attendance/attendance.service';
import { Subject } from '../subjects/entities/subject.entity';
import { UserRole, ResultStatus } from '../common/enums';
import { calculateGrade } from '../results/utils/grading.util';
import { ResultTemplatesService } from '../results/result-templates.service';
import { getReportCardTemplate } from './templates/templates';
import {
  ReportCardData,
  ScoreComponentData,
  SubjectScoreData,
} from './templates/report-card-data.interface';
import {
  resolveEffectiveScoreComponents,
  resolveSubjectComponentScores,
} from './utils/component-matching.util';

/* eslint-disable @typescript-eslint/no-implied-eval */
const importEsmModule = <TModule>(specifier: string): Promise<TModule> =>
  (
    new Function('specifier', 'return import(specifier)') as (
      specifier: string,
    ) => Promise<TModule>
  )(specifier);
/* eslint-enable @typescript-eslint/no-implied-eval */

const loadPuppeteer = (): Promise<PuppeteerModule> =>
  importEsmModule(pathToFileURL(require.resolve('puppeteer-core')).href);

type PuppeteerModule = typeof import('puppeteer-core');
type ChromiumModule = typeof import('@sparticuz/chromium');

const loadChromium = (): Promise<ChromiumModule> =>
  importEsmModule(pathToFileURL(require.resolve('@sparticuz/chromium')).href);

const combineReportCardDocuments = (documents: string[]): string => {
  if (documents.length === 0)
    return '<!DOCTYPE html><html><head></head><body></body></html>';
  const first = documents[0];
  const style = first.match(/<style[^>]*>[\s\S]*?<\/style>/i)?.[0] || '';
  const bodies = documents
    .map(
      (document) => document.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] || '',
    )
    .filter((body) => body.trim().length > 0)
    .join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>${style.replace(/^<style[^>]*>|<\/style>$/gi, '')}</style></head><body>${bodies}</body></html>`;
};

@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);

  constructor(
    @InjectRepository(StudentResult)
    private readonly studentResultRepo: Repository<StudentResult>,
    @InjectRepository(ResultSheet)
    private readonly resultSheetRepo: Repository<ResultSheet>,
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    @InjectRepository(School)
    private readonly schoolRepo: Repository<School>,
    @InjectRepository(Term)
    private readonly termRepo: Repository<Term>,
    @InjectRepository(Session)
    private readonly sessionRepo: Repository<Session>,
    @InjectRepository(ClassEntity)
    private readonly classRepo: Repository<ClassEntity>,
    @InjectRepository(Subject)
    private readonly subjectRepo: Repository<Subject>,
    private readonly uploadService: UploadService,
    private readonly attendanceService: AttendanceService,
    private readonly templatesService: ResultTemplatesService,
  ) {}

  private computePercentage = (
    totalScore: number | null | undefined,
    subjectCount: number,
    scoreComponents: { maxScore: number }[],
  ) => {
    const totalMaxPerSubject = (scoreComponents || []).reduce(
      (sum, sc) => sum + sc.maxScore,
      0,
    );
    if (!subjectCount || totalMaxPerSubject <= 0) return null;
    const obtainable = totalMaxPerSubject * subjectCount;
    const obtained = totalScore || 0;
    if (obtainable <= 0) return null;
    return Number(((obtained / obtainable) * 100).toFixed(2));
  };

  private formatNamePrefix = (prefix: string | null | undefined) => {
    if (!prefix) return '';
    const normalized = prefix.toLowerCase();
    if (normalized === 'mr') return 'Mr.';
    if (normalized === 'mrs') return 'Mrs.';
    if (normalized === 'miss') return 'Miss';
    return '';
  };

  private toSafeNumber = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    if (Number.isNaN(parsed)) return null;
    return parsed;
  };

  private validateGenerationAccess = (
    userId: string,
    schoolId: string,
    role: UserRole,
    classId: string,
  ) => {
    if (role === UserRole.SUBJECT_TEACHER) {
      throw new ForbiddenException(
        'You are not allowed to generate result sheets',
      );
    }

    if (role === UserRole.PARENT) {
      return Promise.resolve();
    }

    if (role !== UserRole.CLASS_TEACHER) return Promise.resolve();

    return this.classRepo
      .findOne({ where: { id: classId, schoolId } })
      .then((classEntity) => {
        if (!classEntity) throw new NotFoundException('Class not found');
        if (classEntity.classTeacherId !== userId) {
          throw new ForbiddenException(
            'You can only generate results for your assigned class',
          );
        }
      });
  };

  generatePdfFromHtml = (
    html: string,
    options?: {
      format?: any;
      width?: string;
      height?: string;
      margin?: any;
    },
  ): Promise<Buffer> => {
    void options;
    let browserInstance: import('puppeteer-core').Browser | undefined;

    const isProduction =
      process.env.NODE_ENV === 'production' ||
      process.env.VERCEL_ENV === 'production';

    const resolveLaunchConfig = (): Promise<{
      executablePath: string;
      args: string[];
    }> => {
      if (isProduction) {
        return loadChromium().then(({ default: chromium }) =>
          chromium.executablePath().then((executablePath) => ({
            executablePath,
            args: chromium.args,
          })),
        );
      }

      const candidatePaths = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium-browser',
        '/usr/bin/chromium',
        '/snap/bin/chromium',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ].filter(Boolean) as string[];

      const localPath = candidatePaths.find((candidate) =>
        fs.existsSync(candidate),
      );
      if (!localPath) {
        return Promise.reject(
          new Error(
            'PUPPETEER_EXECUTABLE_PATH is not set in .env and no Chrome/Chromium executable was found. Run `which google-chrome-stable` and add the result to .env.',
          ),
        );
      }
      return Promise.resolve({
        executablePath: localPath,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--single-process',
          '--no-zygote',
        ],
      });
    };

    return Promise.all([resolveLaunchConfig(), loadPuppeteer()])
      .then(([{ executablePath, args }, puppeteerModule]) =>
        puppeteerModule.default.launch({
          headless: true,
          executablePath,
          args,
        }),
      )
      .then((browser) => {
        browserInstance = browser;
        return browser.newPage();
      })
      .then((page) =>
        page.setContent(html, { waitUntil: 'load' }).then(() =>
          page.pdf({
            // The @page CSS size (driven by pageLayout.paperSize/orientation)
            // authoritatively sizes each PDF page. Zero Puppeteer margins keep
            // the .page-sheet edge-to-edge so no blank pages are introduced.
            printBackground: true,
            preferCSSPageSize: true,
            margin: { top: 0, right: 0, bottom: 0, left: 0 },
          }),
        ),
      )
      .then((pdfBuffer) => {
        const browser = browserInstance;
        if (!browser) throw new Error('PDF browser did not initialize');
        return browser.close().then(() => Buffer.from(pdfBuffer));
      })
      .catch((error) => {
        if (browserInstance) {
          browserInstance
            .close()
            .catch((e) => this.logger.error('Error closing browser', e));
        }
        throw error;
      });
  };

  generateReportCard = (
    studentResultId: string,
    userId: string,
    schoolId: string,
    role: UserRole,
  ): Promise<string> => {
    return this.studentResultRepo
      .createQueryBuilder('studentResult')
      .innerJoinAndSelect('studentResult.resultSheet', 'resultSheet')
      .leftJoinAndSelect('resultSheet.classEntity', 'historicalClass')
      .leftJoinAndSelect('historicalClass.classTeacher', 'classTeacher')
      .leftJoin('studentResult.subjectScores', 'subjectScore')
      .addSelect([
        'subjectScore.id',
        'subjectScore.studentResultId',
        'subjectScore.subjectId',
        'subjectScore.resultSheetId',
        'subjectScore.scores',
        'subjectScore.totalScore',
        'subjectScore.grade',
        'subjectScore.teacherRemark',
        'subjectScore.isSubmitted',
        'subjectScore.submittedAt',
        'subjectScore.enteredByUserId',
        'subjectScore.createdAt',
        'subjectScore.updatedAt',
      ])
      .leftJoinAndSelect('subjectScore.subject', 'subject')
      .where('studentResult.id = :studentResultId', { studentResultId })
      .andWhere('studentResult.schoolId = :schoolId', { schoolId })
      .getOne()
      .then((studentResult) => {
        if (!studentResult)
          throw new NotFoundException('StudentResult not found');

        return this.validateGenerationAccess(
          userId,
          schoolId,
          role,
          studentResult.resultSheet.classId,
        ).then(() =>
          Promise.all([
            Promise.resolve(studentResult),
            this.studentRepo.findOne({
              where: { id: studentResult.studentId },
              relations: ['currentClass', 'currentClass.classTeacher'],
            }),
            this.schoolRepo.findOne({ where: { id: studentResult.schoolId } }),
            this.termRepo.findOne({
              where: { id: studentResult.resultSheet.termId },
              relations: ['session'],
            }),
            this.attendanceService.getStudentAttendanceSummary(
              studentResult.studentId,
              studentResult.resultSheet.termId,
            ),
            this.subjectRepo.find({
              where: { schoolId: studentResult.schoolId },
            }),
            this.studentResultRepo.count({
              where: { resultSheetId: studentResult.resultSheetId },
            }),
            this.studentResultRepo.find({
              where: {
                resultSheetId: studentResult.resultSheetId,
                schoolId: studentResult.schoolId,
              },
              relations: ['subjectScores'],
            }),
          ]),
        );
      })
      .then(
        ([
          studentResult,
          student,
          school,
          term,
          attendance,
          subjects,
          totalStudentsInClass,
          classResults,
        ]) => {
          if (!student) throw new NotFoundException('Student not found');
          if (!school) throw new NotFoundException('School not found');
          if (!term || !term.session)
            throw new NotFoundException('Term or Session not found');

          const subjectMap = new Map(subjects.map((s) => [s.id, s.name]));
          const fallbackComponents: ScoreComponentData[] =
            resolveEffectiveScoreComponents(
              studentResult.resultSheet?.scoreComponents,
              (studentResult.subjectScores || []).map((s) => s.scores),
            );
          const gradingSystem = studentResult.resultSheet?.gradingSystem;

          const isSheetPublished =
            studentResult.resultSheet?.status === ResultStatus.PUBLISHED ||
            studentResult.resultSheet?.status === ResultStatus.SCORES_ENTERED;

          if (role === UserRole.PARENT && !isSheetPublished) {
            throw new ForbiddenException(
              'Results for this term have not been published yet',
            );
          }

          const subjectStats = new Map<string, number[]>();
          classResults.forEach((classResult) => {
            (classResult.subjectScores || []).forEach((score) => {
              if (score.totalScore == null) return;
              const scores = subjectStats.get(score.subjectId) || [];
              scores.push(Number(score.totalScore));
              subjectStats.set(score.subjectId, scores);
            });
          });
          subjectStats.forEach((scores) => scores.sort((a, b) => b - a));
          const classMaximum = fallbackComponents.reduce(
            (sum, component) => sum + component.maxScore,
            0,
          );
          const classPercentages = classResults
            .filter((result) => result.totalScore != null)
            .map((result) =>
              classMaximum > 0
                ? (Number(result.totalScore) / classMaximum) * 100
                : null,
            )
            .filter((value): value is number => value != null);
          const classAverage = classPercentages.length
            ? Number(
                (
                  classPercentages.reduce((sum, value) => sum + value, 0) /
                  classPercentages.length
                ).toFixed(1),
              )
            : null;

          const subjectScoresData: SubjectScoreData[] = (
            studentResult.subjectScores || []
          )
            .filter(
              (score) =>
                score.isSubmitted ||
                isSheetPublished ||
                (score.scores && score.scores.length > 0) ||
                score.totalScore != null,
            )
            .map((score) => {
              const configuredComponents: ScoreComponentData[] =
                fallbackComponents.length > 0
                  ? fallbackComponents.map((component) => ({
                      component: component.component,
                      maxScore: component.maxScore,
                    }))
                  : resolveEffectiveScoreComponents([], [score.scores]);
              const componentScores = resolveSubjectComponentScores(
                configuredComponents,
                score.scores,
                (value) => this.toSafeNumber(value),
              );
              const subjectMaximum = configuredComponents.reduce(
                (sum, component) => sum + component.maxScore,
                0,
              );

              const computedGrade =
                score.totalScore != null && subjectMaximum > 0 && gradingSystem
                  ? calculateGrade(
                      score.totalScore,
                      subjectMaximum,
                      gradingSystem,
                    )
                  : score.grade;

              return {
                name:
                  score.subject?.name ||
                  subjectMap.get(score.subjectId) ||
                  'Unknown Subject',
                componentScores,
                scoreComponents: configuredComponents,
                totalScore: score.totalScore,
                grade: computedGrade,
                classAverage: subjectStats.get(score.subjectId)?.length
                  ? Number(
                      (
                        (subjectStats.get(score.subjectId) || []).reduce(
                          (sum, value) => sum + value,
                          0,
                        ) / (subjectStats.get(score.subjectId) || []).length
                      ).toFixed(1),
                    )
                  : null,
                highestScore: subjectStats.get(score.subjectId)?.[0] ?? null,
                lowestScore: subjectStats.get(score.subjectId)?.at(-1) ?? null,
                position: subjectStats.get(score.subjectId)
                  ? (subjectStats.get(score.subjectId) || []).indexOf(
                      Number(score.totalScore),
                    ) + 1
                  : null,
              };
            });

          const overallMaximum = (studentResult.subjectScores || []).reduce(
            (sum) =>
              sum +
              fallbackComponents.reduce(
                (subjectSum, component) => subjectSum + component.maxScore,
                0,
              ),
            0,
          );
          const percentage =
            studentResult.totalScore != null && overallMaximum > 0
              ? Number(
                  ((studentResult.totalScore / overallMaximum) * 100).toFixed(
                    2,
                  ),
                )
              : null;
          const historicalClass = studentResult.resultSheet?.classEntity;
          const prefix = this.formatNamePrefix(
            historicalClass?.classTeacher?.namePrefix,
          );
          const rawClassTeacherName =
            historicalClass?.classTeacher?.fullName || null;
          const classTeacherName =
            rawClassTeacherName && prefix
              ? `${prefix} ${rawClassTeacherName}`
              : rawClassTeacherName;

          const reportCardData: ReportCardData = {
            school: {
              name: school.name,
              logoUrl: school.logoUrl,
              stampUrl: school.stampUrl,
              address: school.address,
              defaultReportTemplate: school.defaultReportTemplate,
            },
            student: {
              fullName: student.fullName,
              admissionNumber: student.admissionNumber,
              passportPhotoUrl: student.passportPhotoUrl || null,
              currentClass: historicalClass?.name || 'Unknown Class',
              gender: student.gender || null,
              dateOfBirth: student.dateOfBirth || null,
              totalStudentsInClass,
            },
            term: {
              name: term.name,
              sessionName: term.session.name,
              totalSchoolDays: term.totalSchoolDays,
            },
            result: {
              totalScore: studentResult.totalScore,
              percentage,
              position: studentResult.position,
              classTeacherRemark: studentResult.classTeacherRemark,
              principalRemark: studentResult.principalRemark,
              overallGrade:
                studentResult.totalScore != null &&
                overallMaximum > 0 &&
                gradingSystem
                  ? calculateGrade(
                      studentResult.totalScore,
                      overallMaximum,
                      gradingSystem,
                    )
                  : null,
              classAverage,
            },
            scoreComponents: fallbackComponents,
            subjectScores: subjectScoresData,
            attendance: {
              daysPresent: attendance.daysPresent,
              daysAbsent: attendance.daysAbsent,
              daysLate: attendance.daysLate,
              percentage:
                term.totalSchoolDays > 0
                  ? Number(
                      (
                        (attendance.daysPresent / term.totalSchoolDays) *
                        100
                      ).toFixed(1),
                    )
                  : null,
            },
            staff: {
              classTeacherName,
              principalName: 'Principal', // Assuming standard principal signing for now
            },
          };

          const classId =
            historicalClass?.id || studentResult.resultSheet?.classId;
          const templatePromise = classId
            ? this.templatesService
                .getResolvedTemplateForClass(classId, schoolId)
                .catch(() => null)
            : Promise.resolve(null);

          return templatePromise.then((resolvedTemplate) => {
            if (
              resolvedTemplate &&
              studentResult.resultSheet &&
              (studentResult.resultSheet.templateId !== resolvedTemplate.id ||
                studentResult.resultSheet.templateVersion !==
                  resolvedTemplate.version)
            ) {
              this.resultSheetRepo
                .update(studentResult.resultSheet.id, {
                  templateId: resolvedTemplate.id,
                  templateVersion: resolvedTemplate.version,
                  templateConfig: resolvedTemplate.config,
                })
                .catch(() => {});
            }

            const templateConfig =
              resolvedTemplate?.config ||
              studentResult.resultSheet?.templateConfig;

            const templateFn = getReportCardTemplate(
              school.defaultReportTemplate,
              templateConfig,
            );
            return templateFn(reportCardData);
          });
        },
      );
  };

  generateReportCardPdf = (
    studentResultId: string,
    userId: string,
    schoolId: string,
    role: UserRole,
  ): Promise<string> =>
    this.generateReportCard(studentResultId, userId, schoolId, role)
      .then((html) => this.generatePdfFromHtml(html))
      .then((pdfBuffer) => {
        const filename = `report_card_${studentResultId}_${Date.now()}`;
        return this.uploadService
          .uploadBuffer(
            pdfBuffer,
            `schools/${schoolId}/report-cards`,
            filename,
            { format: 'pdf', resourceType: 'raw' },
          )
          .then(
            (uploadResult) =>
              uploadResult.pdfPrivateUrl || uploadResult.url || '',
          )
          .catch((err) => {
            this.logger.warn(
              `Cloudinary upload failed for report card PDF, returning base64 Data URI: ${err}`,
            );
            return `data:application/pdf;base64,${pdfBuffer.toString('base64')}`;
          });
      });

  generateBulkReportCards = (
    resultSheetId: string,
    userId: string,
    schoolId: string,
    role: UserRole,
  ): Promise<string> => {
    return this.resultSheetRepo
      .findOne({ where: { id: resultSheetId, schoolId } })
      .then((resultSheet) => {
        if (!resultSheet) throw new NotFoundException('ResultSheet not found');

        return this.validateGenerationAccess(
          userId,
          schoolId,
          role,
          resultSheet.classId,
        )
          .then(() =>
            this.studentResultRepo.find({
              where: { resultSheetId, schoolId },
              relations: ['subjectScores'],
            }),
          )
          .then((studentResults) => {
            const isSheetPublished =
              resultSheet.status === ResultStatus.PUBLISHED ||
              resultSheet.status === ResultStatus.SCORES_ENTERED;

            const hasSubmittedScores = studentResults.some((result) =>
              (result.subjectScores || []).some(
                (score) =>
                  score.isSubmitted ||
                  isSheetPublished ||
                  (score.scores && score.scores.length > 0) ||
                  score.totalScore != null,
              ),
            );
            if (!hasSubmittedScores) {
              throw new BadRequestException(
                'At least one subject score is required to generate results',
              );
            }

            const reportCardsHtml: string[] = [];

            return studentResults
              .reduce(
                (promiseChain, currentResult) =>
                  promiseChain.then(() =>
                    this.generateReportCard(
                      currentResult.id,
                      userId,
                      schoolId,
                      role,
                    ).then((html) => {
                      reportCardsHtml.push(html);
                    }),
                  ),
                Promise.resolve(),
              )
              .then(() => {
                const combinedHtml =
                  combineReportCardDocuments(reportCardsHtml);
                return this.generatePdfFromHtml(combinedHtml).then(
                  (pdfBuffer) => {
                    const filename = `bulk_report_cards_${resultSheetId}_${Date.now()}`;
                    return this.uploadService
                      .uploadBuffer(
                        pdfBuffer,
                        `schools/${schoolId}/report-cards`,
                        filename,
                        { format: 'pdf', resourceType: 'raw' },
                      )
                      .then(
                        (uploadResult) =>
                          uploadResult.pdfPrivateUrl || uploadResult.url || '',
                      )
                      .catch((err) => {
                        this.logger.warn(
                          `Cloudinary upload failed for bulk report card PDF, returning base64 Data URI: ${err}`,
                        );
                        return `data:application/pdf;base64,${pdfBuffer.toString('base64')}`;
                      });
                  },
                );
              });
          });
      });
  };
}
