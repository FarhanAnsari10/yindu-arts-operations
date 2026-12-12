// Seed data for Yindu Arts ERP (demo dataset — replaced by real records via Excel import / registration).
// NOTE: No company Excel workbook was present in the repo, so these are clearly-labelled sample
// records shaped like the existing UI mockups. Real workbooks map flexibly in the Excel importer.

export const CATEGORIES = [
  'Bridal embroidery', 'Zardozi', 'Mirror work', 'Organza appliqué',
  'Thread work', 'Metal craft', 'Bead work', 'Block print',
]

const photosFor = (modelNo, count) =>
  Array.from({ length: count }, (_, i) => `https://picsum.photos/seed/yindu-${modelNo}${i ? `-p${i + 1}` : ''}/700/520`)

const qrSuffix = (modelNo) => {
  let h = 0
  for (const c of modelNo) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return String(h % 9000 + 1000)
}
export const makeQrId = (modelNo) => `YGR-${modelNo}-${qrSuffix(modelNo)}`

const M = (modelNo, name, category, maker, material, cost, description, photoCount, createdAt) => ({
  id: `m-${modelNo}`,
  modelNo,
  name,
  category,
  maker,
  material,
  cost,
  description,
  photos: photosFor(modelNo, photoCount),
  qrId: makeQrId(modelNo),
  createdAt,
})

export const seedModels = [
  M('YN-4821', 'Zardozi floral border', 'Bridal embroidery', 'Anita Verma', 'Antique zari thread on silk', 4850, 'Hand-worked floral bel border with antique zari and dabka highlights for bridal lehengas.', 4, '2026-12-11'),
  M('YN-4819', 'Royal mirror trim', 'Mirror work', 'Karan Patel', 'Mirror discs on pure silk organza', 3200, 'Sheesha mirror trim with silk thread couching, suited to festive blouses and dupattas.', 3, '2026-12-11'),
  M('YN-4815', 'Sequin organza motif', 'Organza appliqué', 'Meena Nair', 'Champagne sequins on organza', 2650, 'Scattered sequin motif on handloom organza, light and contemporary.', 2, '2026-12-10'),
  M('YN-4798', 'Brass temple bell', 'Metal craft', 'Ramesh Kumbhar', 'Cast brass', 1450, 'Traditional temple bell casting with hand-etched band, sold in pairs.', 5, '2026-12-09'),
  M('YN-4780', 'Gulab jaal kurta panel', 'Thread work', 'Anita Verma', 'Mulmul cotton, resham thread', 5100, 'Full jaal of roses worked in resham on mulmul, for kurta fronts.', 3, '2026-12-08'),
  M('YN-4766', 'Kundan potli with pearl handle', 'Bead work', 'Meena Nair', 'Kundan stones, seed pearls, silk', 3900, 'Bridal potli finished with kundan setting and hand-knotted pearl handle.', 4, '2026-12-06'),
  M('YN-4752', 'Ajrakh stole — indigo', 'Block print', 'Salim Khatri', 'Handloom cotton, natural indigo', 1850, 'Traditional Ajrakh block print stole in deep indigo with madder accents.', 3, '2026-12-05'),
  M('YN-4741', 'Copper kalash lamp', 'Metal craft', 'Ramesh Kumbhar', 'Hammered copper', 2200, 'Hammered copper kalash lamp for festive decor and gifting.', 2, '2026-12-04'),
  M('YN-4729', 'Zardozi peacock yoke', 'Zardozi', 'Anita Verma', 'Gold dabka, nakshi, silk base', 8900, 'Statement peacock yoke in gold dabka and nakshi for bridal blouses.', 4, '2026-12-02'),
  M('YN-4718', 'Mirror yoke — Banjara', 'Mirror work', 'Karan Patel', 'Glass mirrors, cotton base', 2400, 'Banjara-style mirror yoke with coloured thread bands.', 3, '2026-12-01'),
  M('YN-4704', 'Organza dupatta with pearl edge', 'Organza appliqué', 'Meena Nair', 'Organza, freshwater pearls', 3600, 'Feather-light organza dupatta with hand-sewn pearl edge.', 2, '2026-11-29'),
  M('YN-4690', 'Thread paisley border', 'Thread work', 'Farida Bano', 'Silk thread on cotton-silk', 2100, 'Classic paisley border in tone-on-tone silk thread.', 3, '2026-11-27'),
  M('YN-4677', 'Brass diya set of six', 'Metal craft', 'Ramesh Kumbhar', 'Antique brass', 980, 'Set of six miniature antique-finish brass diyas.', 4, '2026-11-25'),
  M('YN-4663', 'Sequin cloud saree border', 'Bridal embroidery', 'Anita Verma', 'Matte sequins on georgette', 4400, 'Soft cloud of matte sequins along a scalloped saree border.', 3, '2026-11-24'),
  M('YN-4651', 'Block print table runner', 'Block print', 'Salim Khatri', 'Canvas cotton, azo-free dyes', 1350, 'Hand block-printed table runner, 14 × 72 inches.', 2, '2026-11-22'),
  M('YN-4640', 'Bead tassel clutch', 'Bead work', 'Meena Nair', 'Glass beads, satin lining', 2750, 'Evening clutch with cascading bead tassels.', 3, '2026-11-20'),
  M('YN-4628', 'Zardozi sherwani buttons (set of 12)', 'Zardozi', 'Karan Patel', 'Gold-wire zardozi buttons', 1750, 'Hand-made zardozi buttons, set of twelve, for sherwanis and kurtas.', 2, '2026-11-18'),
  M('YN-4615', 'Mirror-work belt', 'Mirror work', 'Farida Bano', 'Mirrors, cotton cord, brass buckle', 1950, 'Adjustable mirror-work belt with antique brass buckle.', 3, '2026-11-16'),
  M('YN-4835', 'Gota Patti Pearl Lace', 'Bridal embroidery', 'Anita Verma', 'Gota patti, seed pearls on georgette', 3350, 'Hand-appliqué gota patti lace edged with seed pearls for festive suits.', 3, '2026-12-11'),
  M('YN-4836', 'Indigo Kantha Panel', 'Thread work', 'Farida Bano', 'Handloom cotton, kantha stitch', 2250, 'Running-stitch kantha panel in indigo shades, for kurtas and throws.', 3, '2026-12-10'),
]

export const seedUsers = [
  { id: 'u-owner', name: 'Rajesh Sharma', initials: 'RS', role: 'owner', pin: '1234', active: true, tint: 'owner', designation: 'Owner' },
  { id: 'u-admin', name: 'Vikram Shah', initials: 'VS', role: 'admin', pin: '1234', active: true, tint: 'blue', designation: 'Admin / Operations' },
  { id: 'u-anita', name: 'Anita Verma', initials: 'AV', role: 'employee', pin: '1234', active: true, tint: 'rose', designation: 'Embroidery artisan' },
  { id: 'u-karan', name: 'Karan Patel', initials: 'KP', role: 'employee', pin: '1234', active: true, tint: 'blue', designation: 'Mirror-work artisan' },
  { id: 'u-meena', name: 'Meena Nair', initials: 'MN', role: 'employee', pin: '1234', active: true, tint: 'sage', designation: 'Applique artisan' },
]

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
  { id: 'd2', orderId: 'OD-2084', qty: 30, date: '2026-12-08', by: 'Rajesh Sharma', note: 'Self pickup, Jaipur godown' },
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
    id: 'AL-1039', requestedBy: 'u-owner', requestedByName: 'Rajesh Sharma', material: 'Pure silk organza', qty: '10 m',
    modelNo: 'YN-4821', note: 'Owner-raised request (demo: owner cannot self-approve)', status: 'Pending',
    createdAt: '2026-12-10T15:20:00', decidedByName: '', decidedAt: '',
    history: [hist('Submitted', '2026-12-10T15:20:00', 'Rajesh Sharma')],
  },
  {
    id: 'AL-1038', requestedBy: 'u-anita', requestedByName: 'Anita Verma', material: 'Brass temple bells', qty: '40 units',
    modelNo: 'YN-4798', note: '', status: 'Approved',
    createdAt: '2026-12-09T10:00:00', decidedByName: 'Rajesh Sharma', decidedAt: '2026-12-09T11:25:00',
    history: [hist('Submitted', '2026-12-09T10:00:00', 'Anita Verma'), hist('Approved', '2026-12-09T11:25:00', 'Rajesh Sharma')],
  },
  {
    id: 'AL-1036', requestedBy: 'u-karan', requestedByName: 'Karan Patel', material: 'Copper sheets (heavy gauge)', qty: '8 kg',
    modelNo: 'YN-4741', note: 'Alternative gauge — please review', status: 'Rejected',
    createdAt: '2026-12-07T13:40:00', decidedByName: 'Rajesh Sharma', decidedAt: '2026-12-08T09:10:00',
    history: [hist('Submitted', '2026-12-07T13:40:00', 'Karan Patel'), hist('Rejected', '2026-12-08T09:10:00', 'Rajesh Sharma', 'Too heavy for lamp spinning — reorder standard gauge')],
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
  { id: 'a5', at: '2026-12-10T15:20:00', userName: 'Rajesh Sharma', action: 'Model registered', detail: 'YN-4815 · Sequin organza motif' },
  { id: 'a6', at: '2026-12-09T11:25:00', userName: 'Rajesh Sharma', action: 'Allocation approved', detail: 'AL-1038 · Brass temple bells' },
]

export const seedSettings = {
  company: 'YINDU ARTS YGR COMPANY',
  tagline: 'Crafting since 1988',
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
    users: seedUsers,
    models: seedModels,
    orders: seedOrders,
    dispatches: seedDispatches,
    allocations: seedAllocations,
    excelRecords: seedExcelRecords,
    activity: seedActivity,
    settings: seedSettings,
    currentUserId: null,
  })
}
