// Timestamps are stored as UTC "YYYY-MM-DD HH:MM:SS" and shown in the event's zone.
const formats = new Map<string, Intl.DateTimeFormat>();
function format(tz: string) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(tz, f);
  }
  return f;
}
const eastern = "America/New_York";
export function validZone(tz: string) {
  if (tz === "UTC" || tz === eastern) return true;
  try {
    format(tz);
    return true;
  } catch {
    return false;
  }
}
// Eastern time is computed by hand because WASM runtimes may omit Intl zones.
function easternOffset(ms: number) {
  const year = new Date(ms).getUTCFullYear();
  const sunday = (month: number, first: number, hour: number) => {
    const start = Date.UTC(year, month, first, hour);
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000;
  };
  return (ms >= sunday(2, 8, 7) && ms < sunday(10, 1, 6) ? -4 : -5) * 3600000;
}
function offset(ms: number, tz: string) {
  if (tz === "UTC" || !validZone(tz)) return 0;
  if (tz === eastern) return easternOffset(ms);
  const p = Object.fromEntries(
    format(tz)
      .formatToParts(ms)
      .map((x) => [x.type, Number(x.value)]),
  );
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(ms / 1000) * 1000
  );
}
const stamp = (ms: number) =>
  new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const millis = (utc: string) => Date.parse(utc.replace(" ", "T") + "Z");

/** UTC timestamp to a datetime-local value. */
export function toLocal(utc: string | null | undefined, tz: string) {
  if (!utc) return "";
  const ms = millis(utc);
  if (!Number.isFinite(ms)) return "";
  return stamp(ms + offset(ms, tz))
    .slice(0, 16)
    .replace(" ", "T");
}
/** datetime-local value to a UTC timestamp, or null when it isn't a real time. */
export function toUtc(local: string, tz: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) return null;
  const wall = Date.parse(local + ":00Z");
  if (
    !Number.isFinite(wall) ||
    stamp(wall).slice(0, 16) !== local.replace("T", " ")
  )
    return null;
  const guess = wall - offset(wall, tz);
  return stamp(wall - offset(guess, tz));
}
export function zoneName(utc: string, tz: string) {
  if (tz !== eastern) return validZone(tz) ? tz.replaceAll("_", " ") : "UTC";
  return easternOffset(millis(utc)) === -4 * 3600000 ? "EDT" : "EST";
}
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
export function show(utc: string | null | undefined, tz: string) {
  const local = toLocal(utc, tz);
  if (!local) return "";
  const [date, time] = local.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = time.split(":");
  return `${months[m - 1]} ${d}, ${y} ${+h % 12 || 12}:${min} ${+h < 12 ? "AM" : "PM"} ${zoneName(utc!, tz)}`;
}
export function validDate(value: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
