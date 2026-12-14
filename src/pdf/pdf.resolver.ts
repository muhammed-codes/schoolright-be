import { Resolver, Mutation, Query, Args } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { PdfService } from './pdf.service';
import { JwtAuthGuard, PermissionGuard, RolesGuard } from '../common/guards';
import { CurrentUser, RequirePermission, Roles } from '../common/decorators';
import { UserRole } from '../common/enums';
import { AppResource } from '../access/enums/resource.enum';
import { PermissionAction } from '../access/enums/permission-action.enum';
import { GraphQLJSONObject } from '../common/scalars/json-object.scalar';
import { ResultTemplatesService } from '../results/result-templates.service';
import { ResultTemplateConfig } from '../results/templates/result-template-config.interface';

const PARENT_AND_STAFF_ROLES: UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.SCHOOL_ADMIN,
  UserRole.PRINCIPAL,
  UserRole.VICE_PRINCIPAL,
  UserRole.CLASS_TEACHER,
  UserRole.PARENT,
];

@Resolver()
export class PdfResolver {
  constructor(
    private readonly pdfService: PdfService,
    private readonly templatesService: ResultTemplatesService,
  ) {}

  @Query(() => GraphQLJSONObject)
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionGuard)
  @Roles(...PARENT_AND_STAFF_ROLES)
  @RequirePermission(AppResource.RESULTS, PermissionAction.READ)
  async previewReportCardPdf(
    @Args('templateId', { type: () => String, nullable: true })
    templateId: string | undefined,
    @Args('config', { type: () => GraphQLJSONObject, nullable: true })
    config: ResultTemplateConfig | undefined,
    @CurrentUser() user: { schoolId: string },
  ): Promise<{ pdfDataUri: string; pageCount: number; warnings: string[] }> {
    const html = await this.templatesService.getPreviewHtml(
      templateId,
      config,
      user.schoolId,
    );
    const pdf = await this.pdfService.generatePdfFromHtml(html);
    const pageCount = (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || [])
      .length;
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
    return {
      pdfDataUri: `data:application/pdf;base64,${pdf.toString('base64')}`,
      pageCount,
      warnings,
    };
  }

  @Mutation(() => String)
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionGuard)
  @Roles(...PARENT_AND_STAFF_ROLES)
  @RequirePermission(AppResource.RESULTS, PermissionAction.READ)
  generateReportCard(
    @Args('studentResultId') studentResultId: string,
    @CurrentUser() user: { sub: string; schoolId: string; role: UserRole },
  ) {
    return this.pdfService.generateReportCard(
      studentResultId,
      user.sub,
      user.schoolId,
      user.role,
    );
  }

  @Mutation(() => String)
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionGuard)
  @Roles(...PARENT_AND_STAFF_ROLES)
  @RequirePermission(AppResource.RESULTS, PermissionAction.READ)
  generateReportCardPdf(
    @Args('studentResultId') studentResultId: string,
    @CurrentUser() user: { sub: string; schoolId: string; role: UserRole },
  ) {
    return this.pdfService.generateReportCardPdf(
      studentResultId,
      user.sub,
      user.schoolId,
      user.role,
    );
  }

  @Mutation(() => String)
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionGuard)
  @RequirePermission(AppResource.RESULTS, PermissionAction.READ)
  generateBulkReportCards(
    @Args('resultSheetId') resultSheetId: string,
    @CurrentUser() user: { sub: string; schoolId: string; role: UserRole },
  ) {
    return this.pdfService.generateBulkReportCards(
      resultSheetId,
      user.sub,
      user.schoolId,
      user.role,
    );
  }
}
