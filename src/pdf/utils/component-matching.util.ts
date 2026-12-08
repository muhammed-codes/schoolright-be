import {
  ScoreComponentData,
  SubjectScoreData,
} from '../templates/report-card-data.interface';

export type SubjectComponentScoreData =
  SubjectScoreData['componentScores'][number];

export interface RawComponentScore {
  component: string;
  score: number | string | null | undefined;
}

/**
 * Strips parenthetical/slash max-score annotations like "(20)", "/20", "20%"
 * and all non-alphanumeric punctuation so "C.A. 1 (20)", "CA_1", and "ca1"
 * all normalize to "ca1".
 */
export const normalizeComponentKey = (value: unknown): string => {
  const raw =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : '';
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/\/\s*\d+(\.\d+)?/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
};

const CANONICAL_GROUPS: Array<{ group: string; aliases: string[] }> = [
  {
    group: 'ca1',
    aliases: [
      'ca1',
      '1stca',
      'firstca',
      'cat1',
      '1stcat',
      'test1',
      '1sttest',
      'firsttest',
      'continuousassessment1',
      'assessment1',
      '1stassessment',
      'firstassessment',
      'midterm1',
    ],
  },
  {
    group: 'ca2',
    aliases: [
      'ca2',
      '2ndca',
      'secondca',
      'cat2',
      '2ndcat',
      'test2',
      '2ndtest',
      'secondtest',
      'continuousassessment2',
      'assessment2',
      '2ndassessment',
      'secondassessment',
      'midterm2',
    ],
  },
  {
    group: 'ca3',
    aliases: [
      'ca3',
      '3rdca',
      'thirdca',
      'cat3',
      '3rdcat',
      'test3',
      '3rdtest',
      'thirdtest',
      'continuousassessment3',
      'assessment3',
      '3rdassessment',
      'thirdassessment',
    ],
  },
  {
    group: 'ca4',
    aliases: [
      'ca4',
      '4thca',
      'fourthca',
      'cat4',
      'test4',
      '4thtest',
      'fourthtest',
      'continuousassessment4',
      'assessment4',
    ],
  },
  {
    group: 'exam',
    aliases: [
      'exam',
      'exams',
      'examination',
      'examinations',
      'finalexam',
      'finalexamination',
      'termexam',
      'terminalexam',
      'endtermexam',
      'endoftermexam',
      'mainexam',
    ],
  },
  {
    group: 'project',
    aliases: ['project', 'proj', 'termproject', 'practical', 'practicals'],
  },
  {
    group: 'homework',
    aliases: ['homework', 'hw', 'assignment', 'assignments', 'takehome'],
  },
  {
    group: 'classwork',
    aliases: ['classwork', 'cw', 'classactivity', 'participation'],
  },
  {
    group: 'midterm',
    aliases: ['midterm', 'midtermtest', 'midtermexam', 'mtt'],
  },
];

const ALIAS_TO_GROUP = new Map<string, string>();
for (const { group, aliases } of CANONICAL_GROUPS) {
  for (const alias of aliases) {
    ALIAS_TO_GROUP.set(alias, group);
  }
}

export const getCanonicalComponentGroup = (value: unknown): string | null => {
  const normalized = normalizeComponentKey(value);
  if (!normalized) return null;
  return ALIAS_TO_GROUP.get(normalized) ?? null;
};

/**
 * Returns a match strength between two component names:
 * - 3: exact normalized match
 * - 2: canonical alias match (e.g. "1st CA" <-> "CA 1", "Examination" <-> "Exam")
 * - 1: substring match (only when both keys are >= 3 chars and digits match)
 * - 0: no match
 */
export const getComponentMatchScore = (a: unknown, b: unknown): number => {
  const keyA = normalizeComponentKey(a);
  const keyB = normalizeComponentKey(b);
  if (!keyA || !keyB) return 0;
  if (keyA === keyB) return 3;

  const groupA = getCanonicalComponentGroup(keyA);
  const groupB = getCanonicalComponentGroup(keyB);
  if (groupA && groupB && groupA === groupB) return 2;

  // Avoid false-positive substring matches across different numbers (e.g. "ca1" vs "ca2")
  const digitsA = keyA.replace(/\D+/g, '');
  const digitsB = keyB.replace(/\D+/g, '');
  if (digitsA && digitsB && digitsA !== digitsB) return 0;

  if (
    keyA.length >= 3 &&
    keyB.length >= 3 &&
    (keyA.includes(keyB) || keyB.includes(keyA))
  ) {
    return 1;
  }

  return 0;
};

/**
 * Derives the authoritative list of score components for a result sheet.
 * Prefers the sheet's configured scoreComponents; falls back to the ordered
 * union of component names found in actual saved subject scores if empty.
 */
export const resolveEffectiveScoreComponents = (
  sheetComponents:
    | Array<{ component: string; maxScore: number }>
    | null
    | undefined,
  subjectRawScoreLists: Array<RawComponentScore[] | null | undefined>,
): ScoreComponentData[] => {
  const configured = (sheetComponents || [])
    .filter((c) => c && String(c.component ?? '').trim().length > 0)
    .map((c) => ({
      component: String(c.component).trim(),
      maxScore: Number(c.maxScore) || 0,
    }));

  if (configured.length > 0) {
    return configured;
  }

  const derived: ScoreComponentData[] = [];
  const seen = new Set<string>();
  for (const list of subjectRawScoreLists) {
    for (const item of list || []) {
      const key = normalizeComponentKey(item.component);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const numericScore = Number(item.score) || 0;
      derived.push({
        component: String(item.component).trim(),
        maxScore: numericScore > 40 ? 60 : 20,
      });
    }
  }
  return derived;
};

/**
 * Matches a subject's raw component scores against the configured components
 * using a 3-pass lossless algorithm:
 *   1. Exact normalized key match
 *   2. Canonical alias / safe substring match
 *   3. Positional fallback (if a component was renamed after scores were saved)
 * Each raw score is consumed at most once.
 */
export const resolveSubjectComponentScores = (
  configuredComponents: ScoreComponentData[],
  rawScores: RawComponentScore[] | null | undefined,
  toSafeNumber: (value: unknown) => number | null,
): SubjectComponentScoreData[] => {
  const scores = (rawScores || []).filter(
    (s) =>
      s && s.score !== null && s.score !== undefined && String(s.score) !== '',
  );

  const effectiveComponents =
    configuredComponents.length > 0
      ? configuredComponents
      : resolveEffectiveScoreComponents([], [scores]);

  const matchedRawIndex = new Array<number>(effectiveComponents.length).fill(
    -1,
  );
  const usedRawIndices = new Set<number>();

  // Pass 1: Exact normalized match
  for (let i = 0; i < effectiveComponents.length; i += 1) {
    const def = effectiveComponents[i];
    const idx = scores.findIndex(
      (raw, rIdx) =>
        !usedRawIndices.has(rIdx) &&
        getComponentMatchScore(def.component, raw.component) === 3,
    );
    if (idx !== -1) {
      matchedRawIndex[i] = idx;
      usedRawIndices.add(idx);
    }
  }

  // Pass 2: Canonical alias (2) then safe substring (1)
  for (const minStrength of [2, 1]) {
    for (let i = 0; i < effectiveComponents.length; i += 1) {
      if (matchedRawIndex[i] !== -1) continue;
      const def = effectiveComponents[i];
      const idx = scores.findIndex(
        (raw, rIdx) =>
          !usedRawIndices.has(rIdx) &&
          getComponentMatchScore(def.component, raw.component) >= minStrength,
      );
      if (idx !== -1) {
        matchedRawIndex[i] = idx;
        usedRawIndices.add(idx);
      }
    }
  }

  // Pass 3: Positional fallback for renamed components
  for (let i = 0; i < effectiveComponents.length; i += 1) {
    if (matchedRawIndex[i] !== -1) continue;
    if (i < scores.length && !usedRawIndices.has(i)) {
      matchedRawIndex[i] = i;
      usedRawIndices.add(i);
    }
  }

  return effectiveComponents.map((def, i) => {
    const rawIdx = matchedRawIndex[i];
    if (rawIdx === -1) {
      return {
        component: def.component,
        maxScore: def.maxScore,
        score: null,
      };
    }
    return {
      component: def.component,
      maxScore: def.maxScore,
      score: toSafeNumber(scores[rawIdx].score),
    };
  });
};
