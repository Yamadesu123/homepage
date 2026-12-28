import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const ICAL_URL = process.env.GOOGLE_CALENDAR_ICAL_URL;
const OUTPUT_PATH = resolve(process.cwd(), 'src/data/events.json');
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * Unfold RFC 5545 folded lines (CRLF/LF followed by a single space or tab).
 */
function unfoldIcalLines(raw) {
  return raw.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function unescapeIcalText(value) {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * Convert DTSTART value into a JST YYYY-MM-DD string.
 */
function parseDtstartToJstDate(rawValue) {
  const value = rawValue.trim();

  // All-day date: YYYYMMDD
  const dateOnlyMatch = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnlyMatch) {
    return `${dateOnlyMatch[1]}-${dateOnlyMatch[2]}-${dateOnlyMatch[3]}`;
  }

  // UTC datetime: YYYYMMDDTHHMMSSZ
  const utcMatch = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (utcMatch) {
    const utcMs = Date.UTC(
      Number(utcMatch[1]),
      Number(utcMatch[2]) - 1,
      Number(utcMatch[3]),
      Number(utcMatch[4]),
      Number(utcMatch[5]),
      Number(utcMatch[6])
    );
    const jst = new Date(utcMs + JST_OFFSET_MS);
    const y = jst.getUTCFullYear();
    const m = String(jst.getUTCMonth() + 1).padStart(2, '0');
    const d = String(jst.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Local datetime (assumed JST when TZID is Asia/Tokyo or floating): YYYYMMDDTHHMMSS
  const localMatch = value.match(/^(\d{4})(\d{2})(\d{2})T\d{6}$/);
  if (localMatch) {
    return `${localMatch[1]}-${localMatch[2]}-${localMatch[3]}`;
  }

  return null;
}

function extractEventernoteUrl(text) {
  const match = text.match(/https?:\/\/(?:www\.)?eventernote\.com\/[^\s\\<>")]+/i);
  return match ? match[0] : '';
}

function parseIcalEvents(rawIcal) {
  const lines = unfoldIcalLines(rawIcal);
  const events = [];
  let current = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = { summary: '', dtstart: '', url: '', description: '' };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current && current.summary && current.dtstart) {
        const date = parseDtstartToJstDate(current.dtstart);
        if (date) {
          const url =
            current.url ||
            extractEventernoteUrl(current.description) ||
            extractEventernoteUrl(current.summary);
          events.push({
            title: current.summary,
            date,
            url,
          });
        }
      }
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue;

    const propPart = line.slice(0, colonIndex);
    const propName = propPart.split(';')[0].toUpperCase();
    const propValue = line.slice(colonIndex + 1);

    if (propName === 'SUMMARY') {
      current.summary = unescapeIcalText(propValue);
    } else if (propName === 'DTSTART') {
      current.dtstart = propValue.trim();
    } else if (propName === 'URL') {
      current.url = propValue.trim();
    } else if (propName === 'DESCRIPTION') {
      current.description = unescapeIcalText(propValue);
    }
  }

  return events;
}

function getTodayJst() {
  const nowJst = new Date(Date.now() + JST_OFFSET_MS);
  const y = nowJst.getUTCFullYear();
  const m = String(nowJst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(nowJst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function main() {
  if (!ICAL_URL) {
    console.warn('GOOGLE_CALENDAR_ICAL_URL is not set. Keeping existing src/data/events.json.');
    return;
  }

  const response = await fetch(ICAL_URL);
  if (!response.ok) {
    throw new Error(`Failed to fetch iCal feed: ${response.status} ${response.statusText}`);
  }

  const rawIcal = await response.text();
  const allEvents = parseIcalEvents(rawIcal);
  const todayJst = getTodayJst();

  const upcoming = allEvents
    .filter((ev) => ev.date >= todayJst)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 3);

  const past = allEvents
    .filter((ev) => ev.date < todayJst)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 3);

  const payload = { upcoming, past };
  await writeFile(OUTPUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
  console.log(`Updated src/data/events.json (upcoming: ${upcoming.length}, past: ${past.length}).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
