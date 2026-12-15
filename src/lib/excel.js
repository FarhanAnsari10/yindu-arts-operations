import * as XLSX from 'xlsx'

// Flexible column mapping: real workbooks are NOT forced into invented columns.
// Headers are auto-matched via aliases; unknown columns are preserved verbatim in `raw`.

export const TARGET_FIELDS = [
  { key: 'modelNo', label: 'Model No' },
  { key: 'designName', label: 'Design Name' },
  { key: 'category', label: 'Category' },
  { key: 'maker', label: 'Maker' },
  { key: 'material', label: 'Material' },
  { key: 'customer', label: 'Customer' },
  { key: 'qty', label: 'Qty' },
  { key: 'orderDate', label: 'Order Date' },
  { key: 'dispatchDate', label: 'Material Dispatch Date' },
  { key: 'status', label: 'Status' },
]

const ALIASES = {
  modelNo: ['modelno', 'modelnumber', 'model', 'designno', 'designnumber', 'itemno', 'code', 'sku', 'article'],
  designName: ['designname', 'design', 'product', 'productname', 'item', 'name', 'particulars'],
  category: ['category', 'designcategory', 'type', 'collection'],
  maker: ['maker', 'artisan', 'worker', 'tailor', 'karigar', 'preparedby'],
  material: ['material', 'materials', 'rawmaterial', 'fabric'],
  customer: ['customer', 'buyer', 'party', 'client', 'buyername'],
  qty: ['qty', 'quantity', 'requiredqty', 'pcs', 'pieces', 'amount', 'nos', 'numbers'],
  orderDate: ['orderdate', 'orderdt', 'bookingdate', 'orderplaceddate', 'dateoforder'],
  dispatchDate: ['materialdispatchdate', 'dispatchdate', 'dispatchdt', 'dispatcheddate', 'sentdate', 'delivereddate', 'deliverydate'],
  status: ['status', 'orderstatus', 'state', 'stage'],
}

export const normalizeHeader = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '')

export function autoMapHeaders(headers) {
  const map = {}
  for (const h of headers) {
    const n = normalizeHeader(h)
    const hit = Object.entries(ALIASES).find(([, list]) => list.includes(n))
    if (hit && !Object.values(map).includes(hit[0])) map[h] = hit[0]
  }
  return map
}

/** Parse an ISO-ish date from Excel JS Date, serial number, or common string formats. Returns YYYY-MM-DD or null. */
export function toISODate(v) {
  if (v == null || v === '') return null
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10)
  if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial (1900 system, incl. leap bug via XLSX)
    const d = XLSX.SSF.parse_date_code(v)
    if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`
    return null
  }
  const s = String(v).trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/) // dd/mm/yyyy (Indian workbooks)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})$/) // dd/mm/yy
  if (m) return `20${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  const d = new Date(s)
  return Number.isNaN(d.getTime()) || /^\d+$/.test(s) ? null : d.toISOString().slice(0, 10)
}

const display = (v) => {
  if (v == null) return ''
  if (v instanceof Date) return toISODate(v) || ''
  const iso = toISODate(v)
  return iso && typeof v !== 'number' ? iso : String(v)
}

const ALL_ALIAS_SET = new Set(Object.values(ALIASES).flat())

function detectHeaderRowIndex(matrix) {
  let bestIdx = 0
  let bestHits = -1
  let firstNonEmpty = 0
  let sawNonEmpty = false
  const limit = Math.min(matrix.length, 25)
  for (let i = 0; i < limit; i++) {
    const row = matrix[i] || []
    const nonEmpty = row.filter((c) => c !== null && c !== undefined && String(c).trim() !== '')
    if (!nonEmpty.length) continue
    if (!sawNonEmpty) {
      firstNonEmpty = i
      sawNonEmpty = true
    }
    const hits = nonEmpty.reduce((acc, c) => acc + (ALL_ALIAS_SET.has(normalizeHeader(c)) ? 1 : 0), 0)
    const bestNonEmpty = (matrix[bestIdx] || []).filter((c) => c !== null && c !== undefined && String(c).trim() !== '').length
    if (hits > bestHits || (hits === bestHits && hits > 0 && nonEmpty.length > bestNonEmpty)) {
      bestHits = hits
      bestIdx = i
    }
  }
  return bestHits > 0 ? bestIdx : firstNonEmpty
}

/** Parse a .xlsx/.xls/.csv File into sheets of row objects, preserving sheet name + Excel row number. */
export async function parseWorkbook(file) {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array', cellDates: true })
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name]
    if (!ws || !ws['!ref']) return { name, headers: [], rowCount: 0, rows: [] }
    const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true })
    if (!matrix.length) return { name, headers: [], rowCount: 0, rows: [] }

    const headerIdx = detectHeaderRowIndex(matrix)
    const rawHeaders = (matrix[headerIdx] || []).map((h) => String(h ?? '').trim())
    while (rawHeaders.length && !rawHeaders[rawHeaders.length - 1]) rawHeaders.pop()
    if (!rawHeaders.length) return { name, headers: [], rowCount: 0, rows: [] }

    const headers = []
    const seen = new Set()
    rawHeaders.forEach((h, idx) => {
      let col = h || `Column ${idx + 1}`
      if (seen.has(col)) col = `${col} (${idx + 1})`
      seen.add(col)
      headers.push(col)
    })

    const rows = []
    for (let r = headerIdx + 1; r < matrix.length; r++) {
      const vals = matrix[r] || []
      const hasContent = vals.some((v) => v !== null && v !== undefined && String(v).trim() !== '')
      if (!hasContent) continue
      const obj = {}
      const limit = Math.max(headers.length, vals.length)
      for (let c = 0; c < limit; c++) {
        const val = c < vals.length ? vals[c] : ''
        let col = headers[c]
        if (!col) {
          if (val === null || val === undefined || String(val).trim() === '') continue
          col = `Column ${c + 1}`
          if (!headers.includes(col)) headers.push(col)
        }
        obj[col] = val
      }
      rows.push({ __row: r + 1, raw: obj })
    }
    return { name, headers, rowCount: rows.length, rows }
  })
}

/** Build normalized records from parsed rows using a header->targetField mapping. */
export function buildRecords(parsedSheets, mapping, sourceFile, idPrefix) {
  const out = []
  parsedSheets.forEach((sheet, si) => {
    for (const { __row, raw } of sheet.rows) {
      const fields = {}
      const dates = {}
      const rawDisplay = {}
      for (const h of Object.keys(raw)) {
        rawDisplay[h] = display(raw[h])
        const iso = toISODate(raw[h])
        if (iso) dates[h] = iso
        const target = mapping[h]
        if (target === 'orderDate' || target === 'dispatchDate') fields[target] = iso
        else if (target) fields[target] = display(raw[h])
      }
      out.push({
        id: `${idPrefix}-${si}-${__row}-${Math.random().toString(36).slice(2, 6)}`,
        sourceFile, sheet: sheet.name, row: __row,
        modelNo: fields.modelNo || '', designName: fields.designName || '', category: fields.category || '',
        maker: fields.maker || '', material: fields.material || '', customer: fields.customer || '',
        qty: fields.qty ?? '', status: fields.status || '',
        orderDate: fields.orderDate || null, dispatchDate: fields.dispatchDate || null,
        dates, raw: rawDisplay,
      })
    }
  })
  return out
}

export const recordSignature = (r) =>
  [r.modelNo, r.orderDate || '', r.dispatchDate || '', r.qty, r.customer].map((x) => String(x).trim().toLowerCase()).join('|')

export function findDuplicates(records, existing = []) {
  const seen = new Map()
  const dupes = []
  for (const r of [...existing, ...records]) {
    const sig = recordSignature(r)
    if (!r.modelNo && !r.orderDate && !r.qty) continue
    if (seen.has(sig)) dupes.push({ record: r, duplicateOf: seen.get(sig) })
    else seen.set(sig, r)
  }
  return dupes
}

/** Date fields available for advanced search: mapped dates + any column whose values parse as dates. */
export function recognizedDateFields(records) {
  const counts = new Map(); const totals = new Map()
  for (const r of records) {
    for (const h of Object.keys(r.raw || {})) {
      totals.set(h, (totals.get(h) || 0) + 1)
      if (r.dates?.[h]) counts.set(h, (counts.get(h) || 0) + 1)
    }
  }
  const fields = []
  for (const [h, c] of counts) if (c >= Math.max(1, (totals.get(h) || 1) * 0.5)) fields.push(h)
  return fields
}

export const recordDateValue = (r, field) => r.dates?.[field] || (field === 'Order Date' ? r.orderDate : field === 'Material Dispatch Date' ? r.dispatchDate : null)

export function exportRecordsToExcel(records, filename = 'yindu-records.xlsx') {
  const baseHeaders = [
    'Source Workbook', 'Worksheet', 'Excel Row',
    'Model No', 'Design Name', 'Category', 'Maker',
    'Material', 'Customer', 'Qty', 'Order Date', 'Material Dispatch Date', 'Status',
  ]
  const baseNorm = new Set(baseHeaders.map(normalizeHeader))
  const extraHeaders = []
  const seenExtra = new Set()
  for (const r of records) {
    for (const k of Object.keys(r.raw || {})) {
      if (seenExtra.has(k) || baseNorm.has(normalizeHeader(k))) continue
      seenExtra.add(k)
      extraHeaders.push(k)
    }
  }
  const rows = records.map((r) => {
    const out = {
      'Source Workbook': r.sourceFile || '',
      Worksheet: r.sheet || '',
      'Excel Row': r.row || '',
      'Model No': r.modelNo || '',
      'Design Name': r.designName || '',
      Category: r.category || '',
      Maker: r.maker || '',
      Material: r.material || '',
      Customer: r.customer || '',
      Qty: r.qty ?? '',
      'Order Date': r.orderDate || '',
      'Material Dispatch Date': r.dispatchDate || '',
      Status: r.status || '',
    }
    for (const h of extraHeaders) out[h] = r.raw?.[h] ?? ''
    return out
  })
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Records')
  XLSX.writeFile(wb, filename)
}

export function exportRowsToExcel(rows, sheetName, filename) {
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, sheetName)
  XLSX.writeFile(wb, filename)
}

export function exportModelsToExcel(models, filename = 'yindu-model-catalogue.xlsx') {
  const rows = models.map((m) => ({
    'Model No': m.modelNo,
    'Design Name': m.name,
    Category: m.category || '',
    Maker: m.maker || '',
    Material: m.material || '',
    Cost: Number(m.cost || 0),
    Description: m.description || '',
    Photos: m.photoCount ?? (m.photos ? m.photos.length : 0),
    'QR ID': m.qrId || '',
    'Created At': m.createdAt || '',
  }))
  exportRowsToExcel(rows, 'Model Catalogue', filename)
}

export function downloadTemplate() {
  const rows = [
    { 'Model No': 'YN-4821', 'Design Name': 'Zardozi floral border', Category: 'Bridal embroidery', Maker: 'Anita Verma', Material: 'Antique zari thread', Customer: 'Jaipur Boutiques', 'Order Date': '2026-11-18', 'Material Dispatch Date': '2026-12-02', Qty: 45, Status: 'Partially dispatched' },
    { 'Model No': 'YN-4819', 'Design Name': 'Royal mirror trim', Category: 'Mirror work', Maker: 'Karan Patel', Material: 'Pure silk organza', Customer: 'Rangilo Sarees', 'Order Date': '2026-11-21', 'Material Dispatch Date': '2026-12-04', Qty: 80, Status: 'Completed' },
  ]
  exportRowsToExcel(rows, 'Orders', 'yindu-import-template.xlsx')
}
