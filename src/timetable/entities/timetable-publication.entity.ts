import { Entity, Column, Unique } from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';

@Entity('timetable_publications')
@Unique('UQ_timetable_publications_school_term_class', [
  'schoolId',
  'termId',
  'classId',
])
export class TimetablePublication extends BaseEntity {
  @Column({ type: 'uuid' })
  schoolId!: string;

  @Column({ type: 'uuid' })
  termId!: string;

  @Column({ type: 'uuid' })
  classId!: string;

  @Column({ type: 'boolean', default: false })
  isPublished!: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  publishedAt?: Date | null;

  @Column({ type: 'uuid', nullable: true })
  publishedById?: string | null;
}
