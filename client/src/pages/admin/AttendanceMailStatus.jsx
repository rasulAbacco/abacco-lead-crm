// Attendance → "Was the report emailed?" card with an Email button and recent email history.
import { useState } from "react";
import {
  MailCheck,
  MailWarning,
  MailX,
  Clock3,
  Mail,
  History,
  ChevronDown,
} from "lucide-react";
import { api, useApi } from "../../lib/api";
import { Button, Pill, useToast, cx } from "../../components/ui";

/** 1 Dec 2026, 11:35 AM (IST) */
export const istTime = (iso) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      })
    : "";

const how = (e) =>
  e.auto ? "automatically" : e.by ? `by ${e.by}` : "manually";

export function useMailStatus(year, month) {
  return useApi(
    `/attendance/admin/monthly/email-status?year=${year}&month=${month}`,
    { ttl: 60 * 1000 },
  );
}

export default function AttendanceMailStatus({ year, month }) {
  const toast = useToast();
  const { data: s, reload } = useMailStatus(year, month);
  const [busy, setBusy] = useState(false);
  const [showLog, setShowLog] = useState(false);
  if (!s) return <div className="card p-5 mb-5 h-[92px] animate-pulse" />;

  async function send() {
    const again = s.status === "sent";
    if (
      !window.confirm(
        `${again ? "Send the" : "Email the"} ${s.label} attendance report ${again ? "again " : ""}to ${s.to}?`,
      )
    )
      return;
    setBusy(true);
    try {
      const r = await api("/attendance/admin/monthly/email", {
        method: "POST",
        body: { year, month },
      });
      toast(`${s.label} report emailed to ${r.to}`);
    } catch (e) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
      reload();
    }
  }

  const look = {
    sent: {
      icon: MailCheck,
      tone: "bg-lime text-ink",
      pill: ["lime", "Report mailed"],
    },
    failed: {
      icon: MailX,
      tone: "bg-teal-deep text-lime",
      pill: ["teal", "Email failed"],
    },
    due: {
      icon: MailWarning,
      tone: "bg-teal-deep text-white",
      pill: ["teal", "Not mailed yet"],
    },
    skipped: {
      icon: MailWarning,
      tone: "bg-pearl text-teal-deep",
      pill: ["pearl", "Not mailed (no data)"],
    },
    scheduled: {
      icon: Clock3,
      tone: "bg-pearl text-teal-deep",
      pill: ["white", "Month in progress"],
    },
  }[s.status];
  const Icon = look.icon;

  let title, detail;
  if (s.status === "sent") {
    title = `${s.label} report was mailed on ${istTime(s.sentAt)}`;
    detail = `Sent to ${s.sentTo}${s.sentAuto === null ? "" : s.sentAuto ? " automatically" : s.sentBy ? ` by ${s.sentBy}` : " manually"}.${s.error ? ` A later attempt failed: ${s.error}` : ""}`;
  } else if (s.status === "failed") {
    title = `${s.label} report could not be mailed`;
    detail = `Last try ${istTime(s.failedAt)}${s.attempts > 1 ? ` (${s.attempts} tries)` : ""}: ${s.error}. The CRM retries every hour, or press Email report now.`;
  } else if (s.status === "due") {
    title = `${s.label} report has not been mailed yet`;
    detail = `It goes out automatically from ${istTime(s.autoAt)} (1st of the month, US time), checked every hour while the server is running. You can also send it now.`;
  } else if (s.status === "skipped") {
    title = `${s.label} report was not mailed automatically`;
    detail =
      "There were no punches or clock-ins that month, so the automatic email was skipped. You can still send it.";
  } else {
    title = `${s.label} is still running`;
    detail = `The full report is mailed automatically to ${s.to} on ${istTime(s.autoAt)}. You can send what is there so far at any time.`;
  }

  return (
    <section className="card mb-5 overflow-hidden">
      <div className="p-4 sm:p-5 flex flex-wrap items-center gap-4">
        <span
          className={cx(
            "size-11 shrink-0 rounded-2xl grid place-items-center",
            look.tone,
          )}
        >
          <Icon size={20} />
        </span>
        <div className="min-w-0 flex-1 basis-[260px]">
          <div className="flex flex-wrap items-center gap-2 mb-0.5">
            <Pill tone={look.pill[0]}>{look.pill[1]}</Pill>
            <h3 className="font-bold text-[15px]">{title}</h3>
          </div>
          <p className="text-[13px] text-muted">{detail}</p>
          {s.lastPunch && (
            <p className="text-[12px] text-muted mt-1">
              Punch in / out report:{" "}
              {s.lastPunch.status === "sent" ? "mailed" : "failed"}{" "}
              {istTime(s.lastPunch.at)} (
              {s.lastPunch.label.replace("Punch in / out: ", "")}){" "}
              {how(s.lastPunch)}.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            icon={History}
            onClick={() => setShowLog((v) => !v)}
          >
            Email history
            <ChevronDown
              size={14}
              className={cx("transition", showLog && "rotate-180")}
            />
          </Button>
          <Button
            variant={s.status === "sent" ? "secondary" : "primary"}
            icon={Mail}
            loading={busy}
            onClick={send}
          >
            {s.status === "sent" ? "Send again" : "Email report now"}
          </Button>
        </div>
      </div>
      {showLog && (
        <div className="border-t border-line">
          {!s.recent.length ? (
            <p className="px-5 py-4 text-[13px] text-muted">
              No attendance emails recorded yet. Emails are recorded from this
              update on.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {s.recent.map((e, i) => (
                <li
                  key={i}
                  className="px-4 sm:px-5 py-2.5 grid grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[110px_minmax(0,1fr)_minmax(0,1fr)_170px] gap-x-4 gap-y-0.5 items-center text-[13px]"
                >
                  <span>
                    <Pill
                      tone={
                        e.status === "sent"
                          ? "lime"
                          : e.status === "failed"
                            ? "teal"
                            : "pearl"
                      }
                    >
                      {e.status === "sent"
                        ? "Mailed"
                        : e.status === "failed"
                          ? "Failed"
                          : "Skipped"}
                    </Pill>
                  </span>
                  <span className="font-semibold truncate">
                    {e.kind === "monthly"
                      ? `${e.label} monthly report`
                      : e.label}
                  </span>
                  <span
                    className="text-muted truncate col-start-2 sm:col-start-auto"
                    title={e.error || e.to}
                  >
                    {e.error ? e.error : `to ${e.to}`}, {how(e)}
                    {e.attempts > 1 ? ` (${e.attempts} tries)` : ""}
                  </span>
                  <span className="num text-muted col-start-2 sm:col-start-auto sm:text-right">
                    {istTime(e.at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
