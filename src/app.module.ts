import { Module } from '@nestjs/common';
import { AppController, RootHealthController } from './app.controller';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { GraphQLUpload } from 'graphql-upload-ts';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { SchoolsModule } from './schools/schools.module';
import { ClassesModule } from './classes/classes.module';
import { SubjectsModule } from './subjects/subjects.module';
import { StudentsModule } from './students/students.module';
import { ResultsModule } from './results/results.module';
import { AttendanceModule } from './attendance/attendance.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PdfModule } from './pdf/pdf.module';
import { UploadModule } from './upload/upload.module';
import { TermsModule } from './terms/terms.module';
import { IdCardsModule } from './id-cards/id-cards.module';
import { MailModule } from './mail/mail.module';
import { AccessModule } from './access/access.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { TimetableModule } from './timetable/timetable.module';
import { FeesModule } from './fees/fees.module';
import { CommunicationModule } from './communication/communication.module';
import { ExpensesModule } from './expenses/expenses.module';
import { MarketingModule } from './marketing/marketing.module';
import { GuardianAccessModule } from './guardian-access/guardian-access.module';
import { GuardianGroupsModule } from './guardian-access/guardian-groups/guardian-groups.module';
import { GuardianDashboardModule } from './guardian-dashboard/guardian-dashboard.module';
import { AutomationModule } from './automation/automation.module';
import { validateEnvironment } from './config/environment.validation';

const isProduction =
  process.env.NODE_ENV === 'production' ||
  process.env.VERCEL_ENV === 'production';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),

    // ThrottlerModule.forRoot([
    //   {
    //     name: 'default',
    //     ttl: 60000,
    //     limit: 100,
    //   },
    // ]),

    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const databaseUrl = config.get<string>('DATABASE_URL');
        const host =
          config.get<string>('SUPABASE_DB_HOST') ||
          config.get<string>('DB_HOST') ||
          '';
        let endpointId = host.includes('neon.tech')
          ? host.split('.')[0]
          : undefined;

        if (!endpointId && databaseUrl && databaseUrl.includes('neon.tech')) {
          try {
            const urlObj = new URL(databaseUrl);
            if (urlObj.hostname.includes('neon.tech')) {
              endpointId = urlObj.hostname.split('.')[0];
            }
          } catch {
            // ignore invalid URL fallback
          }
        }

        return {
          type: 'postgres',
          retryAttempts: 3,
          retryDelay: 1000,
          ...(databaseUrl
            ? { url: databaseUrl }
            : {
                host,
                port:
                  config.get<number>('SUPABASE_DB_PORT') ||
                  config.get<number>('DB_PORT') ||
                  5432,
                database:
                  config.get<string>('SUPABASE_DB_NAME') ||
                  config.get<string>('DB_NAME'),
                username:
                  config.get<string>('SUPABASE_DB_USER') ||
                  config.get<string>('DB_USER'),
                password:
                  config.get<string>('SUPABASE_DB_PASSWORD') ||
                  config.get<string>('DB_PASSWORD'),
              }),
          extra: {
            ...(endpointId ? { options: `endpoint=${endpointId}` } : {}),
            // Neon may need time to wake a suspended compute after idle periods.
            connectionTimeoutMillis: 30000,
            idleTimeoutMillis: 60000,
            max: 5,
            keepAlive: true,
            keepAliveInitialDelayMillis: 10000,
          },
          ssl: {
            rejectUnauthorized:
              config.get<string>('DATABASE_SSL_REJECT_UNAUTHORIZED') !==
              'false',
          },
          synchronize: false,
          autoLoadEntities: true,
          migrationsRun: false,
          migrations: [__dirname + '/migrations/*{.ts,.js}'],
        };
      },
    }),

    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: process.env.VERCEL ? true : 'schema.gql',
      sortSchema: true,
      resolvers: { Upload: GraphQLUpload },
      playground: !isProduction,
      introspection: !isProduction,
      csrfPrevention: true,
      context: ({ req }: { req: Request }) => ({ req }),
    }),

    AutomationModule,
    AuthModule,
    UsersModule,
    SchoolsModule,
    ClassesModule,
    SubjectsModule,
    StudentsModule,
    ResultsModule,
    AttendanceModule,
    NotificationsModule,
    PdfModule,
    UploadModule,
    TermsModule,
    IdCardsModule,
    MailModule,
    AccessModule,
    DashboardModule,
    TimetableModule,
    FeesModule,
    CommunicationModule,
    ExpensesModule,
    MarketingModule,
    GuardianAccessModule,
    GuardianGroupsModule,
    GuardianDashboardModule,
  ],
  controllers: [AppController, RootHealthController],
  providers: [
    // {
    //   provide: APP_GUARD,
    //   useClass: GqlThrottlerGuard,
    // },
  ],
})
export class AppModule {}
