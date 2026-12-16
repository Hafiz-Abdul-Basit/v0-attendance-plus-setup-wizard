/**
 * Minimal .xlsx reader for previews (values only — no styles / formulas).
 * Uses jszip, already in the project; avoids the unmaintained npm `xlsx`.
 */
import JSZip from "jszip"

export interface SheetPreview {
  name: string
  rows: string[][]
  truncated: boolean
}

const MAX_ROWS = 500
const MAX_COLS = 50

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
}

const textOf = (xml: string) => decodeXml((xml.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join(""))

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A"
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

export async function readXlsx(data: ArrayBuffer): Promise<SheetPreview[]> {
  const zip = await JSZip.loadAsync(data)
  const shared: string[] = []
  const ss = await zip.file("xl/sharedStrings.xml")?.async("string")
  if (ss) for (const si of ss.match(/<si\b[\s\S]*?<\/si>/g) ?? []) shared.push(textOf(si))

  const wb = (await zip.file("xl/workbook.xml")?.async("string")) ?? ""
  const rels = (await zip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? ""
  const target = new Map<string, string>()
  for (const r of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = /Id="([^"]+)"/.exec(r)?.[1]
    const t = /Target="([^"]+)"/.exec(r)?.[1]
    if (id && t) target.set(id, t.replace(/^\/?(xl\/)?/, "xl/"))
  }

  const sheets: SheetPreview[] = []
  for (const s of wb.match(/<sheet\b[^>]*>/g) ?? []) {
    const name = decodeXml(/name="([^"]*)"/.exec(s)?.[1] ?? `Sheet${sheets.length + 1}`)
    const rid = /r:id="([^"]+)"/.exec(s)?.[1]
    const path = rid ? target.get(rid) : undefined
    const xml = path ? await zip.file(path)?.async("string") : undefined
    if (!xml) continue
    const rows: string[][] = []
    let truncated = false
    for (const row of xml.match(/<row\b[\s\S]*?<\/row>/g) ?? []) {
      if (rows.length >= MAX_ROWS) {
        truncated = true
        break
      }
      const cells: string[] = []
      for (const c of row.match(/<c\b[^>]*(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const ref = /r="([A-Z]+)\d+"/.exec(c)?.[1]
        const idx = ref ? colIndex(ref) : cells.length
        if (idx >= MAX_COLS) {
          truncated = true
          continue
        }
        const type = /t="([^"]+)"/.exec(c)?.[1]
        const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1]
        let value = ""
        if (type === "s" && v != null) value = shared[Number(v)] ?? ""
        else if (type === "inlineStr") value = textOf(c)
        else if (v != null) value = decodeXml(v)
        while (cells.length < idx) cells.push("")
        cells[idx] = value
      }
      rows.push(cells)
    }
    sheets.push({ name, rows, truncated })
  }
  return sheets
}

/** Tiny CSV reader (quotes, commas, newlines inside quotes). */
export function readCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ",") {
      row.push(cell)
      cell = ""
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
      if (rows.length >= MAX_ROWS) break
    } else cell += ch
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}
