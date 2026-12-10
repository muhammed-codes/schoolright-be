export interface SubjectScoreData {
  name: string;
  scoreComponents: ScoreComponentData[];
  componentScores: {
    component: string;
    maxScore: number;
    score: number | null;
  }[];
  totalScore: number | null;
  grade: string | null;
  classAverage?: number | null;
  highestScore?: number | null;
  lowestScore?: number | null;
  position?: number | null;
}

export interface ScoreComponentData {
  component: string;
  maxScore: number;
}

export interface ReportCardData {
  school: {
    name: string;
    logoUrl: string | null;
    stampUrl: string | null;
    address: string | null;
    defaultReportTemplate: string | null;
  };
  student: {
    fullName: string;
    admissionNumber: string;
    passportPhotoUrl: string | null;
    currentClass: string;
    gender?: string | null;
    dateOfBirth?: string | null;
    totalStudentsInClass?: number | null;
  };
  term: {
    name: string;
    sessionName: string;
    totalSchoolDays: number;
  };
  result: {
    totalScore: number | null;
    percentage: number | null;
    position: number | null;
    classTeacherRemark: string | null;
    principalRemark: string | null;
    overallGrade?: string | null;
    classAverage?: number | null;
  };
  scoreComponents: ScoreComponentData[];
  subjectScores: SubjectScoreData[];
  attendance: {
    daysPresent: number;
    daysAbsent: number;
    daysLate: number;
    percentage?: number | null;
  };
  staff: {
    classTeacherName: string | null;
    principalName: string | null;
  };
}
