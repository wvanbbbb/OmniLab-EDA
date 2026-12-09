// lceda-pro invoke --code-file async function body.
const { parts, projectName, projectSlug = projectName, dryRun = false, defaultRoot, placedPage } = __CLI__.args ?? {};
if (projectName !== 'jlc-555-breath' || !/^jlc-555-breath(?:-[a-z0-9]+)?$/.test(projectSlug)) {
  throw new Error('Expected projectName jlc-555-breath and a matching projectSlug');
}
const description = 'OmniLab-EDA F-555 ' + projectSlug;

// Coordinates below are symbol anchors only. The wire endpoints come from getGeometry.
// A null net marks an intentionally unused pin.
const sheet = {
  inner: [10, 10, 1160, 815],
  titleBlock: [460, 10, 1160, 190],
  margin: 30,
};
const blocks = [
  [50, 510, 410, 770, '1. Type-C 5V Input & CC'],
  [50, 50, 410, 490, '2. TP4056 Li-Ion Charger'],
  [440, 610, 1120, 770, '3. Battery & Power Switch'],
  [440, 230, 1120, 590, '4. CMOS 555 Breathing LED'],
];
const layout = [
  [1, 'J1', 'usbC',     240, 630, 0],
  [1, 'R1', 'r5k1',     130, 650, 180, { 1: 'CC1', 2: 'GND' }],
  [1, 'R2', 'r5k1',     130, 590, 180, { 1: 'CC2', 2: 'GND' }],
  [2, 'C1', 'c10u',     130, 420, 0, { 1: 'VBUS', 2: 'GND' }],
  [2, 'U1', 'charger',  240, 320, 0, { 1: 'GND', 2: 'PROG', 3: 'GND', 4: 'VBUS',
                                       5: 'VBAT', 6: 'STDBY', 7: 'CHRG', 8: 'VBUS' }],
  [2, 'R3', 'r1k2',     340, 240, 270, { 1: 'PROG', 2: 'PROG_R' }],
  [2, 'R8', 'r12k',     340, 160, 270, { 1: 'PROG_R', 2: 'GND' }],
  [2, 'R4', 'r1k',       90, 320, 0, { 1: 'VBUS', 2: 'CHRG_LED_A' }],
  [2, 'D1', 'ledRed',   140, 320, 180, { A: 'CHRG_LED_A', K: 'CHRG' }],
  [2, 'R5', 'r1k',       90, 230, 0, { 1: 'VBUS', 2: 'STDBY_LED_A' }],
  [2, 'D2', 'ledGreen', 140, 230, 180, { A: 'STDBY_LED_A', K: 'STDBY' }],
  [2, 'C2', 'c10u',     350, 420, 0, { 1: 'VBAT', 2: 'GND' }],
  [3, 'J2', 'battery',  550, 670, 0, { 1: 'VBAT', 2: 'GND' }],
  [3, 'SW1', 'slide',   740, 660, 0, { 1: 'VBAT', 2: 'VCC_SYS', 3: null, 4: null, 5: null }],
  [3, 'C4', 'c100n',    940, 670, 0, { 1: 'VCC_SYS', 2: 'GND' }],
  [4, 'U2', 'timer',    590, 410, 180, { 1: 'GND', 2: 'RC_RAMP', 3: 'BREATH_OUT', 4: 'VCC_SYS',
                                        5: 'CONT', 6: 'RC_RAMP', 7: null, 8: 'VCC_SYS' }],
  [4, 'C5', 'c100n',    510, 460, 90, { 1: 'CONT', 2: 'GND' }],
  [4, 'R6', 'r100k',    740, 480, 0, { 1: 'BREATH_OUT', 2: 'RC_RAMP' }],
  [4, 'C3', 'c10u',     740, 320, 270, { 1: 'RC_RAMP', 2: 'GND' }],
  [4, 'C7', 'c10u',     790, 320, 270, { 1: 'RC_RAMP', 2: 'GND' }],
  [4, 'R9', 'r10k',     800, 380, 0, { 1: 'RC_RAMP', 2: 'LED_RAMP' }],
  [4, 'C6', 'cRamp',    880, 320, 270, { 1: 'LED_RAMP', 2: 'GND' }],
  [4, 'Q1', 'npn',      920, 380, 0, { 1: 'LED_RAMP', 2: 'LED_DRV', 3: 'VCC_SYS' }],
  [4, 'R7', 'r220',     980, 310, 0, { 1: 'LED_DRV', 2: 'BREATH_LED_A' }],
  [4, 'D3', 'ledBreath',1030, 320, 0, { A: 'BREATH_LED_A', K: 'GND' }],
].map(([block, designator, role, x, y, rotation, nets]) => {
  const part = parts?.[role];
  if (!part || !['uuid', 'libraryUuid', 'name', 'lcscId'].every(
    (key) => typeof part[key] === 'string' && part[key].length > 0
  ) || !/^C[0-9]+$/.test(part.lcscId)) {
    throw new Error('Missing LCSC identity for ' + role);
  }
  return { block, designator, role, x, y, rotation, nets, part };
});

if (dryRun) {
  const projectRoots = await eda.sys_FileSystem.getProjectsPaths();
  return { projectName, projectSlug, description, projectRoots, sheet, blocks, layout };
}

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function sourceValue(result, action) {
  if (result?.ok !== true) {
    throw new Error(action + ': ' + (result?.error?.code ?? 'INVALID_RESULT') +
      ' ' + (result?.error?.message ?? 'Source call failed'));
  }
  return result.value;
}

function usbNet(number, name) {
  if (number === 'A5' || name === 'CC1') return 'CC1';
  if (number === 'B5' || name === 'CC2') return 'CC2';
  if (/^[AB][49]$/.test(number) || /^(VBUS[0-9]*|VCC)$/.test(name)) return 'VBUS';
  if (/^[AB](1|12)$/.test(number) || /^(GND[0-9]*|SH|SHIELD|SHELL|EARTH|EH|CASE)$/.test(name)) {
    return 'GND';
  }
  if (/^[AB][678]$/.test(number) || /^(SBU[12]?|D[PN][12]?|D[+-][12]?)$/.test(name)) return null;
  return undefined;
}

function pinNet(component, number, name) {
  if (component.role === 'usbC') return usbNet(number, name);
  if (component.role === 'charger' && /^(9|EP|EPAD|PAD|GND2)$/.test(number)) return 'GND';
  if (component.role === 'slide' && /^(MP[12]?|SH[12]?|SHELL)$/.test(number)) return null;
  if (component.role.startsWith('led')) {
    if (/^(A|ANODE|P|\+)$/.test(name)) return component.nets.A;
    if (/^(K|C|CATHODE|N|-)$/.test(name)) return component.nets.K;
    return undefined;
  }
  return Object.hasOwn(component.nets, number) ? component.nets[number] : undefined;
}

const [currentRoot] = await eda.sys_FileSystem.getProjectsPaths();
requireValue(typeof defaultRoot === 'string' && currentRoot === defaultRoot,
  'The default EDA project root differs from the approved build plan');
let projectId = placedPage?.projectId;
let schematicUuid = placedPage?.schematicUuid;
let page = placedPage?.page;
let components = placedPage?.components;
async function waitForProject() {
  requireValue(await eda.dmt_Project.waitForReady(projectId, 60000), 'Project tree did not become ready');
}
async function openDocument(documentUuid) {
  const tabId = await eda.dmt_EditorControl.openDocument(documentUuid);
  requireValue(tabId && await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60000),
    'Document did not become ready: ' + documentUuid);
}
async function persist() {
  return sourceValue(await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 120000 }),
    'waitForPersistReady');
}
if (!placedPage) {
  projectId = await eda.dmt_Project.createProject(
    projectSlug, projectSlug, undefined, undefined, description, undefined, 'eprj3'
  );
  requireValue(projectId && await eda.dmt_Project.openProject(projectId), 'Unable to open new project');
  await waitForProject();
  schematicUuid = await eda.dmt_Schematic.createSchematic();
  requireValue(schematicUuid, 'Unable to create schematic');
  await waitForProject();
  let schematic = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
  requireValue(schematic, 'Schematic info is unavailable');
  if (schematic.page.length === 0) {
    requireValue(await eda.dmt_Schematic.createSchematicPage(schematicUuid), 'Unable to create schematic page');
    await waitForProject();
    schematic = await eda.dmt_Schematic.getSchematicInfo(schematicUuid);
  }
  page = schematic?.page[0];
  requireValue(page?.uuid && page.name && schematic.name, 'Schematic page identity is unavailable');
  await openDocument(page.uuid);
  const identity = { projectId, schematicName: schematic.name, pageName: page.name };
  components = [];
  for (const { block, designator, role, x, y, rotation, nets, part } of layout) {
    const placed = sourceValue(await eda.sch_SourcePrimitiveComponent.add({
      ...identity, libraryUuid: part.libraryUuid, name: part.name, x, y, rotation, designator,
    }), 'Place ' + designator + ' (' + part.lcscId + ')');
    requireValue(placed.primitiveId && placed.designator === designator, 'Unexpected placement result for ' + designator);
    components.push({ block, designator, primitiveId: placed.primitiveId, role, lcscId: part.lcscId, nets, pins: [] });
  }
  await persist();
  return { projectId, schematicUuid, page, identity, components };
}
await waitForProject();
await openDocument(page.uuid);
const { identity } = placedPage;

const points = new Map();
function inside([left, bottom, right, top], [x, y], margin) {
  return x >= left + margin && x <= right - margin && y >= bottom + margin && y <= top - margin;
}
function assertPoint(block, point, what) {
  requireValue(point.every((n) => Number.isFinite(n) && n % 10 === 0),
    what + ' is off the 10-unit grid: ' + point);
  requireValue(inside(blocks[block - 1], point, 4), what + ' leaves module ' + block + ': ' + point);
}

for (const component of components) {
  const { designator, primitiveId } = component;
  const geometry = sourceValue(await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId }),
    'Read pin geometry for ' + designator);
  requireValue(Array.isArray(geometry) && geometry.length > 0, 'No pin geometry for ' + designator);
  for (const { pinId, pinNumber, pinName, x, y, side, bodyBBox } of geometry) {
    requireValue(typeof pinId === 'string' && typeof pinNumber === 'string' &&
      typeof pinName === 'string' && Number.isFinite(x) && Number.isFinite(y), 'Invalid pin geometry for ' + designator);
    // A symbol pin may address several comma-separated footprint pads.
    const padNumbers = pinNumber.split(',').map((number) => number.trim());
    const name = pinName.trim().toUpperCase();
    const pinNets = new Set(padNumbers.map((number) => pinNet(component, number.toUpperCase(), name)));
    requireValue(padNumbers.every(Boolean) && !pinNets.has(undefined) && pinNets.size === 1,
      'Unmapped or conflicting pin ' + designator + '.' + pinNumber + ' (' + pinName + ')');
    const [net] = pinNets;
    const key = x + ',' + y;
    requireValue(!points.has(key) || points.get(key) === net, 'Conflicting pins at ' + key);
    assertPoint(component.block, [x, y], designator + '.' + pinNumber);
    requireValue(bodyBBox && inside(blocks[component.block - 1], [bodyBBox.minX, bodyBBox.minY], 4) &&
      inside(blocks[component.block - 1], [bodyBBox.maxX, bodyBBox.maxY], 4),
    'Symbol body leaves its module: ' + designator);
    points.set(key, net);
    component.pins.push({ pinId, pinNumber, padNumbers, pinName, x, y, side, net });
  }
  const actualNets = new Set(component.pins.map((pin) => pin.net));
  const expectedNets = component.role === 'usbC' ? ['VBUS', 'GND', 'CC1', 'CC2'] : Object.values(component.nets);
  requireValue(expectedNets.every((net) => actualNets.has(net)),
    'Missing required contacts in ' + designator + ' (' + component.lcscId + ')');
  if (component.nets && !component.role.startsWith('led')) {
    const numbers = new Set(component.pins.flatMap((pin) => pin.padNumbers.map((number) => number.toUpperCase())));
    // The switch symbol may omit its mechanical mounting tabs.
    const required = Object.keys(component.nets).filter((number) =>
      component.role !== 'slide' || (number !== '4' && number !== '5'));
    requireValue(required.every((number) => numbers.has(number)), 'Incomplete pin numbers on ' + designator);
  }
}

const graphics = await drawModules();

const persisted = await persist();
const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
requireValue(consistent?.ok === true, 'Schematic canvas is not consistent: ' + JSON.stringify(consistent));
requireValue(await eda.sch_Document.save(), 'Schematic save failed');
await persist();

const overlaps = await eda.sch_Document.checkComponentOverlaps();
const erc = await eda.sch_Drc.check(true, false, true);
requireValue(Array.isArray(erc), 'Detailed schematic ERC must return an array');
const netlist = await eda.sch_Netlist.getNetlist('PADS');
requireValue(typeof netlist === 'string' && netlist.trim(), 'Schematic PADS netlist is empty');

// PADS *SIGNAL* blocks contain Ref.Pin tokens. Compare real connectivity to the pin plan.
const actual = new Map();
let signal;
for (const line of netlist.split(/\r?\n/)) {
  const row = line.trim();
  const signalHeader = row.match(/^\*(?:SIGNAL|SIG)\*\s+(\S+)$/);
  if (signalHeader) signal = signalHeader[1];
  else if (row.startsWith('*')) signal = undefined;
  else if (signal && row) {
    for (const token of row.split(/\s+/)) {
      if (!actual.has(token)) actual.set(token, new Set());
      actual.get(token).add(signal);
    }
  }
}
const connectivityProblems = [];
let checkedPads = 0;
for (const { designator, pins } of components) {
  for (const { padNumbers, net } of pins) {
    for (const pad of padNumbers) {
      checkedPads++;
      const key = designator + '.' + pad;
      const found = [...(actual.get(key) ?? [])];
      if (net === null ? found.length > 0 : found.length !== 1 || found[0] !== net) {
        connectivityProblems.push({ pin: key, expected: net, actual: found });
      }
    }
  }
}

const exports = {};
let remainingExportBytes = 5 * 1024 * 1024; // Leave room in the CLI's 8 MiB JSON reply for base64 and reports.
async function capture(key, getFile) {
  try {
    const file = await getFile();
    if (!file || !file.size || file.size > remainingExportBytes) {
      throw new Error(file?.size ? 'Export exceeds remaining CLI reply budget (' + file.size + ' bytes)' : 'No file data returned');
    }
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
      reader.onabort = () => reject(new Error('FileReader aborted'));
      reader.readAsDataURL(file);
    });
    requireValue(base64, 'Empty base64 export');
    remainingExportBytes -= file.size;
    exports[key] = { name: file.name, type: file.type, size: file.size, base64 };
  } catch (error) {
    exports[key] = { error: error.message ?? String(error) };
  }
}
await capture('bom', () => eda.sch_ManufactureData.getBomFile(projectName + '-bom', 'csv'));
await capture('svg', () => eda.sch_ManufactureData.getSvgFile(projectName + '-schematic'));
await capture('schematic', () => eda.sch_ManufactureData.getPngFile('schematic', { width: 3600 }));

// Generate the PCB companion by importing the actual schematic. Routing is a later task.
const pcb = {};
try {
  requireValue(connectivityProblems.length === 0, 'PCB import skipped because schematic connectivity differs');
  pcb.uuid = await eda.dmt_Pcb.createPcb();
  requireValue(pcb.uuid, 'Unable to create PCB');
  await waitForProject();
  pcb.boardName = await eda.dmt_Board.createBoard(schematicUuid, pcb.uuid);
  requireValue(pcb.boardName, 'Unable to link schematic and PCB');
  await waitForProject();
  await openDocument(pcb.uuid);
  requireValue(await eda.pcb_Document.importChanges(schematicUuid, true), 'PCB rejected schematic import');
  requireValue(await eda.pcb_Document.save(), 'PCB save failed');
  await persist();
  pcb.drc = await eda.pcb_Drc.check(true, false, true);
  requireValue(Array.isArray(pcb.drc), 'Detailed PCB DRC must return an array');
} catch (error) {
  pcb.error = error.message ?? String(error);
}
await capture('project', () => eda.sys_FileManager.getProjectFile(projectName, undefined, 'epro2'));

return {
  projectId, projectName, projectSlug, schematicUuid, pageUuid: page.uuid,
  persisted, consistent, componentCount: components.length, components, wireCount: graphics.segments,
  graphics, overlaps, checkedPads,
  erc, netlist, connectivityProblems, pcb, exports,
};

async function drawModules() {
  const pinByName = new Map(components.flatMap((component) => component.pins.flatMap((pin) =>
    pin.padNumbers.map((number) => [component.designator + '.' + number, { ...pin, block: component.block }]))));
  const routes = [
    [1, 'CC1', 'R1.1', 'J1.A5'],
    [1, 'CC2', 'R2.1', 'J1.B5'],
    [1, 'GND', 'R1.2', [90, 650], [90, 630, 'GND']],
    [1, 'GND', 'R2.2', [90, 590], [90, 560, 'GND']],
    [1, 'GND', 'J1.A1B12', [190, 680], [190, 710, 'GND', 180]],
    [1, 'VBUS', 'J1.A4B9', [170, 670], [170, 700, 'VBUS']],
    [1, 'VBUS', 'J1.B4A9', [170, 580], [170, 550, 'VBUS', 180]],
    [1, 'GND', 'J1.B1A12', [190, 570], [190, 540, 'GND']],
    [1, 'GND', 'J1.4', [310, 600], [310, 590], [310, 580], [310, 570], [310, 540, 'GND']],
    [1, 'GND', 'J1.3', [310, 590]],
    [1, 'GND', 'J1.2', [310, 580]],
    [1, 'GND', 'J1.1', [310, 570]],

    [2, 'VBUS', 'C1.1', [90, 420], [90, 440, 'VBUS']],
    [2, 'GND', 'C1.2', [160, 420], [160, 400, 'GND']],
    [2, 'VBUS', 'U1.8', [170, 350], [170, 380], [170, 410, 'VBUS']],
    [2, 'VBUS', 'U1.4', [170, 380]],
    [2, 'CHRG_LED_A', 'R4.2', 'D1.2'],
    [2, 'CHRG', 'D1.1', 'U1.7'],
    [2, 'STDBY_LED_A', 'R5.2', 'D2.2'],
    [2, 'STDBY', 'D2.1', [170, 230], [170, 290], 'U1.6'],
    [2, 'VBUS', 'R4.1', [60, 320], [60, 350], [80, 350], [80, 360, 'VBUS']],
    [2, 'VBUS', 'R5.1', [60, 230], [60, 260], [80, 260], [80, 270, 'VBUS']],
    [2, 'VBAT', 'U1.5', [320, 380], [320, 420], 'C2.1'],
    [2, 'VBAT', [320, 420], [320, 450, 'VBAT']],
    [2, 'GND', 'C2.2', [390, 420], [390, 400, 'GND']],
    [2, 'GND', 'U1.9', [380, 340], [380, 320], [380, 310, 'GND']],
    [2, 'GND', 'U1.1', [380, 320]],
    [2, 'GND', 'U1.3', [240, 210, 'GND']],
    [2, 'PROG', 'U1.2', [340, 290], 'R3.1'],
    [2, 'PROG_R', 'R3.2', 'R8.1'],
    [2, 'GND', 'R8.2', [340, 110, 'GND']],

    [3, 'VBAT', 'J2.1', [630, 680], [630, 720], [680, 720], [730, 720], 'SW1.1'],
    [3, 'VBAT', [680, 720], [680, 740, 'VBAT']],
    [3, 'GND', 'J2.2', [600, 660], [600, 640, 'GND']],
    [3, 'VCC_SYS', 'SW1.2', [750, 720], [880, 720], [900, 720], [900, 670], 'C4.1'],
    [3, 'VCC_SYS', [880, 720], [880, 740, 'VCC_SYS']],
    [3, 'GND', 'C4.2', [990, 670], [990, 640, 'GND']],

    [4, 'CONT', 'U2.5', [510, 430], 'C5.1'],
    [4, 'GND', 'C5.2', [510, 490, 'GND', 180]],
    [4, 'VCC_SYS', 'U2.8', [500, 400], [500, 380, 'VCC_SYS', 180]],
    [4, 'GND', 'U2.1', [660, 400], [660, 370, 'GND']],
    [4, 'VCC_SYS', 'U2.4', [670, 430], [670, 450, 'VCC_SYS']],
    [4, 'BREATH_OUT', 'U2.3', [680, 420], [680, 480], 'R6.1'],
    [4, 'RC_RAMP', 'U2.6', [490, 420], [490, 530], [790, 530], [810, 530],
      [810, 450], [700, 450], [700, 410], [700, 380], [740, 380], [760, 380], 'R9.1'],
    [4, 'RC_RAMP', 'R6.2', [790, 480], [790, 530]],
    [4, 'RC_RAMP', 'U2.2', [700, 410]],
    [4, 'RC_RAMP', [740, 380], 'C3.1'],
    [4, 'RC_RAMP', [760, 380], [760, 350], [790, 350], 'C7.1'],
    [4, 'GND', 'C3.2', [740, 270, 'GND']],
    [4, 'GND', 'C7.2', [790, 270, 'GND']],
    [4, 'LED_RAMP', 'R9.2', [880, 380], 'Q1.1'],
    [4, 'LED_RAMP', [880, 380], 'C6.1'],
    [4, 'GND', 'C6.2', [880, 270, 'GND']],
    [4, 'VCC_SYS', 'Q1.3', [930, 440, 'VCC_SYS']],
    [4, 'LED_DRV', 'Q1.2', [930, 310], 'R7.1'],
    [4, 'BREATH_LED_A', 'R7.2', 'D3.2'],
    [4, 'GND', 'D3.1', [1080, 310], [1080, 280, 'GND']],
  ];
  const flags = [];
  const usedPins = new Set();
  const segments = [];
  for (const [block, net, ...waypoints] of routes) {
    const line = waypoints.map((waypoint) => {
      if (typeof waypoint === 'string') {
        const pin = pinByName.get(waypoint);
        requireValue(pin?.block === block && pin.net === net, 'Invalid pin route: ' + waypoint + ' on ' + net);
        usedPins.add(pin.pinId + ':' + waypoint.split('.')[0]);
        return [pin.x, pin.y];
      }
      const [x, y, flag, rotation = 0] = waypoint;
      if (flag) {
        requireValue(flag === net, 'Mismatched power symbol on ' + net);
        flags.push({ net, x, y, rotation, type: net === 'GND' ? 'Ground' : 'Power' });
      }
      return [x, y];
    });
    for (const point of line) assertPoint(block, point, net);
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      requireValue((a[0] === b[0]) !== (a[1] === b[1]),
        'Zero-length or diagonal ' + net + ' segment: ' + a + ' -> ' + b);
      segments.push({ block, net, a, b });
    }
  }
  for (const { designator, primitiveId, pins } of components) {
    for (const pin of pins) {
      if (pin.net !== null) {
        requireValue(usedPins.has(pin.pinId + ':' + designator), 'Unrouted pin ' + designator + '.' + pin.pinNumber);
        continue;
      }
      const marked = sourceValue(await eda.sch_SourcePin.setNoConnect({
        ...identity, primitiveId, pinId: pin.pinId, noConnect: true,
      }), 'No Connect ' + designator + '.' + pin.pinNumber);
      requireValue(marked.noConnect === true, 'No Connect was not applied to ' + pin.pinId);
    }
  }
  const supply = new Set(['VBUS', 'VBAT', 'VCC_SYS', 'GND']);
  const labels = new Map();
  function labelScore({ a, b }) {
    return a[1] === b[1] ? Math.abs(a[0] - b[0]) + 1000 : Math.abs(a[1] - b[1]);
  }
  for (const segment of segments) {
    if (!supply.has(segment.net) &&
        (!labels.has(segment.net) || labelScore(segment) > labelScore(labels.get(segment.net)))) {
      labels.set(segment.net, segment);
    }
    const { a, b } = segment;
    for (const [key, net] of points) {
      if (net === segment.net) continue;
      const [x, y] = key.split(',').map(Number);
      requireValue(x < Math.min(a[0], b[0]) || x > Math.max(a[0], b[0]) ||
        y < Math.min(a[1], b[1]) || y > Math.max(a[1], b[1]),
      segment.net + ' touches a different pin at ' + key);
    }
  }
  const [tl, tb, tr, tt] = sheet.titleBlock;
  for (const [l, b, r, t, title] of blocks) {
    requireValue(inside(sheet.inner, [l, b], sheet.margin) && inside(sheet.inner, [r, t], sheet.margin) &&
      (r < tl || l > tr || b > tt || t < tb), 'Module outside the usable A4 area: ' + title);
    sourceValue(await eda.sch_SourcePrimitiveRectangle.add({
      ...identity, x: l, y: b, width: r - l, height: t - b,
    }), title + ' rectangle');
    sourceValue(await eda.sch_SourcePrimitiveText.add({
      ...identity, x: l + 20, y: t - 20, text: title,
    }), title + ' title');
  }
  for (const [block, x, y, text] of [[3, 930, 650, '100 nF'], [4, 530, 450, '100 nF'], [4, 730, 460, '100 kΩ']]) {
    assertPoint(block, [x, y], text);
    sourceValue(await eda.sch_SourcePrimitiveText.add({ ...identity, x, y, text }), text);
  }
  for (const flag of flags) {
    sourceValue(await eda.sch_SourcePrimitiveComponent.addNetFlag({ ...identity, ...flag }), 'Flag ' + flag.net);
  }
  const quiet = new Set(['CHRG_LED_A', 'STDBY_LED_A', 'BREATH_LED_A', 'CHRG', 'STDBY', 'LED_DRV']);
  for (const [net, { a, b }] of labels) {
    if (quiet.has(net)) continue;
    const x = Math.floor((a[0] + b[0]) / 20) * 10;
    const y = Math.floor((a[1] + b[1]) / 20) * 10;
    sourceValue(await eda.sch_SourcePrimitiveAttribute.addNetLabel({
      ...identity, net, x, y, rotation: a[0] === b[0] ? 90 : 0,
    }), 'Label ' + net);
  }
  await persist();
  requireValue((await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 }))?.ok,
    'Schematic graphics did not reach the canvas');
  // The canvas API persists one WIRE group for each physically connected set of LINE records.
  // Split branches at their junctions and keep geometrically separate supply branches separate.
  const remaining = new Set(segments);
  while (remaining.size) {
    const start = remaining.values().next().value;
    const group = [start];
    remaining.delete(start);
    const vertices = new Set([String(start.a), String(start.b)]);
    for (const segment of group) {
      for (const other of remaining) {
        if (other.net !== segment.net || (!vertices.has(String(other.a)) && !vertices.has(String(other.b)))) continue;
        group.push(other);
        remaining.delete(other);
        vertices.add(String(other.a));
        vertices.add(String(other.b));
      }
    }
    const quietNet = quiet.has(start.net) ? start.net : undefined;
    const wire = await eda.sch_PrimitiveWire.create(group.map(({ a, b }) => [...a, ...b]), quietNet);
    requireValue(wire?.getState_PrimitiveId(), 'Unable to join routed wire group for ' + start.net);
    if (quietNet) {
      const ids = await eda.sch_PrimitiveAttribute.getAllPrimitiveId(wire.getState_PrimitiveId());
      const attributes = ids?.length ? await eda.sch_PrimitiveAttribute.get(ids) : [];
      const name = attributes?.find((attr) => attr.getState_Value() === quietNet);
      const { a, b } = labels.get(quietNet);
      requireValue(name && await eda.sch_PrimitiveAttribute.modify(name.getState_PrimitiveId(), {
        x: Math.floor((a[0] + b[0]) / 20) * 10,
        y: Math.floor((a[1] + b[1]) / 20) * 10,
        valueVisible: false,
      }), 'Could not align the group name for ' + quietNet);
    }
  }
  return { sheet, blocks, segments: segments.length, flags: flags.length, labels: labels.size };
}
