export const RECOVERY_FIRST_DELAY_MS = 2000;
export const RECOVERY_INTERVAL_MS = 5000;

export interface RecoveryTimers { start(id: number): void; stop(id: number): void; stopAll(): void }
export interface RecoveryDialogItem {
  id: string; name: string; location: string; time: string; note: string; unable?: boolean;
}

export function createRecoveryTimers(onDue: (id: number) => boolean): RecoveryTimers {
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const schedule = (id: number, delay: number) => {
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      if (onDue(id)) schedule(id, RECOVERY_INTERVAL_MS);
    }, delay));
  };
  return {
    start(id) { if (!timers.has(id)) schedule(id, RECOVERY_FIRST_DELAY_MS); },
    stop(id) { const t = timers.get(id); if (t !== undefined) { clearTimeout(t); timers.delete(id); } },
    stopAll() { for (const t of timers.values()) clearTimeout(t); timers.clear(); },
  };
}

const sameDay = (l: Date, r: Date): boolean =>
  l.getFullYear() === r.getFullYear() && l.getMonth() === r.getMonth() && l.getDate() === r.getDate();
const TIME_FMT = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const MONTH_DAY_FMT = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });

export function formatRecoveryTime(savedAt: string, now: Date = new Date()): string {
  const date = new Date(savedAt);
  if (Number.isNaN(date.getTime())) return savedAt;
  const time = TIME_FMT.format(date);
  if (sameDay(date, now)) return `今天 ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, yesterday)) return `昨天 ${time}`;
  const parts = MONTH_DAY_FMT.formatToParts(date);
  const month = parts.find((p) => p.type === "month")?.value ?? "";
  const day = parts.find((p) => p.type === "day")?.value ?? "";
  return `${month}月${day}日 ${time}`;
}
