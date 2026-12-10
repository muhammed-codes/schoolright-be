import {
  ReportCardData,
  ScoreComponentData,
  SubjectScoreData,
} from './report-card-data.interface';
import {
  ResultTemplateConfig,
  ResultTableColumnConfig,
  normalizeResultTemplateConfig,
} from '../../results/templates/result-template-config.interface';
import { getComponentMatchScore } from '../utils/component-matching.util';

const esc = (s: unknown): string => {
  const value =
    s === null || s === undefined
      ? ''
      : typeof s === 'object'
        ? JSON.stringify(s)
        : typeof s === 'string' ||
            typeof s === 'number' ||
            typeof s === 'boolean'
          ? String(s)
          : '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

const safeHex = (value: string, fallback: string): string =>
  /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;

const safeWidth = (value: number | undefined): number | undefined =>
  value === undefined
    ? undefined
    : Math.min(100, Math.max(1, Number(value) || 1));

const safeFontFamily = (value: string): string => {
  const allowed = [
    "'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif",
    'Arial, sans-serif',
    'Georgia, serif',
    'Verdana, sans-serif',
  ];
  return allowed.includes(value) ? value : allowed[0];
};

const toOrdinal = (n: number) => {
  const suffixes = ['th', 'st', 'nd', 'rd'];
  const value = n % 100;
  return `${n}${suffixes[(value - 20) % 10] || suffixes[value] || suffixes[0]}`;
};

const getDisplayPosition = (position?: number | null) => {
  if (!position) return 'N/A';
  if (position > 3) return `${position}th`;
  return toOrdinal(position);
};

const getGradeRemark = (grade?: string | null): string => {
  const g = (grade || '').trim().toUpperCase();
  if (!g) return '—';
  if (g.startsWith('A')) return 'Excellent';
  if (g.startsWith('B')) return 'Very Good';
  if (g.startsWith('C')) return 'Credit';
  if (g.startsWith('D')) return 'Pass';
  if (g.startsWith('E')) return 'Fair';
  if (g.startsWith('F')) return 'Needs Improvement';
  return 'Satisfactory';
};

const PAPER_SIZES_MM: Record<string, { width: number; height: number }> = {
  A4: { width: 210, height: 297 },
  LETTER: { width: 215.9, height: 279.4 },
};

const getPageSizeMm = (
  paperSize: 'A4' | 'LETTER' = 'A4',
  orientation: 'portrait' | 'landscape' = 'portrait',
): { width: number; height: number } => {
  const base = PAPER_SIZES_MM[paperSize] || PAPER_SIZES_MM.A4;
  return orientation === 'landscape'
    ? { width: base.height, height: base.width }
    : { width: base.width, height: base.height };
};

// ---------------------------------------------------------------------------
// Config normalization (single source: defaults deep-merged with overrides)
// ---------------------------------------------------------------------------

const buildTemplateConfig = (
  data: ReportCardData,
  customConfig?: Partial<ResultTemplateConfig> | null,
): ResultTemplateConfig => {
  return normalizeResultTemplateConfig(customConfig, data.school.name);
};

// ---------------------------------------------------------------------------
// Render context: everything derived from (data, cfg) needed to render
// ---------------------------------------------------------------------------

export type ResolvedColumn = ResultTableColumnConfig & {
  componentIndex?: number;
};

interface ReportCardRenderContext {
  data: ReportCardData;
  cfg: ResultTemplateConfig;
  branding: ResultTemplateConfig['branding'];
  studentInfo: ResultTemplateConfig['studentInfo'];
  tableCfg: ResultTemplateConfig['resultsTable'];
  summary: ResultTemplateConfig['performanceSummary'];
  comments: ResultTemplateConfig['commentsAndSignatures'];
  footer: ResultTemplateConfig['footer'];
  layout: ResultTemplateConfig['pageLayout'];
  pageWidthMm: number;
  pageHeightMm: number;
  colors: {
    primaryColor: string;
    secondaryColor: string;
    accentColor: string;
    headerBg: string;
    headerText: string;
    tableHeaderBg: string;
    tableHeaderText: string;
    altRowBg: string;
    rowBg: string;
    textColor: string;
    borderColor: string;
  };
  visibleColumns: ResolvedColumn[];
  subjectPages: SubjectScoreData[][];
  totalPages: number;
  totalMarks: string | number;
  avgMarks: string;
  subjectsOffered: number;
  subjectsPassed: number;
  subjectsFailed: number;
  renderHeader: () => string;
  renderStudentInfo: () => string;
  renderTable: (subjects: SubjectScoreData[], subsequent: boolean) => string;
  renderSummary: () => string;
  renderComments: () => string;
  renderSignatures: () => string;
  renderFooter: (pageIndex: number, total: number) => string;
}

const formatDynamicComponentLabel = (comp: ScoreComponentData): string => {
  const cleanName = String(comp.component || '').trim();
  if (!comp.maxScore || comp.maxScore <= 0) return cleanName;
  if (/\(\s*\d+(\.\d+)?\s*\)/.test(cleanName)) return cleanName;
  return `${cleanName} (${comp.maxScore})`;
};

const buildRenderContext = (
  data: ReportCardData,
  cfg: ResultTemplateConfig,
): ReportCardRenderContext => {
  const branding = cfg.branding;
  const studentInfo = cfg.studentInfo;
  const tableCfg = cfg.resultsTable;
  const summary = cfg.performanceSummary;
  const comments = cfg.commentsAndSignatures;
  const footer = cfg.footer;
  const layout = cfg.pageLayout;
  const { width: pageWidthMm, height: pageHeightMm } = getPageSizeMm(
    layout.paperSize,
    layout.orientation,
  );

  const primaryColor = safeHex(branding.primaryColor, '#146356');
  const secondaryColor = safeHex(branding.secondaryColor, '#E4EEEA');
  const accentColor = safeHex(branding.accentColor, primaryColor);
  const headerBg = safeHex(branding.headerBackgroundColor, '#E4EEEA');
  const headerText = safeHex(branding.headerTextColor, '#14201C');
  const tableHeaderBg = safeHex(tableCfg.headerBackgroundColor, headerBg);
  const tableHeaderText = safeHex(tableCfg.headerTextColor, headerText);
  const altRowBg = safeHex(tableCfg.alternateRowColor, '#F9F8F5');
  const rowBg = safeHex(tableCfg.rowBackgroundColor, '#FFFFFF');
  const textColor = safeHex(tableCfg.textColor, '#14201C');
  const borderColor = safeHex(tableCfg.borderColor, '#D8D5CB');

  const allSubjects = data.subjectScores || [];

  const effectiveScoreComponents: ScoreComponentData[] =
    (data.scoreComponents || []).length > 0
      ? data.scoreComponents
      : (
          allSubjects.find((s) => (s.componentScores || []).length > 0)
            ?.componentScores || []
        ).map((cs) => ({
          component: cs.component,
          maxScore: cs.maxScore,
        }));

  const templateComponentColumns = (tableCfg.columns || [])
    .filter((col) => col.visible)
    .sort((a, b) => a.order - b.order)
    .filter((col) => col.type === 'component');

  // Dynamically replace the template's static component columns with the
  // actual assessment components configured on the class's ResultSheet,
  // preserving column position, styling, and any explicitly matching labels.
  const baseVisibleColumns: ResultTableColumnConfig[] = (tableCfg.columns || [])
    .filter((col) => col.visible)
    .sort((a, b) => a.order - b.order);

  let visibleColumns: ResolvedColumn[] = baseVisibleColumns as ResolvedColumn[];
  if (
    effectiveScoreComponents.length > 0 &&
    templateComponentColumns.length > 0
  ) {
    const templateStyleSample = templateComponentColumns[0];
    const usedTemplateCompIdx = new Set<number>();
    const dynamicComponentColumns: ResolvedColumn[] =
      effectiveScoreComponents.map((comp, idx) => {
        let bestTplIdx = -1;
        let bestStrength = 0;
        templateComponentColumns.forEach((tplCol, tIdx) => {
          if (usedTemplateCompIdx.has(tIdx)) return;
          const strength = getComponentMatchScore(
            tplCol.componentKey || tplCol.label,
            comp.component,
          );
          if (strength >= 2 && strength > bestStrength) {
            bestStrength = strength;
            bestTplIdx = tIdx;
          }
        });

        const matchedTpl =
          bestTplIdx !== -1 ? templateComponentColumns[bestTplIdx] : undefined;
        if (bestTplIdx !== -1) usedTemplateCompIdx.add(bestTplIdx);

        return {
          id: `dynamic_component_${idx}`,
          type: 'component',
          label: matchedTpl?.label || formatDynamicComponentLabel(comp),
          componentKey: comp.component,
          componentIndex: idx,
          visible: true,
          order: idx,
          align: matchedTpl?.align || templateStyleSample.align || 'center',
          bold: matchedTpl?.bold ?? templateStyleSample.bold ?? false,
        };
      });

    const merged: ResolvedColumn[] = [];
    let insertedDynamic = false;
    for (const col of baseVisibleColumns) {
      if (col.type === 'component') {
        if (!insertedDynamic) {
          merged.push(...dynamicComponentColumns);
          insertedDynamic = true;
        }
        continue;
      }
      merged.push(col);
    }
    visibleColumns = merged;
  }

  const subjectPages: SubjectScoreData[][] = [];

  const paddingMm = layout.marginTopMm + layout.marginBottomMm;
  const usableHeight = Math.max(80, pageHeightMm - paddingMm);
  const rowHeight = (subject: SubjectScoreData): number => {
    const wrappedLines = Math.max(
      1,
      Math.ceil(String(subject.name || '').length / 28),
    );
    const padding =
      tableCfg.cellPadding === 'compact'
        ? 6
        : tableCfg.cellPadding === 'relaxed'
          ? 10
          : 8;
    const font =
      tableCfg.fontSize === 'xs' ? 3 : tableCfg.fontSize === 'md' ? 4 : 3.5;
    return padding + wrappedLines * font;
  };
  const firstPageReserve = 48;
  const continuationReserve = layout.repeatStudentInfoOnSubsequentPages
    ? 28
    : 8;
  const lastPageReserve =
    summary.showTotalScore ||
    summary.showAverageScore ||
    comments.showSignatures
      ? 58
      : 18;

  if (layout.tablePaginationMode === 'compact-two-column') {
    const columns = allSubjects.length > 1 ? 2 : 1;
    if (columns === 1) subjectPages.push(allSubjects);
    else subjectPages.push(allSubjects);
  } else if (allSubjects.length === 0) {
    subjectPages.push([]);
  } else if (
    layout.tablePaginationMode === 'split-by-max-rows' &&
    layout.maxSubjectsPerPage > 0
  ) {
    for (let i = 0; i < allSubjects.length; i += layout.maxSubjectsPerPage)
      subjectPages.push(allSubjects.slice(i, i + layout.maxSubjectsPerPage));
  } else {
    let page: SubjectScoreData[] = [];
    let height = 0;
    allSubjects.forEach((subject) => {
      const isFirst = subjectPages.length === 0;
      const maxHeight =
        usableHeight - (isFirst ? firstPageReserve : continuationReserve);
      if (page.length > 0 && height + rowHeight(subject) > maxHeight) {
        subjectPages.push(page);
        page = [];
        height = 0;
      }
      page.push(subject);
      height += rowHeight(subject);
    });
    if (page.length > 0) subjectPages.push(page);
    // Reserve the final-page content by moving rows back when the last page is full.
    while (
      subjectPages.length > 1 &&
      subjectPages[subjectPages.length - 1].reduce(
        (sum, s) => sum + rowHeight(s),
        0,
      ) +
        lastPageReserve >
        usableHeight - continuationReserve
    ) {
      const previous = subjectPages[subjectPages.length - 2];
      const moved = previous.pop();
      if (!moved) break;
      subjectPages[subjectPages.length - 1].unshift(moved);
      if (previous.length === 0)
        subjectPages.splice(subjectPages.length - 2, 1);
    }
  }

  const totalPages = subjectPages.length;

  const totalMarks =
    data.result.totalScore != null
      ? Number(data.result.totalScore).toFixed(1)
      : '—';
  const avgMarks =
    data.result.percentage != null
      ? `${Number(data.result.percentage).toFixed(1)}%`
      : '—';
  const subjectsOffered = allSubjects.length;
  const benchmark = summary.passBenchmark || 50;
  const subjectsPassed = allSubjects.filter(
    (s) => s.totalScore != null && Number(s.totalScore) >= benchmark,
  ).length;
  const subjectsFailed = allSubjects.filter(
    (s) => s.totalScore != null && Number(s.totalScore) < benchmark,
  ).length;

  const ctx: ReportCardRenderContext = {
    data,
    cfg,
    branding,
    studentInfo,
    tableCfg,
    summary,
    comments,
    footer,
    layout,
    pageWidthMm,
    pageHeightMm,
    colors: {
      primaryColor,
      secondaryColor,
      accentColor,
      headerBg,
      headerText,
      tableHeaderBg,
      tableHeaderText,
      altRowBg,
      rowBg,
      textColor,
      borderColor,
    },
    visibleColumns,
    subjectPages,
    totalPages,
    totalMarks,
    avgMarks,
    subjectsOffered,
    subjectsPassed,
    subjectsFailed,
    renderHeader: () => '',
    renderStudentInfo: () => '',
    renderTable: () => '',
    renderSummary: () => '',
    renderComments: () => '',
    renderSignatures: () => '',
    renderFooter: () => '',
  };

  ctx.renderHeader = renderHeader.bind(null, ctx);
  ctx.renderStudentInfo = renderStudentInfo.bind(null, ctx);
  ctx.renderTable = renderTable.bind(null, ctx);
  ctx.renderSummary = renderSummary.bind(null, ctx);
  ctx.renderComments = renderComments.bind(null, ctx);
  ctx.renderSignatures = renderSignatures.bind(null, ctx);
  ctx.renderFooter = renderFooter.bind(null, ctx);

  return ctx;
};

const renderHeader = (ctx: ReportCardRenderContext) => {
  const { branding, colors, data } = ctx;
  return `
    <div class="report-header" style="background:${colors.headerBg};color:${colors.headerText};border-color:${colors.borderColor};">
      <div class="header-inner header-${branding.headerAlignment || 'left'} logo-${branding.logoPosition || 'left'}">
        ${
          branding.showLogo && data.school.logoUrl
            ? `<div class="school-logo-wrap" style="width:${branding.logoWidth || 64}px;">
                <img src="${esc(data.school.logoUrl)}" alt="Logo" class="school-logo" />
              </div>`
            : ''
        }
        <div class="school-details">
          ${
            branding.showSchoolName
              ? `<h1 class="school-name" style="color:${colors.primaryColor};">${esc(branding.customSchoolName || data.school.name)}</h1>`
              : ''
          }
          ${
            branding.showAddress && data.school.address
              ? `<div class="school-address">${esc(branding.customAddress || data.school.address)}</div>`
              : ''
          }
          ${
            branding.showContactInfo && branding.contactInfoText
              ? `<div class="school-contact">${esc(branding.contactInfoText)}</div>`
              : ''
          }
          ${
            branding.headerText
              ? `<div class="school-motto-banner">${esc(branding.headerText)}</div>`
              : ''
          }
          <div class="report-title-badge" style="background:${colors.accentColor};">
            ${esc(branding.reportTitle || 'STUDENT ACADEMIC PERFORMANCE REPORT')}
          </div>
          ${
            branding.showSessionAndTerm
              ? `<div class="term-session-badge">${esc(data.term.sessionName)} • ${esc(data.term.name)}</div>`
              : ''
          }
        </div>
      </div>
    </div>
  `;
};

const renderStudentInfo = (ctx: ReportCardRenderContext): string => {
  const { data, studentInfo, colors } = ctx;
  const fields = [
    studentInfo.showStudentName
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.nameLabel || 'Student Name')}</span><span class="field-value font-bold">${esc(data.student.fullName)}</span></div>`
      : '',
    studentInfo.showAdmissionNumber
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.admissionNumberLabel || 'Admission No')}</span><span class="field-value font-mono">${esc(data.student.admissionNumber || '—')}</span></div>`
      : '',
    studentInfo.showClass
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.classLabel || 'Class')}</span><span class="field-value">${esc(data.student.currentClass)}</span></div>`
      : '',
    studentInfo.showSessionAndTerm
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.sessionAndTermLabel || 'Session / Term')}</span><span class="field-value">${esc(`${data.term.sessionName} • ${data.term.name}`)}</span></div>`
      : '',
    studentInfo.showGender && data.student.gender
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.genderLabel || 'Gender')}</span><span class="field-value">${esc(data.student.gender)}</span></div>`
      : '',
    studentInfo.showDateOfBirth && data.student.dateOfBirth
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.dateOfBirthLabel || 'Date of Birth')}</span><span class="field-value">${esc(data.student.dateOfBirth)}</span></div>`
      : '',
    studentInfo.showTotalStudentsInClass && data.student.totalStudentsInClass
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.totalStudentsInClassLabel || 'Class Size')}</span><span class="field-value">${data.student.totalStudentsInClass} students</span></div>`
      : '',
    studentInfo.showClassPosition && data.result.position
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.classPositionLabel || 'Position')}</span><span class="field-value font-bold" style="color:${colors.primaryColor};">${getDisplayPosition(data.result.position)}</span></div>`
      : '',
    studentInfo.showClassTeacher && data.staff.classTeacherName
      ? `<div class="field-item"><span class="field-label">${esc(studentInfo.classTeacherLabel || 'Form Teacher')}</span><span class="field-value">${esc(data.staff.classTeacherName)}</span></div>`
      : '',
  ].map((html, index) => ({
    key: [
      'name',
      'admissionNumber',
      'class',
      'sessionAndTerm',
      'gender',
      'dateOfBirth',
      'totalStudentsInClass',
      'position',
      'classTeacher',
    ][index],
    html,
  }));
  const order = new Map(
    studentInfo.fieldsOrder.map((field, index) => [field, index]),
  );
  const orderedFields = fields
    .filter((field) => Boolean(field.html))
    .sort((a, b) => (order.get(a.key) ?? 999) - (order.get(b.key) ?? 999))
    .map((field) => field.html)
    .join('');
  return `<div class="student-info-panel" style="border-color:${colors.borderColor};">${studentInfo.showPassportPhoto ? `<div class="student-photo-col ${studentInfo.photoPosition === 'right' ? 'order-last' : ''}">${data.student.passportPhotoUrl ? `<img src="${esc(data.student.passportPhotoUrl)}" class="student-photo" alt="Photo" />` : '<div class="student-photo-placeholder">Passport</div>'}</div>` : ''}<div class="student-fields-grid ${studentInfo.layoutStyle || 'grid'}">${orderedFields}</div></div>`;
};

const renderTable = (
  ctx: ReportCardRenderContext,
  subjects: SubjectScoreData[],
  subsequent: boolean,
): string => {
  const { tableCfg, visibleColumns, colors } = ctx;
  const paddingClass =
    tableCfg.cellPadding === 'compact'
      ? 'pad-compact'
      : tableCfg.cellPadding === 'relaxed'
        ? 'pad-relaxed'
        : 'pad-normal';
  const fontClass =
    tableCfg.fontSize === 'xs'
      ? 'font-xs'
      : tableCfg.fontSize === 'md'
        ? 'font-md'
        : 'font-sm';
  const cells = (subject: SubjectScoreData) =>
    visibleColumns
      .map((col) => {
        let content = '—';
        if (col.type === 'subject')
          content = `<span class="subject-name">${esc(subject.name)}</span>`;
        else if (col.type === 'component') {
          const score =
            col.componentIndex === undefined
              ? subject.componentScores?.find(
                  (s) =>
                    getComponentMatchScore(
                      s.component,
                      col.componentKey || col.label,
                    ) > 0,
                )
              : subject.componentScores?.[col.componentIndex];
          content = score?.score != null ? esc(score.score) : '—';
        } else if (col.type === 'total')
          content =
            subject.totalScore != null
              ? `<strong>${esc(subject.totalScore)}</strong>`
              : '—';
        else if (col.type === 'grade')
          content = subject.grade
            ? `<span class="grade-pill font-bold" style="color:${colors.primaryColor};">${esc(subject.grade)}</span>`
            : '—';
        else if (col.type === 'remark')
          content = esc(getGradeRemark(subject.grade));
        else if (col.type === 'classAverage')
          content =
            subject.classAverage != null ? esc(subject.classAverage) : '—';
        else if (col.type === 'highestScore')
          content =
            subject.highestScore != null ? esc(subject.highestScore) : '—';
        else if (col.type === 'lowestScore')
          content =
            subject.lowestScore != null ? esc(subject.lowestScore) : '—';
        else if (col.type === 'position')
          content =
            subject.position != null
              ? esc(getDisplayPosition(subject.position))
              : '—';
        return `<td style="text-align:${col.align || 'center'};border-color:${colors.borderColor};" class="${col.bold ? 'font-bold' : ''}">${content}</td>`;
      })
      .join('');
  const header =
    !subsequent || ctx.layout.repeatTableHeadersOnSubsequentPages
      ? `<thead><tr style="background:${colors.tableHeaderBg};color:${colors.tableHeaderText};">${visibleColumns.map((c) => `<th style="${safeWidth(c.widthPercent) ? `width:${safeWidth(c.widthPercent)}%;` : ''}text-align:${c.align || 'center'};" class="${c.bold ? 'font-bold' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>`
      : '';
  const renderTableMarkup = (tableSubjects: SubjectScoreData[]) =>
    `<table class="results-table ${paddingClass} ${fontClass}" style="border-color:${colors.borderColor};color:${colors.textColor};">${header}<tbody>${tableSubjects.map((s, i) => `<tr style="background:${i % 2 ? colors.altRowBg : colors.rowBg};">${cells(s)}</tr>`).join('')}</tbody></table>`;
  const tableMarkup =
    ctx.layout.tablePaginationMode === 'compact-two-column' &&
    subjects.length > 1
      ? `<div class="compact-two-column-tables">${renderTableMarkup(subjects.slice(0, Math.ceil(subjects.length / 2)))}${renderTableMarkup(subjects.slice(Math.ceil(subjects.length / 2)))}</div>`
      : renderTableMarkup(subjects);
  return `<div class="results-table-container">${subsequent ? `<div class="continuation-banner" style="color:${colors.primaryColor};">Results continuation</div>` : ''}${tableMarkup}</div>`;
};

const renderSummary = (ctx: ReportCardRenderContext): string => {
  const {
    data,
    summary,
    colors,
    totalMarks,
    avgMarks,
    subjectsOffered,
    subjectsPassed,
    subjectsFailed,
  } = ctx;
  const item = (show: boolean, label: string, value: string | number) =>
    show
      ? `<div class="summary-card"><div class="stat-label">${esc(label)}</div><div class="stat-value font-mono font-bold" style="color:${colors.primaryColor};">${esc(value)}</div></div>`
      : '';
  return `<div class="summary-section"><div class="summary-strip">${item(summary.showTotalScore, summary.totalScoreLabel, totalMarks)}${item(summary.showAverageScore, summary.averageScoreLabel, avgMarks)}${item(summary.showOverallGrade, summary.overallGradeLabel, data.result.overallGrade || '—')}${item(summary.showOverallPosition && !!data.result.position, summary.overallPositionLabel, getDisplayPosition(data.result.position))}${item(summary.showSubjectsOffered, summary.subjectsOfferedLabel, subjectsOffered)}${item(summary.showSubjectsPassed, summary.subjectsPassedLabel, subjectsPassed)}${item(summary.showSubjectsFailed, summary.subjectsFailedLabel, subjectsFailed)}${item(summary.showClassAverage, summary.classAverageLabel, data.result.classAverage != null ? `${data.result.classAverage}%` : '—')}${item(summary.showAttendanceSummary, summary.attendanceLabel, data.attendance.percentage != null ? `${data.attendance.percentage}%` : `${data.attendance.daysPresent}/${data.term.totalSchoolDays || 65}`)}${item(summary.showNextTermResumption, summary.nextTermResumptionLabel, summary.resumptionDateText || 'Next Term')}</div></div>`;
};

const renderComments = (ctx: ReportCardRenderContext): string =>
  `<div class="remarks-grid">${ctx.comments.showClassTeacherRemark ? `<div class="remark-box"><div class="remark-header" style="color:${ctx.colors.primaryColor};">${esc(ctx.comments.classTeacherRemarkTitle)}</div><div class="remark-content">${esc(ctx.data.result.classTeacherRemark || 'Satisfactory academic output and engagement.')}</div></div>` : ''}${ctx.comments.showPrincipalRemark ? `<div class="remark-box"><div class="remark-header" style="color:${ctx.colors.primaryColor};">${esc(ctx.comments.principalRemarkTitle)}</div><div class="remark-content">${esc(ctx.data.result.principalRemark || 'Promoted to the next class.')}</div></div>` : ''}${ctx.comments.showCustomComment ? `<div class="remark-box"><div class="remark-header">${esc(ctx.comments.customCommentTitle || 'Comment')}</div><div class="remark-content">${esc(ctx.comments.customCommentText || '')}</div></div>` : ''}</div>`;

const renderSignatures = (ctx: ReportCardRenderContext): string =>
  ctx.comments.showSignatures
    ? `<div class="signatures-row">${ctx.comments.showClassTeacherSignature ? `<div class="sig-block"><div class="sig-line">${esc(ctx.data.staff.classTeacherName || '')}</div><div class="sig-role">${esc(ctx.comments.classTeacherRoleLabel)}</div></div>` : ''}${ctx.comments.showStamp ? `<div class="sig-stamp stamp-${ctx.comments.stampPosition || 'center'}">${ctx.data.school.stampUrl ? `<img src="${esc(ctx.data.school.stampUrl)}" alt="Stamp" class="stamp-image" />` : `<div class="stamp-box" style="color:${ctx.colors.primaryColor};">OFFICIAL SEAL</div>`}</div>` : ''}${ctx.comments.showPrincipalSignature ? `<div class="sig-block"><div class="sig-line">${esc(ctx.data.staff.principalName || 'Principal')}</div><div class="sig-role">${esc(ctx.comments.principalRoleLabel)}</div></div>` : ''}</div>`
    : '';

const renderFooter = (
  ctx: ReportCardRenderContext,
  pageIndex: number,
  total: number,
): string =>
  `<div class="report-footer" style="text-align:${ctx.footer.footerAlignment || 'center'};">${ctx.footer.showSchoolMotto && ctx.footer.schoolMottoText ? `<div class="footer-motto">“${esc(ctx.footer.schoolMottoText)}”</div>` : ''}${ctx.footer.showFooter && ctx.footer.footerText ? `<div class="footer-text">${esc(ctx.footer.footerText)}</div>` : ''}${ctx.footer.showDisclaimer && ctx.footer.disclaimerText ? `<div class="footer-disclaimer">${esc(ctx.footer.disclaimerText)}</div>` : ''}${ctx.comments.showDate ? `<div class="footer-date">${esc(ctx.comments.dateLabel || 'Date Issued')}: ${esc(new Date().toLocaleDateString())}</div>` : ''}${ctx.footer.showPageNumbering ? `<div class="footer-page-number font-mono">${ctx.footer.pageNumberFormat === 'X of Y' ? `${pageIndex + 1} of ${total}` : `Page ${pageIndex + 1}`}</div>` : ''}</div>`;

// ---------------------------------------------------------------------------
// Style block (single <style> for the whole document)
// ---------------------------------------------------------------------------

export const renderReportCardStyles = (
  ctx: ReportCardRenderContext,
): string => {
  const { colors, layout, branding } = ctx;
  const { pageWidthMm, pageHeightMm } = ctx;
  const tableBorder = `${ctx.tableCfg.showBorders ? 1 : 0}px ${ctx.tableCfg.borderStyle || 'solid'} ${colors.borderColor}`;
  const baseFontSize =
    layout.fontScale === 'sm'
      ? '10px'
      : layout.fontScale === 'lg'
        ? '12px'
        : '11px';
  return `
* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  scrollbar-width: none !important;
  -ms-overflow-style: none !important;
}
*::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
  background: transparent !important;
}
html, body {
  scrollbar-width: none !important;
  -ms-overflow-style: none !important;
  font-family: ${safeFontFamily(branding.fontFamily)};
  color: ${colors.textColor};
  font-size: ${baseFontSize};
  background: #EFEFEF;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
html::-webkit-scrollbar, body::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
  background: transparent !important;
}
@page {
  size: ${layout.paperSize || 'A4'} ${layout.orientation || 'portrait'};
  margin: 0;
}
.page-sheet {
  page-break-after: always;
  break-inside: avoid;
  background: #FFFFFF;
  width: ${pageWidthMm}mm;
  height: ${pageHeightMm}mm;
  overflow: hidden;
  box-sizing: border-box;
  margin: 0;
  display: flex;
  flex-direction: column;
}
.page-sheet:last-child {
  page-break-after: auto;
}
.page-content-box {
  border: 1px solid ${colors.borderColor};
  height: 100%;
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: 0;
}
.report-header {
  border: 1px solid ${colors.borderColor};
  padding: 12px 14px;
  margin-bottom: 10px;
}
.header-inner {
  display: flex;
  align-items: center;
  gap: 14px;
}
.header-center {
  flex-direction: column;
  text-align: center;
  justify-content: center;
}
.header-right {
  flex-direction: row-reverse;
  text-align: right;
}
.logo-center .school-logo-wrap { margin-inline: auto; }
.logo-right .school-logo-wrap { order: 2; }
.school-logo-wrap {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.school-logo {
  max-width: 100%;
  height: auto;
  max-height: 72px;
  object-fit: contain;
}
.school-details {
  flex: 1;
  min-width: 0;
}
.school-name {
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
  text-transform: uppercase;
}
.school-address, .school-contact {
  font-size: 11px;
  opacity: 0.85;
  margin-top: 2px;
}
.school-motto-banner {
  font-size: 10.5px;
  font-style: italic;
  margin-top: 3px;
  opacity: 0.9;
}
.report-title-badge {
  display: inline-block;
  color: #FFFFFF;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 3px 10px;
  margin-top: 6px;
}
.term-session-badge {
  font-size: 10.5px;
  font-weight: 600;
  margin-top: 4px;
  text-transform: uppercase;
}
.student-info-panel {
  border: ${tableBorder};
  padding: 8px 12px;
  margin-bottom: 10px;
  display: flex;
  align-items: center;
  gap: 12px;
  background: ${colors.secondaryColor};
}
.student-photo-col {
  flex-shrink: 0;
}
.student-photo {
  width: 54px;
  height: 64px;
  object-fit: cover;
  border: 1px solid ${colors.borderColor};
}
.student-photo-placeholder {
  width: 54px;
  height: 64px;
  border: 1px dashed ${colors.borderColor};
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  color: #888;
}
.student-fields-grid {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px 12px;
}
.field-item {
  display: flex;
  flex-direction: column;
}
.field-label {
  font-size: 9px;
  text-transform: uppercase;
  color: #666;
  letter-spacing: 0.04em;
}
.field-value {
  font-size: 11.5px;
  color: #111;
}
.font-bold { font-weight: 600; }
.font-mono { font-family: 'IBM Plex Mono', monospace; }
.results-table-container {
  margin-bottom: 10px;
  flex: 1;
}
.continuation-banner {
  font-size: 11px;
  font-weight: 600;
  margin-bottom: 6px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.results-table {
  width: 100%;
  border-collapse: collapse;
  border: ${tableBorder};
}
.results-table th, .results-table td {
  border: ${tableBorder};
}
.compact-two-column-tables {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
}
.pad-compact th, .pad-compact td { padding: 4px 6px; }
.pad-normal th, .pad-normal td { padding: 6px 8px; }
.pad-relaxed th, .pad-relaxed td { padding: 8px 10px; }
.font-xs { font-size: 10px; }
.font-sm { font-size: 11px; }
.font-md { font-size: 12px; }
.subject-name { font-weight: 500; }
.grade-pill { font-size: 11px; }
.summary-section {
  margin-bottom: 10px;
}
.summary-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(80px, 1fr));
  gap: 6px;
}
.summary-card {
  border: ${tableBorder};
  padding: 6px 8px;
  text-align: center;
  background: ${colors.secondaryColor};
}
.stat-label {
  font-size: 9px;
  text-transform: uppercase;
  color: #666;
  margin-bottom: 2px;
}
.stat-value {
  font-size: 13px;
}
.text-success { color: #146356; }
.remarks-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 10px;
}
.remark-box {
  border: 1px solid ${colors.borderColor};
  padding: 8px 10px;
  background: #FFFFFF;
  min-height: 52px;
}
.remark-header {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 4px;
}
.remark-content {
  font-size: 10.5px;
  line-height: 1.35;
  font-style: italic;
}
.signatures-row {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  padding: 8px 0;
  margin-bottom: 8px;
}
.sig-block {
  width: 140px;
  text-align: center;
}
.sig-line {
  border-bottom: 1px solid ${colors.borderColor};
  padding-bottom: 4px;
  font-size: 11px;
  font-weight: 600;
  min-height: 20px;
}
.sig-role {
  font-size: 9.5px;
  text-transform: uppercase;
  color: #666;
  margin-top: 3px;
}
.sig-stamp {
  width: 80px;
  text-align: center;
}
.stamp-box {
  border: 1px dashed ${colors.borderColor};
  padding: 8px 4px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.05em;
}
.stamp-image {
  max-width: 70px;
  max-height: 60px;
  object-fit: contain;
}
.report-footer {
  border-top: 1px solid ${colors.borderColor};
  padding-top: 6px;
  font-size: 9.5px;
  color: #777;
  margin-top: auto;
}
.footer-motto {
  font-style: italic;
  font-weight: 500;
  margin-bottom: 2px;
}
.footer-page-number {
  margin-top: 2px;
  font-size: 9px;
}
`;
};

// ---------------------------------------------------------------------------
// Body content (one page-sheet per logical page, concatenated)
// ---------------------------------------------------------------------------

export const renderReportCardBody = (ctx: ReportCardRenderContext): string => {
  const { layout, subjectPages, totalPages } = ctx;

  const pagesHtml = subjectPages.map((pageSubjects, pIdx) => {
    const isFirstPage = pIdx === 0;
    const isLastPage = pIdx === totalPages - 1;
    const sections: Record<string, string> = {
      header:
        isFirstPage || layout.repeatStudentInfoOnSubsequentPages
          ? ctx.renderHeader()
          : '',
      studentInfo:
        isFirstPage || layout.repeatStudentInfoOnSubsequentPages
          ? ctx.renderStudentInfo()
          : '',
      resultsTable: ctx.renderTable(pageSubjects, !isFirstPage),
      summary: isLastPage ? ctx.renderSummary() : '',
      comments: isLastPage ? ctx.renderComments() : '',
      signatures: isLastPage ? ctx.renderSignatures() : '',
      footer: ctx.renderFooter(pIdx, totalPages),
    };
    const orderedSections = ctx.cfg.sectionsOrder
      .map((section) => sections[section] || '')
      .join('');

    return `
        <div class="page-sheet" style="width:${ctx.pageWidthMm}mm;height:${ctx.pageHeightMm}mm;overflow:hidden;box-sizing:border-box;padding:${layout.marginTopMm ?? 0}mm ${layout.marginRightMm ?? 0}mm ${layout.marginBottomMm ?? 0}mm ${layout.marginLeftMm ?? 0}mm;">
        <div class="page-content-box">
          ${orderedSections}
        </div>
      </div>
    `;
  });

  return pagesHtml.join('');
};

// ---------------------------------------------------------------------------
// Full document composer (single document, single style block)
// ---------------------------------------------------------------------------

export const generateCustomReportCardHtml = (
  data: ReportCardData,
  customConfig?: Partial<ResultTemplateConfig> | null,
): string => {
  const cfg = buildTemplateConfig(data, customConfig);
  const ctx = buildRenderContext(data, cfg);
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${esc(data.student.fullName)} — Academic Report Card</title>
  <style>${renderReportCardStyles(ctx)}</style>
</head>
<body>
  ${renderReportCardBody(ctx)}
</body>
</html>
`;
};
