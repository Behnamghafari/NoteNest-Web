export function formatPersianDateTime(timestamp) {
  if (timestamp === null || timestamp === undefined || timestamp === "") return "—";
  const date = new Date(Number(timestamp));
  if (!Number.isFinite(date.getTime())) return "—";
  const options = { dateStyle: "medium", timeStyle: "short" };
  try {
    return new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-arabext", options).format(date);
  } catch {
    return new Intl.DateTimeFormat("fa-IR", options).format(date);
  }
}
