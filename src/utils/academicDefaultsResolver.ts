/**
 * Canonical Shared Academic Defaults Resolver (Student Master §§4 & 12).
 *
 * Ensures one valid configured default per academic category:
 * admissionYear, session, class, group, section.
 * Rejects inactive or incompatible choices; never guesses arbitrary first rows when unconfigured.
 */

import {
  AcademicClass,
  AcademicGroup,
  AcademicSection,
  AcademicSession,
  AdmissionYearItem,
} from '../types';

export interface ResolvedAcademicDefaults {
  admissionYearId: string;
  admissionYear: string;
  admissionYearLabel: string;
  sessionId: string;
  sessionName: string;
  sessionLabel: string;
  classId: string;
  className: string;
  classLabel: string;
  groupId: string;
  groupName: string;
  groupLabel: string;
  sectionId: string;
  sectionName: string;
  sectionLabel: string;
  hasMissingDefaults: boolean;
  ambiguousCategories: string[];
}

export function getLocalizedAcademicLabel(
  item: { name?: string; nameBn?: string; year?: string; yearBn?: string } | null | undefined,
  language: 'bn' | 'en'
): string {
  if (!item) return '';
  if (language === 'bn') {
    return (item.nameBn || item.yearBn || '').trim() || 'তথ্য দেওয়া হয়নি';
  }
  return (item.name || item.year || '').trim() || 'Not provided';
}

export function resolveCanonicalAcademicDefaults(params: {
  admissionYears: AdmissionYearItem[];
  academicSessions: AcademicSession[];
  academicClasses: AcademicClass[];
  academicGroups: AcademicGroup[];
  academicSections: AcademicSection[];
  language?: 'bn' | 'en';
}): ResolvedAcademicDefaults {
  const lang = params.language || 'bn';
  const ambiguousCategories: string[] = [];

  const pickSingleDefault = <T extends { id: string; isDefault?: boolean; isActive?: boolean }>(
    list: T[],
    category: string
  ): T | null => {
    const activeDefaults = (list || []).filter((i) => i && i.isDefault === true && i.isActive !== false);
    if (activeDefaults.length === 1) return activeDefaults[0];
    if (activeDefaults.length > 1) {
      ambiguousCategories.push(category);
      return null;
    }
    return null;
  };

  const defYear = pickSingleDefault(params.admissionYears, 'admissionYear');
  const defSession = pickSingleDefault(params.academicSessions, 'session');
  const defClass = pickSingleDefault(params.academicClasses, 'class');

  // Group and section defaults must also be compatible with the selected class if class-scoped
  const compatibleGroups = (params.academicGroups || []).filter((g: any) => {
    if (g.isActive === false) return false;
    if (!defClass) return true;
    if (g.classId && g.classId !== defClass.id) return false;
    return true;
  });
  const defGroup = pickSingleDefault(compatibleGroups, 'group');

  const compatibleSections = (params.academicSections || []).filter((s: any) => {
    if (s.isActive === false) return false;
    if (!defClass) return true;
    if (s.classId && s.classId !== defClass.id) return false;
    return true;
  });
  const defSection = pickSingleDefault(compatibleSections, 'section');

  const hasMissingDefaults = !defYear || !defSession || !defClass;

  return {
    admissionYearId: defYear?.id || '',
    admissionYear: defYear?.year || '',
    admissionYearLabel: defYear ? getLocalizedAcademicLabel(defYear, lang) : '',
    sessionId: defSession?.id || '',
    sessionName: defSession?.name || '',
    sessionLabel: defSession ? getLocalizedAcademicLabel(defSession, lang) : '',
    classId: defClass?.id || '',
    className: defClass?.name || '',
    classLabel: defClass ? getLocalizedAcademicLabel(defClass, lang) : '',
    groupId: defGroup?.id || '',
    groupName: defGroup?.name || '',
    groupLabel: defGroup ? getLocalizedAcademicLabel(defGroup, lang) : '',
    sectionId: defSection?.id || '',
    sectionName: defSection?.name || '',
    sectionLabel: defSection ? getLocalizedAcademicLabel(defSection, lang) : '',
    hasMissingDefaults,
    ambiguousCategories,
  };
}
