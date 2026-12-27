import { create } from 'zustand';
import { DatabaseProvider } from '../db/DatabaseProvider';
import { StudentAttendance } from '../types';

interface StudentAttendanceStore {
  attendanceRecords: StudentAttendance[];
  loadAttendance: (classId: string, sectionId: string, date: string) => Promise<void>;
  saveAttendance: (records: StudentAttendance[]) => Promise<void>;
  loading: boolean;
  error: string | null;
}

export const useStudentAttendanceStore = create<StudentAttendanceStore>((set, get) => ({
  attendanceRecords: [],
  loading: false,
  error: null,

  loadAttendance: async (classId, sectionId, date) => {
    set({ loading: true, error: null });
    try {
      const allRecords = await DatabaseProvider.getAll<StudentAttendance>('studentAttendance');
      const records = (allRecords || []).filter((r) => {
        if (r.date !== date) return false;
        if (r.classId !== classId) return false;
        if (!sectionId || sectionId === 'all') return true;
        return !r.sectionId || r.sectionId === 'all' || r.sectionId === sectionId;
      });
      set({ attendanceRecords: records, loading: false });
    } catch (error) {
      console.error('Failed to load attendance:', error);
      set({ error: 'Failed to load attendance records.', loading: false });
    }
  },

  saveAttendance: async (records) => {
    set({ loading: true, error: null });
    try {
      await DatabaseProvider.bulkInsertOrReplace('studentAttendance', records);

      const current = get().attendanceRecords;
      const updated = [...current];
      records.forEach((r) => {
        const idx = updated.findIndex(
          (u) => u.studentId === r.studentId && u.date === r.date
        );
        if (idx >= 0) updated[idx] = r;
        else updated.push(r);
      });

      set({ attendanceRecords: updated, loading: false });
    } catch (error) {
      console.error('Failed to save attendance:', error);
      set({ error: 'Failed to save attendance records.', loading: false });
    }
  },
}));
