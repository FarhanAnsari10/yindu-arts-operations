// Seed data for Yindu Arts Ygr ERP (demo dataset — replaced by real records via Excel import / registration).
// NOTE: No company Excel workbook was present in the repo, so these are clearly-labelled sample
// records shaped like the existing UI mockups. Real workbooks map flexibly in the Excel importer.

export const CATEGORIES = [
  'Bridal embroidery', 'Zardozi', 'Mirror work', 'Organza appliqué',
  'Thread work', 'Metal craft', 'Bead work', 'Block print',
]

const qrSuffix = (modelNo) => {
  let h = 0
  for (const c of modelNo) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return String(h % 9000 + 1000)
}
export const makeQrId = (modelNo) => `YGR-${modelNo}-${qrSuffix(modelNo)}`

/** Compute the next unique YN-<number> model code from existing models. */
export function nextModelNo(models = []) {
  const nums = models.map((m) => Number(String(m.modelNo).replace(/\D/g, '')) || 0)
  let next = Math.max(4827, ...nums) + 1
  const existing = new Set(models.map((m) => String(m.modelNo || '').trim().toLowerCase()))
  while (existing.has(`yn-${next}`)) next += 1
  return `YN-${next}`
}

// Never seed fake internet (picsum.photos) models — catalogue models come strictly from Excel import / local DB.
export const seedModels = []

// Team accounts live in the FastAPI backend database (never seeded with plaintext credentials in browser JS).
export const seedUsers = []

export const seedOrders = [
  { id: 'OD-2084', modelNo: 'YN-4821', item: 'Zardozi floral border', customer: 'Jaipur Boutiques', location: 'Jaipur', requiredQty: 120, orderDate: '2026-11-18', notes: 'Bridal season lot' },
  { id: 'OD-2085', modelNo: 'YN-4819', item: 'Royal mirror trim', customer: 'Rangilo Sarees', location: 'Indore', requiredQty: 80, orderDate: '2026-11-21', notes: '' },
  { id: 'OD-2086', modelNo: 'YN-4798', item: 'Brass temple bell', customer: 'FestiveKart Exports', location: 'Delhi', requiredQty: 200, orderDate: '2026-11-24', notes: 'Export packing' },
  { id: 'OD-2087', modelNo: 'YN-4729', item: 'Zardozi peacock yoke', customer: 'Atelier Meera Shah', location: 'Mumbai', requiredQty: 24, orderDate: '2026-12-01', notes: 'Premium line' },
  { id: 'OD-2088', modelNo: 'YN-4815', item: 'Sequin organza motif', customer: 'Jaipur Boutiques', location: 'Jaipur', requiredQty: 150, orderDate: '2026-12-03', notes: '' },
  { id: 'OD-2089', modelNo: 'YN-4752', item: 'Ajrakh stole — indigo', customer: 'KalaKart Retail', location: 'Pune', requiredQty: 60, orderDate: '2026-12-05', notes: '' },
  { id: 'OD-2090', modelNo: 'YN-4663', item: 'Sequin cloud saree border', customer: 'Rangilo Sarees', location: 'Indore', requiredQty: 40, orderDate: '2026-12-08', notes: '' },
  { id: 'OD-2091', modelNo: 'YN-4780', item: 'Gulab jaal kurta panel', customer: 'Atelier Meera Shah', location: 'Mumbai', requiredQty: 18, orderDate: '2026-12-10', notes: 'Awaiting material' },
]

export const seedDispatches = [
  { id: 'd1', orderId: 'OD-2084', qty: 45, date: '2026-12-02', by: 'Karan Patel', note: 'Courier — DHL' },
  { id: 'd2', orderId: 'OD-2084', qty: 30, date: '2026-12-08', by: 'Afzal', note: 'Self pickup, Jaipur godown' },
  { id: 'd3', orderId: 'OD-2085', qty: 80, date: '2026-12-04', by: 'Vikram Shah', note: 'Complete lot' },
  { id: 'd4', orderId: 'OD-2086', qty: 70, date: '2026-12-06', by: 'Karan Patel', note: 'Partial — balance casting' },
  { id: 'd5', orderId: 'OD-2088', qty: 50, date: '2026-12-10', by: 'Anita Verma', note: '' },
  { id: 'd6', orderId: 'OD-2089', qty: 12, date: '2026-12-11', by: 'Meena Nair', note: 'First carton' },
]

const hist = (event, at, byName, note = '') => ({ event, at, byName, note })

export const seedAllocations = [
  {
    id: 'AL-1042', requestedBy: 'u-anita', requestedByName: 'Anita Verma', material: 'Antique zari thread', qty: '24 pcs',
    modelNo: 'YN-4821', note: 'Bridal border finishing — balance dabka work', status: 'Pending',
    createdAt: '2026-12-11T09:12:00', decidedByName: '', decidedAt: '',
    history: [hist('Submitted', '2026-12-11T09:12:00', 'Anita Verma')],
  },
  {
    id: 'AL-1041', requestedBy: 'u-karan', requestedByName: 'Karan Patel', material: 'Pure silk organza', qty: '15 m',
    modelNo: 'YN-4819', note: 'Mirror trim base cloth for Indore order', status: 'Pending',
    createdAt: '2026-12-11T08:37:00', decidedByName: '', decidedAt: '',
    history: [hist('Submitted', '2026-12-11T08:37:00', 'Karan Patel')],
  },
  {
    id: 'AL-1040', requestedBy: 'u-meena', requestedByName: 'Meena Nair', material: 'Champagne sequins', qty: '40 units',
    modelNo: 'YN-4815', note: 'Motif restock for Jaipur Boutiques lot', status: 'Pending',
    createdAt: '2026-12-11T16:05:00', decidedByName: '', decidedAt: '',
    history: [hist('Submitted', '2026-12-11T16:05:00', 'Meena Nair')],
  },
  {
    id: 'AL-1039', requestedBy: 'u-owner', requestedByName: 'Afzal', material: 'Pure silk organza', qty: '10 m',
    modelNo: 'YN-4821', note: 'Owner-raised request (demo: owner cannot self-approve)', status: 'Pending',
    createdAt: '2026-12-10T15:20:00', decidedByName: '', decidedAt: '',
    history: [hist('Submitted', '2026-12-10T15:20:00', 'Afzal')],
  },
  {
    id: 'AL-1038', requestedBy: 'u-anita', requestedByName: 'Anita Verma', material: 'Brass temple bells', qty: '40 units',
    modelNo: 'YN-4798', note: '', status: 'Approved',
    createdAt: '2026-12-09T10:00:00', decidedByName: 'Afzal', decidedAt: '2026-12-09T11:25:00',
    history: [hist('Submitted', '2026-12-09T10:00:00', 'Anita Verma'), hist('Approved', '2026-12-09T11:25:00', 'Afzal')],
  },
  {
    id: 'AL-1036', requestedBy: 'u-karan', requestedByName: 'Karan Patel', material: 'Copper sheets (heavy gauge)', qty: '8 kg',
    modelNo: 'YN-4741', note: 'Alternative gauge — please review', status: 'Rejected',
    createdAt: '2026-12-07T13:40:00', decidedByName: 'Afzal', decidedAt: '2026-12-08T09:10:00',
    history: [hist('Submitted', '2026-12-07T13:40:00', 'Karan Patel'), hist('Rejected', '2026-12-08T09:10:00', 'Afzal', 'Too heavy for lamp spinning — reorder standard gauge')],
  },
]

const XR = (sheet, row, f) => ({
  id: `xr-${sheet}-${row}`,
  sourceFile: 'Dec_Orders_2026.xlsx', sheet, row,
  modelNo: f['Model No'] || '', designName: f['Design Name'] || '', customer: f['Customer'] || '',
  material: f['Material'] || '', qty: f['Qty'] ?? '', status: f['Status'] || '',
  orderDate: f['Order Date'] || null, dispatchDate: f['Material Dispatch Date'] || null,
  dates: { 'Order Date': f['Order Date'] || null, 'Material Dispatch Date': f['Material Dispatch Date'] || null },
  raw: f,
})

export const seedExcelRecords = [
  XR('Dec Orders 2026', 2, { 'Model No': 'YN-4821', 'Design Name': 'Zardozi floral border', Customer: 'Jaipur Boutiques', Material: 'Antique zari thread', 'Order Date': '2026-11-18', 'Material Dispatch Date': '2026-12-02', Qty: 45, Status: 'Partially dispatched' }),
  XR('Dec Orders 2026', 3, { 'Model No': 'YN-4819', 'Design Name': 'Royal mirror trim', Customer: 'Rangilo Sarees', Material: 'Pure silk organza', 'Order Date': '2026-11-21', 'Material Dispatch Date': '2026-12-04', Qty: 80, Status: 'Completed' }),
  XR('Dec Orders 2026', 4, { 'Model No': 'YN-4819', 'Design Name': 'Royal mirror trim', Customer: 'Rangilo Sarees', Material: 'Pure silk organza', 'Order Date': '2026-11-21', 'Material Dispatch Date': '2026-12-04', Qty: 80, Status: 'Completed' }),
  XR('Dec Orders 2026', 5, { 'Model No': 'YN-4798', 'Design Name': 'Brass temple bell', Customer: 'FestiveKart Exports', Material: 'Cast brass', 'Order Date': '2026-11-24', 'Material Dispatch Date': '2026-12-06', Qty: 70, Status: 'Partially dispatched' }),
  XR('Dispatch Register', 2, { 'Model No': 'YN-9999', 'Design Name': 'Unmatched design (photo not in catalogue)', Customer: 'Unknown party', Material: '—', 'Order Date': '2026-12-01', 'Material Dispatch Date': '2026-12-09', Qty: 30, Status: 'Dispatched — photo unmatched' }),
  XR('Dispatch Register', 3, { 'Model No': 'YN-4815', 'Design Name': 'Sequin organza motif', Customer: 'Jaipur Boutiques', Material: 'Champagne sequins', 'Order Date': '2026-12-03', 'Material Dispatch Date': '2026-12-10', Qty: 50, Status: 'Partially dispatched' }),
  XR('Dispatch Register', 4, { 'Model No': 'YN-4752', 'Design Name': 'Ajrakh stole — indigo', Customer: 'KalaKart Retail', Material: 'Handloom cotton', 'Order Date': '2026-12-05', 'Material Dispatch Date': '2026-12-11', Qty: 12, Status: 'Partially dispatched' }),
]

export const seedActivity = [
  { id: 'a1', at: '2026-12-11T11:20:00', userName: 'Vikram Shah', action: 'Workbook imported', detail: 'Dec_Orders_2026.xlsx · 7 rows across 2 worksheets' },
  { id: 'a2', at: '2026-12-11T10:05:00', userName: 'System', action: 'Images indexed', detail: 'Catalogue photographs ready for similarity search' },
  { id: 'a3', at: '2026-12-11T09:42:00', userName: 'Karan Patel', action: 'Dispatch recorded', detail: 'OD-2084 · Zardozi floral border · 30 pcs' },
  { id: 'a4', at: '2026-12-11T09:12:00', userName: 'Anita Verma', action: 'Allocation requested', detail: 'AL-1042 · Antique zari thread · 24 pcs' },
  { id: 'a5', at: '2026-12-10T15:20:00', userName: 'Afzal', action: 'Model registered', detail: 'YN-4815 · Sequin organza motif' },
  { id: 'a6', at: '2026-12-09T11:25:00', userName: 'Afzal', action: 'Allocation approved', detail: 'AL-1038 · Brass temple bells' },
]

export const seedSettings = {
  company: 'Yindu Arts Ygr',
  email: 'operations@yinduarts.example',
  phone: '+91 98290 00000',
  address: 'Jaipur, Rajasthan, India',
  currency: '₹',
  photoCapacity: 100000,
  autoQr: true,
  excelSkipDupes: true,
  dateFormat: 'DD/MM/YYYY',
  scanFeedback: true,
}

export function seedDB() {
  return structuredClone({
    users: [],
    models: seedModels,
    orders: seedOrders,
    dispatches: seedDispatches,
    allocations: seedAllocations,
    excelRecords: seedExcelRecords,
    activity: seedActivity,
    settings: seedSettings,
  })
}
