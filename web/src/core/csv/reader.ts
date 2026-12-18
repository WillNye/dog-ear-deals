/** Parser states, as in CPython's `_csv.c` (the excel dialect has no escapechar or skipinitialspace states). */
const State = { START_RECORD: 0, START_FIELD: 1, IN_FIELD: 2, IN_QUOTED: 3, QUOTE_IN_QUOTED: 4, EAT_CRNL: 5 } as const;
type State = (typeof State)[keyof typeof State];

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;

/**
 * RFC 4180-ish parse mirroring Python's `csv.reader` (excel dialect, `strict=False`) over text opened with
 * `newline=''`: quoted multiline fields, `""` escapes, CR / LF / CRLF record ends, blank lines as `[]`.
 * One difference: a leading U+FEFF is dropped. Single pass, linear in the input. `delimiter` is one UTF-16 unit;
 * `eofInQuotes` says the text ended inside a quoted field, whose partial record is still returned, as in Python.
 * Internal to `csv/`: the public `parseCsv` is the comma-only wrapper.
 */
export function readCsv(text: string, delimiter: string): { rows: string[][]; eofInQuotes: boolean } {
  const DELIMITER = delimiter.charCodeAt(0);
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const rows: string[][] = [];
  let record: string[] = [];
  let field = "";
  let state: State = State.START_RECORD;

  const saveField = (): void => {
    record.push(field);
    field = "";
  };
  // Python reads line by line and feeds its EOL pseudo-character after each line; a record is complete when a
  // line ends in START_RECORD.
  const endLine = (): void => {
    switch (state) {
      case State.START_FIELD:
      case State.IN_FIELD:
      case State.QUOTE_IN_QUOTED:
        saveField();
        state = State.START_RECORD;
        break;
      case State.EAT_CRNL:
        state = State.START_RECORD;
        break;
      case State.START_RECORD:
      case State.IN_QUOTED:
        break;
    }
    if (state === State.START_RECORD) {
      rows.push(record);
      record = [];
    }
  };

  for (let i = start; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const newline = c === LF || c === CR;
    // START_RECORD: a newline means a blank line; anything else starts the first field.
    if (state === State.START_RECORD) state = newline ? State.EAT_CRNL : State.START_FIELD;
    switch (state) {
      case State.EAT_CRNL:
        // A blank line's newline, or the "\n" of a "\r\n". A lone "\r" ends its line, so no other character follows.
        break;
      case State.START_FIELD:
        if (newline) {
          saveField();
          state = State.EAT_CRNL;
        } else if (c === QUOTE) {
          state = State.IN_QUOTED;
        } else if (c === DELIMITER) {
          saveField();
        } else {
          field += text[i];
          state = State.IN_FIELD;
        }
        break;
      case State.IN_FIELD:
        if (newline) {
          saveField();
          state = State.EAT_CRNL;
        } else if (c === DELIMITER) {
          saveField();
          state = State.START_FIELD;
        } else {
          field += text[i];
        }
        break;
      case State.IN_QUOTED:
        if (c === QUOTE) state = State.QUOTE_IN_QUOTED;
        else field += text[i];
        break;
      case State.QUOTE_IN_QUOTED:
        if (c === QUOTE) {
          field += '"';
          state = State.IN_QUOTED;
        } else if (c === DELIMITER) {
          saveField();
          state = State.START_FIELD;
        } else if (newline) {
          saveField();
          state = State.EAT_CRNL;
        } else {
          field += text[i]; // strict=False: keep the character and continue unquoted
          state = State.IN_FIELD;
        }
        break;
    }
    // With newline='', a physical line ends after "\n", after "\r\n", or after a lone "\r".
    if (c === LF || (c === CR && text.charCodeAt(i + 1) !== LF)) endLine();
  }
  const last = text.charCodeAt(text.length - 1);
  if (text.length > start && last !== LF && last !== CR) endLine();
  // EOF inside quotes: Python (strict=False) saves the field and returns the partial record.
  const eofInQuotes = state === State.IN_QUOTED;
  if (eofInQuotes) {
    saveField();
    rows.push(record);
  }
  return { rows, eofInQuotes };
}

/**
 * The delimiter of the header line (the first line after a BOM and blank lines). Excel in many European locales saves
 * "CSV" with semicolons, and some apps export tabs. A comma outside quotes anywhere in the header keeps the comma;
 * otherwise the more frequent of ";" and tab wins (ties go to ";"), and a header with neither stays comma-separated.
 */
export function sniffDelimiter(text: string): "," | ";" | "\t" {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length && (text.charCodeAt(i) === LF || text.charCodeAt(i) === CR)) i++;
  let commas = 0, semicolons = 0, tabs = 0;
  let fieldStart = true, quoted = false;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++;
        else quoted = false;
      }
      continue;
    }
    if (ch === "\n" || ch === "\r") break;
    if (ch === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else if (ch === "," || ch === ";" || ch === "\t") {
      if (ch === ",") commas++;
      else if (ch === ";") semicolons++;
      else tabs++;
      fieldStart = true;
    } else {
      fieldStart = false;
    }
  }
  if (commas > 0 || (semicolons === 0 && tabs === 0)) return ",";
  return semicolons >= tabs ? ";" : "\t";
}

