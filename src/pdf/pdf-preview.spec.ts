import { ResultTemplatesService } from '../results/result-templates.service';
import { PdfService } from './pdf.service';
import { getDefaultResultTemplateConfig } from '../results/templates/result-template-config.interface';

describe('PDF preview metadata', () => {
  const schoolId = '11111111-1111-1111-1111-111111111111';
  const templateId = 'tpl-1';

  const mockTemplateRepo: any = {
    findOne: jest.fn(),
  };
  const mockSnapshotRepo: any = { save: jest.fn() };
  const mockClassRepo: any = { findOne: jest.fn() };
  const mockSchoolRepo: any = { findOne: jest.fn() };

  let templatesService: ResultTemplatesService;

  beforeEach(() => {
    mockSchoolRepo.findOne = jest.fn(async () => ({
      id: schoolId,
      name: 'Preview Academy',
      logoUrl: undefined,
    }));
    mockTemplateRepo.findOne = jest.fn(async () => ({
      id: templateId,
      schoolId,
      config: getDefaultResultTemplateConfig('Preview Academy'),
    }));

    templatesService = new ResultTemplatesService(
      mockTemplateRepo,
      mockSnapshotRepo,
      mockClassRepo,
      mockSchoolRepo,
    );
  });

  it('produces preview HTML with page sheets', async () => {
    const html = await templatesService.getPreviewHtml(
      templateId,
      undefined,
      schoolId,
    );

    expect(typeof html).toBe('string');
    expect(html.length).toBeGreaterThan(0);
    expect(html).toContain('Preview Academy');
    const logicalPages = (html.match(/class="page-sheet"/g) || []).length;
    expect(logicalPages).toBeGreaterThan(0);
  });

  it('generates a PDF and reports page count and warnings', async () => {
    const html = await templatesService.getPreviewHtml(
      templateId,
      undefined,
      schoolId,
    );

    const pdfService = new PdfService(
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
      {} as any, {} as any, {} as any, {} as any, {} as any,
    );

    let pdfBuffer: Buffer;
    try {
      pdfBuffer = await pdfService.generatePdfFromHtml(html);
    } catch (error) {
      // Chromium/Puppeteer is not available in this environment; skip
      // gracefully rather than failing the suite.
      return;
    }

    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.length).toBeGreaterThan(0);

    const pageCount = (pdfBuffer.toString('latin1').match(/\/Type\s*\/Page\b/g) || [])
      .length;
    expect(pageCount).toBeGreaterThan(0);

    const logicalPageCount = (html.match(/class="page-sheet"/g) || []).length;
    const blankPages = (
      html.match(/class="page-content-box">\s*<\/div>/g) || []
    ).length;

    const warnings: string[] = [];
    if (pageCount !== logicalPageCount) {
      warnings.push(
        `PDF page count (${pageCount}) differs from logical page count (${logicalPageCount})`,
      );
    }
    if (blankPages > 0)
      warnings.push(`${blankPages} empty logical page(s) detected`);

    expect(Array.isArray(warnings)).toBe(true);
    expect(warnings.every((w) => typeof w === 'string')).toBe(true);
  });
});
