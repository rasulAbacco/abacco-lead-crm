// Attendance jobs (run from the maintenance scheduler).
//  - autoClockOut: every few minutes, closes clock-in sessions still open at 4:30 AM IST
//    and flags them "Not clocked out" (hours not counted).
//  - monthly email: on the 1st (US Central) the previous month's attendance Excel
//    goes to ATTENDANCE_REPORT_EMAIL. Retries every hour until it succeeds.
//  - 2-month retention: punches + sessions older than the previous month are deleted,
//    but only after that month's report was emailed.
import prisma from "../prismaClient.js";
import { config } from "../config.js";
import {
  lastIstCutoff,
  centralParts,
  addMonths,
  monthRange,
  monthLabel,
  formatCentral,
} from "../utils/time.js";
import { monthlyAttendance } from "../services/attendance.js";
import {
  attendanceWorkbookBuffer,
  punchGridWorkbookBuffer,
  sliceReport,
  rangeTotals,
} from "../utils/attendanceExcel.js";
import {
  attendanceReportEmailHtml,
  punchReportEmailHtml,
} from "../utils/emailTemplates.js";
import { sendMail } from "../utils/mailer.js";
import { notify, notifyAdmins } from "../services/notify.js";

const metaKey = (y, m) => `attendance-email:${y}-${String(m).padStart(2, "0")}`;

/** Employees can see a month's report once it has been emailed (not for skipped / unsent months). */
export async function isReportReleased(year, month) {
  const meta = await prisma.appMeta.findUnique({
    where: { key: metaKey(year, month) },
  });
  return !!meta && !String(meta.value).startsWith("skipped");
}

/** Tell each employee their own report is ready (one notification per month; a resend refreshes it). */
async function notifyEmployeesReportReady(report, year, month) {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  for (const r of report.rows) {
    if (r.role !== "EMPLOYEE") continue; // developers have no login
    const s = r.summary;
    await notify(r.employeeId, {
      type: "attendance",
      title: `Your ${report.label} attendance report is ready`,
      body: `${s.present} present, ${s.halfDay} half day, ${s.absent} absent${s.missingOut ? `, ${s.missingOut} missing punch-out` : ""}. Tap to view and download it.`,
      link: `/myreport?tab=attendance&month=${ym}`,
      refKey: `att-report:${ym}`,
    });
  }
}

/* ---- email log: every attendance / punch report email (sent, failed, skipped) ---- */
const LOG_KEY = "attendance-mail-log";
const LOG_MAX = 60;

async function readLog() {
  const row = await prisma.appMeta.findUnique({ where: { key: LOG_KEY } });
  try {
    return row ? JSON.parse(row.value) : [];
  } catch {
    return [];
  }
}

/** entry: { kind: "monthly"|"punch", month: "yyyy-MM", label, status: "sent"|"failed"|"skipped", to, auto, by, error } */
async function logMail(entry) {
  try {
    const log = await readLog();
    const now = new Date().toISOString();
    const last = log[0];
    // hourly automatic retries of the same failed email update one line instead of adding many
    if (
      last &&
      entry.status === "failed" &&
      last.status === "failed" &&
      last.kind === entry.kind &&
      last.month === entry.month &&
      last.auto &&
      entry.auto
    ) {
      last.at = now;
      last.attempts = (last.attempts || 1) + 1;
      last.error = entry.error;
    } else {
      log.unshift({ ...entry, at: now, attempts: 1 });
    }
    const value = JSON.stringify(log.slice(0, LOG_MAX));
    await prisma.appMeta.upsert({
      where: { key: LOG_KEY },
      update: { value },
      create: { key: LOG_KEY, value },
    });
  } catch (err) {
    console.error("mail log failed:", err.message);
  }
}

/** Email status of one month's report + recent emails (shown on the Attendance page) */
export async function attendanceMailStatus(year, month, now = new Date()) {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const meta = await prisma.appMeta.findUnique({
    where: { key: metaKey(year, month) },
  });
  const log = await readLog();
  const monthly = log.filter((l) => l.kind === "monthly" && l.month === ym);
  const lastSent = monthly.find((l) => l.status === "sent");
  const lastFailed = monthly.find((l) => l.status === "failed");
  const skipped = meta?.value?.startsWith("skipped");
  const sentAt = meta && !skipped ? lastSent?.at || meta.value : null;
  // automatic email: 1st of the next month (US Central), from the hourly job
  const autoAt = monthRange(year, month).end;
  return {
    label: monthLabel(year, month),
    to: config.attendanceReportEmail,
    status: sentAt
      ? "sent"
      : skipped
        ? "skipped"
        : lastFailed
          ? "failed"
          : now >= autoAt
            ? "due"
            : "scheduled",
    sentAt,
    sentTo: lastSent?.to || config.attendanceReportEmail,
    sentAuto: lastSent ? !!lastSent.auto : null,
    sentBy: lastSent?.by || null,
    failedAt:
      lastFailed && (!sentAt || lastFailed.at > sentAt) ? lastFailed.at : null,
    error:
      lastFailed && (!sentAt || lastFailed.at > sentAt)
        ? lastFailed.error
        : null,
    attempts: lastFailed?.attempts || 0,
    autoAt: autoAt.toISOString(),
    lastPunch: log.find((l) => l.kind === "punch" && l.month === ym) || null,
    recent: log.slice(0, 15),
  };
}

export async function autoClockOut(now = new Date()) {
  const cutoff = lastIstCutoff(now, config.autoClockOutIst);
  const open = await prisma.workSession.findMany({
    where: { clockOut: null, clockIn: { lt: cutoff } },
  });
  for (const s of open) {
    await prisma.workSession.update({
      where: { id: s.id },
      data: { clockOut: cutoff, autoClosed: true },
    });
    await notify(s.employeeId, {
      type: "clock",
      title: "You did not clock out",
      body: `Your clock-in from ${formatCentral(s.clockIn, "MMM d")} was closed automatically at 4:30 AM IST. It shows as "Not clocked out" in the attendance report.`,
      link: "/employee-dashboard",
    });
  }
  if (open.length)
    console.log(
      `⏰ Auto clock-out: ${open.length} session(s) closed at ${cutoff.toISOString()}`,
    );
  return open.length;
}

/** Build + email one month's attendance report. Returns true when sent. */
export async function emailAttendanceReport(
  year,
  month,
  { force = false, by = null } = {},
) {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const key = metaKey(year, month);
  if (!force && (await prisma.appMeta.findUnique({ where: { key } })))
    return true;
  const report = await monthlyAttendance(year, month);
  const hasData = report.rows.some((r) => r.hasBiometric || r.system.days > 0);
  if (!hasData && !force) {
    // nothing recorded that month (e.g. before attendance was set up): don't email an all-absent report
    await prisma.appMeta.upsert({
      where: { key },
      update: { value: "skipped:no-data" },
      create: { key, value: "skipped:no-data" },
    });
    await logMail({
      kind: "monthly",
      month: ym,
      label: monthLabel(year, month),
      status: "skipped",
      to: config.attendanceReportEmail,
      auto: true,
      error: "No punches or clock-ins that month",
    });
    return true;
  }
  const total = report.rows.reduce(
    (a, r) => ({
      present: a.present + r.summary.present,
      halfDay: a.halfDay + r.summary.halfDay,
      absent: a.absent + r.summary.absent,
      missingOut: a.missingOut + r.summary.missingOut,
      notClockedOut: a.notClockedOut + r.system.notClockedOut,
    }),
    { present: 0, halfDay: 0, absent: 0, missingOut: 0, notClockedOut: 0 },
  );
  try {
    await sendMail({
      to: config.attendanceReportEmail,
      subject: `${report.label} employee attendance report`,
      text: `Attached: ${report.label} attendance report for ${report.rows.length} employees.`,
      html: attendanceReportEmailHtml({
        monthLabel: report.label,
        employees: report.rows.length,
        summary: total,
      }),
      attachments: [
        {
          filename: `attendance-${year}-${String(month).padStart(2, "0")}.xlsx`,
          content: attendanceWorkbookBuffer(report),
        },
      ],
    });
    await prisma.appMeta.upsert({
      where: { key },
      update: { value: new Date().toISOString() },
      create: { key, value: new Date().toISOString() },
    });
    await logMail({
      kind: "monthly",
      month: ym,
      label: report.label,
      status: "sent",
      to: config.attendanceReportEmail,
      auto: !by,
      by,
    });
    await notifyEmployeesReportReady(report, year, month).catch((e) =>
      console.error("employee report notifications failed:", e.message),
    );
    await notifyAdmins({
      type: "attendance",
      title: `${report.label} attendance report emailed`,
      body: `Sent to ${config.attendanceReportEmail}.`,
      link: "/attendance",
      refKey: key,
    });
    console.log(
      `📧 Attendance report ${report.label} emailed to ${config.attendanceReportEmail}`,
    );
    return true;
  } catch (err) {
    console.error(
      `❌ Attendance report ${report.label} email failed:`,
      err.message,
    );
    await logMail({
      kind: "monthly",
      month: ym,
      label: report.label,
      status: "failed",
      to: config.attendanceReportEmail,
      auto: !by,
      by,
      error: err.message,
    });
    await notifyAdmins({
      type: "attendance",
      title: `${report.label} attendance email failed`,
      body: `${err.message}. The CRM retries every hour; old punch data is kept until it is sent.`,
      link: "/attendance",
      refKey: `${key}:failed`,
    });
    return false;
  }
}

/** Email the punch in / punch out report (whole month or a date range). Throws on failure. */
export async function emailPunchReport(
  year,
  month,
  filters = {},
  { sentBy } = {},
) {
  const report = sliceReport(await monthlyAttendance(year, month), filters);
  if (!report.days.length)
    throw Object.assign(new Error("No days in that range"), { status: 400 });
  if (!report.rows.length)
    throw Object.assign(new Error("No employees match"), { status: 400 });
  const totals = report.rows.reduce(
    (a, r) => {
      const t = rangeTotals(r.days);
      for (const k of ["punched", "present", "halfDay", "absent", "missingOut"])
        a[k] += t[k];
      return a;
    },
    { punched: 0, present: 0, halfDay: 0, absent: 0, missingOut: 0 },
  );
  const tag =
    report.range && report.rangeLabel !== report.label
      ? `${report.range.from}_to_${report.range.to}`
      : `${year}-${String(month).padStart(2, "0")}`;
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  try {
    await sendMail({
      to: config.attendanceReportEmail,
      subject: `Punch in / out report: ${report.rangeLabel}`,
      text: `Attached: punch in / punch out report (${report.rangeLabel}) for ${report.rows.length} employees.`,
      html: punchReportEmailHtml({
        title: report.rangeLabel,
        employees: report.rows.length,
        days: report.days.length,
        totals,
        sentBy,
      }),
      attachments: [
        {
          filename: `punch-in-out-${tag}.xlsx`,
          content: punchGridWorkbookBuffer(report),
        },
      ],
    });
  } catch (err) {
    await logMail({
      kind: "punch",
      month: ym,
      label: `Punch in / out: ${report.rangeLabel}`,
      status: "failed",
      to: config.attendanceReportEmail,
      auto: false,
      by: sentBy,
      error: err.message,
    });
    throw err;
  }
  await logMail({
    kind: "punch",
    month: ym,
    label: `Punch in / out: ${report.rangeLabel}`,
    status: "sent",
    to: config.attendanceReportEmail,
    auto: false,
    by: sentBy,
  });
  console.log(
    `📧 Punch report ${report.rangeLabel} emailed to ${config.attendanceReportEmail}`,
  );
  return { to: config.attendanceReportEmail, label: report.rangeLabel };
}

export async function monthlyAttendanceJobs(now = new Date()) {
  const p = centralParts(now);
  const prev = addMonths(p, -1);
  await emailAttendanceReport(prev.year, prev.month);

  // retention: delete months older than the previous month, once their report was emailed
  const keepFrom = addMonths(p, -(config.attendanceMonths - 1));
  const keepStart = monthRange(keepFrom.year, keepFrom.month).start;
  const oldest = await prisma.biometricPunch.findFirst({
    where: { punchTime: { lt: keepStart } },
    orderBy: { punchTime: "asc" },
    select: { punchTime: true },
  });
  const oldestSession = await prisma.workSession.findFirst({
    where: { clockIn: { lt: keepStart } },
    orderBy: { clockIn: "asc" },
    select: { clockIn: true },
  });
  const first = [oldest?.punchTime, oldestSession?.clockIn]
    .filter(Boolean)
    .sort((a, b) => a - b)[0];
  if (!first) return;
  let m = centralParts(first);
  while (m.year * 12 + m.month < keepFrom.year * 12 + keepFrom.month) {
    const sent = await emailAttendanceReport(m.year, m.month);
    if (sent) {
      const r = monthRange(m.year, m.month);
      const prefix = `${m.year}-${String(m.month).padStart(2, "0")}`;
      const [a, b] = await prisma.$transaction([
        prisma.biometricPunch.deleteMany({
          where: { punchTime: { gte: r.start, lt: r.end } },
        }),
        prisma.workSession.deleteMany({
          where: { workDate: { startsWith: prefix } },
        }),
      ]);
      if (a.count || b.count)
        console.log(
          `🗑️  Attendance: removed ${monthLabel(m.year, m.month)} (${a.count} punches, ${b.count} clock-ins)`,
        );
    }
    m = addMonths(m, 1);
  }
}

export async function cleanupNotifications(now = new Date()) {
  await prisma.notification.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 30 * 86400000) } },
  });
}
