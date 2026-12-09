// lceda-pro invoke --code-file async function body.
// C numbers are ordered candidates. A part is emitted only after the editor returns it.
const candidates = {
  usbC: ['C165948', 'C456012'], // TYPE-C-31-M-12 / TYPE-C 6P
  charger: ['C16581', 'C382139'], // TP4056-42-ESOP8 / TP4056
  timer: ['C6986', 'C398924', 'C880084'], // TLC555CDR / LMC555CMMX / TS555IDTTR
  npn: ['C20526', 'C909754'], // MMBT3904
  battery: ['C131337', 'C158012'], // JST B2B-PH / B2B-XH
  slide: ['C431541', 'C431540'], // MSK12C02-HB / MSK12C02
  r5k1: ['C23186', 'C27834'],
  r1k2: ['C22765', 'C17379'],
  r12k: ['C22790', 'C114556'],
  r1k: ['C21190', 'C17513'],
  r100k: ['C25803', 'C149504'],
  r220: ['C22962', 'C17557'],
  r10k: ['C25804', 'C17414'],
  c10u: ['C15850', 'C19702'],
  c100n: ['C14663', 'C1590', 'C1711'],
  cRamp: ['C16780', 'C15850', 'C19702'], // 47 uF first, then 10 uF
  ledRed: ['C84256', 'C72044'],
  ledGreen: ['C72043', 'C72042'],
  ledBreath: ['C72044', 'C84256'], // low forward voltage red at 3 V
};

const parts = {};
const unresolved = [];
for (const [role, ids] of Object.entries(candidates)) {
  const attempts = [];
  for (const lcscId of ids) {
    try {
      const devices = await eda.lib_Device.getByLcscIds(lcscId, undefined, true);
      if (!Array.isArray(devices)) throw new Error('expected an array for allowMultiMatch=true');
      const device = devices.find((item) => {
        const supplierPart = item?.otherProperty?.['Supplier Part'];
        return item?.uuid && item.libraryUuid && item.name &&
          (item.symbol?.uuid || item.symbolUuid) && (item.footprint?.uuid || item.footprintUuid) &&
          (!supplierPart || String(supplierPart).trim().toUpperCase() === lcscId);
      });
      if (device) {
        const { uuid, libraryUuid, name } = device;
        parts[role] = { uuid, libraryUuid, name, lcscId };
        break;
      }
      attempts.push(`${lcscId}: no matching device with a symbol and footprint`);
    } catch (error) {
      attempts.push(`${lcscId}: ${error.message ?? String(error)}`);
    }
  }
  if (!parts[role]) unresolved.push(`${role} (${attempts.join(', ')})`);
}
if (unresolved.length) throw new Error(`LCSC lookup failed: ${unresolved.join(' | ')}`);
return parts;
