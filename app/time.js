// Zeitzonen-Umrechnung ohne Zusatzbibliothek, über Intl.

function partsInZone(utcMs, timezone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export function assertTimezone(timezone) {
  if (!Intl.supportedValuesOf('timeZone').includes(timezone) && timezone !== 'UTC') {
    throw new Error(`Unbekannte Zeitzone: ${timezone}`);
  }
}

// Wandelt Datum + Uhrzeit in einer Zeitzone in einen UTC-Zeitpunkt (ISO) um.
export function zonedToUtc(date, time, timezone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Datum muss im Format JJJJ-MM-TT sein');
  if (!/^\d{2}:\d{2}$/.test(time)) throw new Error('Uhrzeit muss im Format HH:MM sein');
  assertTimezone(timezone);
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  const naive = Date.UTC(y, m - 1, d, h, min);
  let utc = naive;
  for (let i = 0; i < 3; i++) {
    const p = partsInZone(utc, timezone);
    const [py, pm, pd] = p.date.split('-').map(Number);
    const [ph, pmin] = p.time.split(':').map(Number);
    utc += naive - Date.UTC(py, pm - 1, pd, ph, pmin);
  }
  const check = partsInZone(utc, timezone);
  if (check.date !== date || check.time !== time) {
    throw new Error(`${date} ${time} existiert in ${timezone} nicht (Zeitumstellung)`);
  }
  return new Date(utc).toISOString();
}

export function utcToZoned(iso, timezone) {
  return partsInZone(Date.parse(iso), timezone);
}

function icsEscape(text) {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function icsDate(iso) {
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export function buildIcs({ uid, startIso, summary, description, reminderMinutes }) {
  const end = new Date(Date.parse(startIso) + 15 * 60000).toISOString();
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ClipDesk//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(startIso)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsEscape(summary)}`,
    `DESCRIPTION:${icsEscape(description)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(summary)}`, `TRIGGER:-PT${reminderMinutes}M`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}
