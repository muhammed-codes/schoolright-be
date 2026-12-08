import { ValidationPipe } from '@nestjs/common';
import {
  AssignTemplateToClassesInput,
  CreateResultTemplateInput,
  UpdateResultTemplateInput,
} from './dto/result-template.input';
import { getDefaultResultTemplateConfig } from './templates/result-template-config.interface';

describe('ResultTemplate DTOs under global ValidationPipe(whitelist: true)', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true });

  it('preserves config, name, isDefault, and assignedClassIds on CreateResultTemplateInput', async () => {
    const customConfig = getDefaultResultTemplateConfig('Akademiyya');
    customConfig.branding.primaryColor = '#112233';
    customConfig.branding.reportTitle = 'Custom Terminal Report';

    const result = (await pipe.transform(
      {
        name: 'Primary Term Report',
        description: 'For primary classes',
        isDefault: true,
        assignedClassIds: ['11111111-1111-4111-8111-111111111111'],
        config: customConfig,
      },
      { type: 'body', metatype: CreateResultTemplateInput },
    )) as CreateResultTemplateInput;

    expect(result.name).toBe('Primary Term Report');
    expect(result.description).toBe('For primary classes');
    expect(result.isDefault).toBe(true);
    expect(result.assignedClassIds).toEqual([
      '11111111-1111-4111-8111-111111111111',
    ]);
    expect(result.config?.branding.primaryColor).toBe('#112233');
    expect(result.config?.branding.reportTitle).toBe('Custom Terminal Report');
  });

  it('preserves config and metadata fields on UpdateResultTemplateInput', async () => {
    const customConfig = getDefaultResultTemplateConfig('Akademiyya');
    customConfig.branding.accentColor = '#445566';

    const result = (await pipe.transform(
      {
        name: 'Updated Template',
        isActive: true,
        isDefault: false,
        config: customConfig,
      },
      { type: 'body', metatype: UpdateResultTemplateInput },
    )) as UpdateResultTemplateInput;

    expect(result.name).toBe('Updated Template');
    expect(result.isActive).toBe(true);
    expect(result.isDefault).toBe(false);
    expect(result.config?.branding.accentColor).toBe('#445566');
  });

  it('preserves templateId, classIds, and setAsSchoolDefault on AssignTemplateToClassesInput', async () => {
    const templateId = '11111111-1111-4111-8111-111111111111';
    const classIds = [
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ];

    const result = (await pipe.transform(
      {
        templateId,
        classIds,
        setAsSchoolDefault: true,
      },
      { type: 'body', metatype: AssignTemplateToClassesInput },
    )) as AssignTemplateToClassesInput;

    expect(result.templateId).toBe(templateId);
    expect(result.classIds).toEqual(classIds);
    expect(result.setAsSchoolDefault).toBe(true);
  });
});
