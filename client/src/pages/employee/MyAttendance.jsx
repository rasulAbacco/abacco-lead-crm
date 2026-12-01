// My report → My attendance: the employee's own monthly attendance (only months already emailed),
// with a download of their own Excel. Other employees' data is never sent to this page.
import { useEffect, useState } from "react";
import {
  CalendarCheck,
  CalendarX2,
  Clock,
  Download,
  LogOut,
} from "lucide-react";
import { download, useApi } from "../../lib/api";
import {
  Button,
  Empty,
  ErrorNote,
  MiniStat,
  Select,
  Spinner,
  StatRow,
  useToast,
  cx,
} from "../../components/ui";

const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CODE_STYLE = {
  P: "bg-lime text-ink border-lime",
  HD: "bg-lime/35 text-ink border-lime",
  MP: "bg-white text-teal-deep border-teal-deep border-dashed",
  A: "bg-teal-deep text-white border-teal-deep",
  WO: "bg-pearl text-muted border-line",
  H: "bg-pearl text-teal-deep border-teal-deep/30",
  IN: "bg-white text-teal-deep border-lime border-2",
  NP: "bg-white text-muted border-line border-dashed",
};
const LABEL = {
  P: "Present",
  HD: "Half day",
  MP: "Missing punch-out",
  A: "Absent",
  WO: "Week off",
  H: "Holiday",
  IN: "Working",
  NP: "Not punched",
};
const FULL = { H: "Holiday", WO: "Week off", A: "Absent" };
const SAT = {
  WORKING: "Every Saturday",
  OFF: "Saturdays off",
  ALTERNATE: "Alternate Saturdays",
};

export default function MyAttendance({ initialMonth }) {
  const toast = useToast();
  const {
    data: list,
    loading: listLoading,
    error: listError,
    reload: reloadList,
  } = useApi("/attendance/me/months", { ttl: 5 * 60 * 1000 });
  const months = list?.months || [];
  const [key, setKey] = useState(initialMonth || "");
  useEffect(() => {
    if (!months.length) return;
    if (!months.some((m) => m.key === key)) setKey(months[0].key);
  }, [months, key]);
  useEffect(() => {
    if (initialMonth) setKey(initialMonth);
  }, [initialMonth]);

  const sel = months.find((m) => m.key === key);
  const { data, loading, error, reload } = useApi(
    sel ? `/attendance/me/month?year=${sel.year}&month=${sel.month}` : null,
    { ttl: 5 * 60 * 1000 },
  );
  const [busy, setBusy] = useState(false);

  if (listLoading && !list) return <Spinner />;
  if (listError) return <ErrorNote error={listError} onRetry={reloadList} />;
  if (!months.length)
    return (
      <div className="card">
        <Empty title="No monthly report yet" emoji="🗓️">
          Your attendance report for a month appears here after it is sent on
          the 1st of the next month. You'll get a notification when it's ready.
        </Empty>
      </div>
    );

  async function dl() {
    setBusy(true);
    try {
      await download(
        `/attendance/me/month/export?year=${sel.year}&month=${sel.month}`,
        `my-attendance-${sel.key}.xlsx`,
      );
    } catch (e) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  }

  const row = data?.row;
  const lead = data?.days?.[0]?.weekday || 0;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <Select
          value={key}
          onChange={(e) => setKey(e.target.value)}
          className="w-48"
          aria-label="Month"
        >
          {months.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </Select>
        <Button
          variant="blue"
          icon={Download}
          loading={busy}
          onClick={dl}
          disabled={!row}
        >
          Download my report
        </Button>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {loading && !data ? (
        <Spinner />
      ) : !row ? null : (
        <>
          <StatRow cols={4}>
            <MiniStat
              label="Present"
              value={row.summary.present}
              hint={`${row.summary.halfDay} half day`}
              icon={CalendarCheck}
              tone="lime"
            />
            <MiniStat
              label="Absent"
              value={row.summary.absent}
              hint={`of ${row.summary.workingDays} working days`}
              icon={CalendarX2}
              tone="teal"
            />
            <MiniStat
              label="Missing punch-out"
              value={row.summary.missingOut}
              hint="Forgot to punch out"
              icon={LogOut}
            />
            <MiniStat
              label="Hours"
              value={row.summary.hours || "0h 00m"}
              hint={`System clock-in ${row.system.hours || "0h 00m"}`}
              icon={Clock}
            />
          </StatRow>

          <section className="card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="font-bold">{data.label}</h3>
              <span className="text-[12px] text-muted">
                {SAT[row.saturdayRule] || ""}
                {row.team ? `, ${row.team}` : ""}
              </span>
            </div>
            <div className="grid grid-cols-7 gap-1 sm:gap-1.5 text-center text-[11px] sm:text-xs font-semibold text-muted mb-1.5">
              {WEEK.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
              {Array.from({ length: lead }, (_, i) => (
                <div key={`x${i}`} />
              ))}
              {row.days.map((d) => (
                <div
                  key={d.date}
                  title={
                    d.code
                      ? `${LABEL[d.code] || d.code}${d.hours ? `, ${d.hours}` : ""}${d.dayNote ? `, ${d.dayNote}` : ""}`
                      : undefined
                  }
                  className={cx(
                    "rounded-lg border p-1 sm:p-2 min-h-[64px] sm:min-h-[78px] text-left overflow-hidden",
                    d.code ? CODE_STYLE[d.code] : "border-white bg-white/60",
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="num font-bold text-[12px] sm:text-[13px]">
                      {Number(d.date.slice(-2))}
                    </span>
                    {d.code && (
                      <span className="text-[10px] sm:text-[11px] font-bold">
                        {d.code}
                        {d.offDayWork ? "*" : ""}
                      </span>
                    )}
                  </div>
                  {d.firstPunchIST && (
                    <div className="num text-[9.5px] sm:text-[11px] mt-1 leading-tight opacity-90">
                      {d.firstPunchIST}
                      {d.lastPunchIST ? (
                        <>
                          <br />
                          {d.lastPunchIST}
                        </>
                      ) : (
                        <>
                          <br />
                          <span className="font-bold">No out</span>
                        </>
                      )}
                    </div>
                  )}
                  {d.hours && (
                    <div className="num text-[9.5px] sm:text-[11px] font-semibold">
                      {d.hours}
                    </div>
                  )}
                  {!d.firstPunchIST && FULL[d.code] && (
                    <div className="text-[10px] sm:text-[12px] font-bold mt-1 leading-tight">
                      {d.code === "H" && d.weekday === 0 && !d.dayNote
                        ? "Sunday"
                        : FULL[d.code]}
                    </div>
                  )}
                  {d.dayNote && (
                    <div className="hidden sm:block text-[10.5px] leading-tight mt-0.5 opacity-80 break-words">
                      {d.dayNote}
                    </div>
                  )}
                  {d.system?.notClockedOut && (
                    <div className="hidden sm:block text-[10px] font-semibold leading-tight mt-0.5">
                      Not clocked out
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1.5 mt-4 text-[11.5px] text-muted">
              {["P", "HD", "MP", "A", "WO", "H"].map((c) => (
                <span key={c} className="inline-flex items-center gap-1.5">
                  <span
                    className={cx("size-3 rounded border", CODE_STYLE[c])}
                  />{" "}
                  {c} = {LABEL[c]}
                </span>
              ))}
            </div>
            <p className="text-[12px] text-muted mt-2">
              Times are IST. * = worked on a week off or holiday. Full day ={" "}
              {data.fullDayHours} hours or more. Something wrong? Talk to your
              admin.
            </p>
          </section>
        </>
      )}
    </>
  );
}
