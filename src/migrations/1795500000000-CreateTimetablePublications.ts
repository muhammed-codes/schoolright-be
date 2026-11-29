import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTimetablePublications1795500000000
  implements MigrationInterface
{
  name = 'CreateTimetablePublications1795500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "timetable_publications" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "schoolId" uuid NOT NULL,
        "termId" uuid NOT NULL,
        "classId" uuid NOT NULL,
        "isPublished" boolean NOT NULL DEFAULT false,
        "publishedAt" TIMESTAMP WITH TIME ZONE,
        "publishedById" uuid,
        CONSTRAINT "PK_timetable_publications" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_timetable_publications_school_term_class"
          UNIQUE ("schoolId", "termId", "classId"),
        CONSTRAINT "FK_timetable_publications_school"
          FOREIGN KEY ("schoolId") REFERENCES "schools"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_timetable_publications_term"
          FOREIGN KEY ("termId") REFERENCES "terms"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_timetable_publications_class"
          FOREIGN KEY ("classId") REFERENCES "classes"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_timetable_publications_publisher"
          FOREIGN KEY ("publishedById") REFERENCES "users"("id") ON DELETE SET NULL
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "timetable_publications";`);
  }
}
