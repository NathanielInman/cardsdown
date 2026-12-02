// When the daily allowance restarts, in the reader's own time.
export function resetTime(now = new Date()) {
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return at.toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' });
}
const el = document.getElementById('when');
if (el) el.textContent = resetTime();
