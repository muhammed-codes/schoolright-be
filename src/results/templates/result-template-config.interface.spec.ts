import {
  getDefaultResultTemplateConfig,
  normalizeResultTemplateConfig,
} from './result-template-config.interface';

describe('result template config normalization', () => {
  it('deep-merges nested overrides and preserves default columns', () => {
    const config = normalizeResultTemplateConfig({
      branding: { reportTitle: 'Custom report' } as never,
      resultsTable: { headerTextColor: '#112233' } as never,
    });

    expect(config.schemaVersion).toBe(1);
    expect(config.branding.reportTitle).toBe('Custom report');
    expect(config.resultsTable.headerTextColor).toBe('#112233');
    expect(config.resultsTable.columns).toEqual(
      getDefaultResultTemplateConfig().resultsTable.columns,
    );
  });

  it('rejects unsafe colours, fonts, and dimensions', () => {
    expect(() =>
      normalizeResultTemplateConfig({
        branding: { primaryColor: 'red' } as never,
      }),
    ).toThrow('six-digit hex');
    expect(() =>
      normalizeResultTemplateConfig({
        branding: { fontFamily: 'Comic Sans MS' } as never,
      }),
    ).toThrow('approved font family');
    expect(() =>
      normalizeResultTemplateConfig({
        pageLayout: { marginTopMm: 51 } as never,
      }),
    ).toThrow('between 0 and 50mm');
  });
});
