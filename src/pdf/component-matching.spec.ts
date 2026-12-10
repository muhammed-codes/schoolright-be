import {
  normalizeComponentKey,
  resolveEffectiveScoreComponents,
  resolveSubjectComponentScores,
} from './utils/component-matching.util';
import { generateCustomReportCardHtml } from './templates/custom-report-card.template';
import { getRealisticDummyReportCardData } from '../results/templates/dummy-preview-data';

describe('Report card dynamic assessment component matching', () => {
  const toSafeNumber = (v: unknown) => Number(v) || 0;

  it('normalizes punctuation, spaces, and parenthetical max-score suffixes', () => {
    expect(normalizeComponentKey('C.A. 1 (20)')).toBe('ca1');
    expect(normalizeComponentKey('CA_1/20')).toBe('ca1');
    expect(normalizeComponentKey('  1st   Test  (15) ')).toBe('1sttest');
  });

  it('matches alias variants like 1st CA / 2nd Test / Examination to CA 1 / CA 2 / Exam', () => {
    const configured = [
      { component: 'CA 1', maxScore: 20 },
      { component: 'CA 2', maxScore: 20 },
      { component: 'Exam', maxScore: 60 },
    ];
    const resolved = resolveSubjectComponentScores(
      configured,
      [
        { component: '1st CA (20)', score: 17 },
        { component: '2nd Test', score: 16 },
        { component: 'Examination', score: 52 },
      ],
      toSafeNumber,
    );

    expect(resolved.map((r) => r.score)).toEqual([17, 16, 52]);
  });

  it('uses positional fallback when a component was renamed after scores were entered', () => {
    const configured = [
      { component: 'Oral Assessment', maxScore: 15 },
      { component: 'Classwork', maxScore: 15 },
      { component: 'Exam', maxScore: 70 },
    ];
    const resolved = resolveSubjectComponentScores(
      configured,
      [
        { component: 'Quiz', score: 14 },
        { component: 'CW', score: 13 },
        { component: 'Exam', score: 61 },
      ],
      toSafeNumber,
    );

    expect(resolved.map((r) => r.score)).toEqual([14, 13, 61]);
  });

  it('derives effective components from saved scores when sheet scoreComponents is empty', () => {
    const effective = resolveEffectiveScoreComponents(
      [],
      [
        [
          { component: 'Midterm', score: 18 },
          { component: 'Project', score: 9 },
          { component: 'Exam', score: 54 },
        ],
      ],
    );
    expect(effective.map((c) => c.component)).toEqual([
      'Midterm',
      'Project',
      'Exam',
    ]);
  });

  it('renders custom 3-component and 4-component sheets dynamically in custom report card template without dashes', () => {
    const base = getRealisticDummyReportCardData();
    const customData = {
      ...base,
      scoreComponents: [
        { component: 'Midterm', maxScore: 15 },
        { component: 'Homework', maxScore: 15 },
        { component: 'Project', maxScore: 10 },
        { component: 'Exam', maxScore: 60 },
      ],
      subjectScores: [
        {
          name: 'Mathematics',
          scoreComponents: [
            { component: 'Midterm', maxScore: 15 },
            { component: 'Homework', maxScore: 15 },
            { component: 'Project', maxScore: 10 },
            { component: 'Exam', maxScore: 60 },
          ],
          componentScores: [
            { component: 'Midterm', maxScore: 15, score: 14 },
            { component: 'Homework', maxScore: 15, score: 13 },
            { component: 'Project', maxScore: 10, score: 9 },
            { component: 'Exam', maxScore: 60, score: 55 },
          ],
          totalScore: 91,
          grade: 'A1',
        },
      ],
    };

    const html = generateCustomReportCardHtml(customData);
    expect(html).toContain('Midterm (15)');
    expect(html).toContain('Homework (15)');
    expect(html).toContain('Project (10)');
    expect(html).toContain('>14<');
    expect(html).toContain('>13<');
    expect(html).toContain('>9<');
    expect(html).toContain('>55<');
    // None of the 4 component cells should render as dash
    const mathRow =
      html.match(/<tr[^>]*>[\s\S]*?Mathematics[\s\S]*?<\/tr>/)?.[0] || '';
    expect(mathRow).not.toContain('>—<');
  });

  it.each([8, 14, 19, 27])(
    'does not create empty logical pages for %i subjects',
    (subjectCount) => {
      const base = getRealisticDummyReportCardData();
      const data = {
        ...base,
        subjectScores: Array.from({ length: subjectCount }, (_, index) => ({
          ...base.subjectScores[index % base.subjectScores.length],
          name: `Subject ${index + 1}${index % 3 === 0 ? ' with a longer descriptive name' : ''}`,
        })),
      };
      const html = generateCustomReportCardHtml(data);
      const sheets = html.match(/class="page-sheet"/g) || [];
      const expectedPages = subjectCount <= 14 ? 1 : 2;
      expect(sheets).toHaveLength(expectedPages);
      expect(html).not.toContain(
        '<div style="page-break-before: always;"></div>',
      );
    },
  );

  it('keeps a three-student bulk composition as one document with three non-empty bodies', () => {
    const base = getRealisticDummyReportCardData();
    const documents = [1, 2, 3].map((student) =>
      generateCustomReportCardHtml({
        ...base,
        student: { ...base.student, fullName: `Student ${student}` },
      }),
    );
    const body = documents
      .map(
        (document) =>
          document.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] || '',
      )
      .join('');
    expect((body.match(/class="page-sheet"/g) || []).length).toBe(3);
    expect(body).not.toContain('page-break-before: always');
  });

  it('honours section ordering and visibility from the normalized config', () => {
    const base = getRealisticDummyReportCardData();
    const html = generateCustomReportCardHtml(base, {
      sectionsOrder: ['resultsTable', 'footer'],
    });

    expect(html).not.toContain('class="report-header"');
    expect(html).not.toContain('class="student-info-panel"');
    expect(html.indexOf('results-table-container')).toBeLessThan(
      html.indexOf('report-footer'),
    );
  });
});
